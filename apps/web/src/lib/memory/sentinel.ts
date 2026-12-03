import { anthropic, EXTRACTION_MODEL } from '@/lib/anthropic'
import { createServiceClient } from '@/lib/supabase/server'
import { classifyAndWriteMemory } from '@/lib/memory/writer'
import { assembleContext } from '@/lib/memory/context'
import type { WriteSource } from '@/lib/source'
import type { Json } from '@/types/supabase'
import type { SentinelPackage } from '@personal-assistant/types'

const MIN_MESSAGE_LENGTH = 10

export type MessageRole = 'user' | 'assistant'

interface ExtractionResult {
  entities: Array<{ name: string; type: string; description?: string }>
  facts: string[]
}

/** What runSentinel saved, and a short entry for each thing that failed. */
export interface SentinelResult {
  entities: Array<{ name: string; type: string }>
  facts: string[]
  failed: string[]
}

// ── Main entry point ────────────────────────────────────────────────────────

/**
 * Extracts entities and facts from a message, saves them and rebuilds the context package.
 * Never throws: every failure becomes a `failed` entry, which never holds the raw message.
 * The chat engine ignores the result; POST /api/agent/tell returns it.
 */
export async function runSentinel(
  userId: string,
  messageText: string,
  role: MessageRole,
  source: WriteSource = 'chat'
): Promise<SentinelResult> {
  const result: SentinelResult = { entities: [], facts: [], failed: [] }
  try {
    // Step 1: Extract entities and facts via Haiku
    const extraction = await extract(messageText, role)
    if (!extraction.ok) {
      result.failed.push('Extraction failed')
      return result
    }
    const extracted = extraction.value

    await saveEntities(userId, extracted.entities, result) // Step 2
    await saveFacts(userId, extracted.facts, source, result) // Step 3
    await rebuildPackage(userId, messageText, result) // Steps 4–5
  } catch (err) {
    console.error('[sentinel] Unhandled error', { userId, err })
    result.failed.push('Unexpected error')
  }
  return result
}

// ── Steps, each recording into the result ───────────────────────────────────

async function saveEntities(
  userId: string,
  entities: ExtractionResult['entities'],
  result: SentinelResult
): Promise<void> {
  const supabase = createServiceClient()
  for (const entity of entities) {
    try {
      const { error } = await supabase.from('entity_profiles').upsert(
        {
          user_id: userId,
          name: entity.name,
          type: entity.type as never,
          description: entity.description ?? null,
        },
        { onConflict: 'user_id,name', ignoreDuplicates: false }
      )
      if (error) throw error
      result.entities.push({ name: entity.name, type: entity.type })
    } catch (err) {
      console.warn('[sentinel] Entity upsert failed', { entity: entity.name, err })
      result.failed.push(`Could not save entity "${entity.name}"`)
    }
  }
}

// A failed fact is named by its position, never its text, which can echo the message.
// classifyAndWriteMemory throws when the database refuses a write, so a fact it resolves for is saved.
async function saveFacts(
  userId: string,
  facts: string[],
  source: WriteSource,
  result: SentinelResult
): Promise<void> {
  for (const [i, fact] of facts.entries()) {
    try {
      await classifyAndWriteMemory(userId, fact, source)
      result.facts.push(fact)
    } catch (err) {
      console.warn('[sentinel] Fact write failed', { err })
      result.failed.push(`Could not save fact ${i + 1} of ${facts.length}`)
    }
  }
}

// Assembles the context package and writes it to sentinel_context, its only store.
async function rebuildPackage(userId: string, messageText: string, result: SentinelResult): Promise<void> {
  try {
    const assembled = await assembleContext(userId, messageText)
    const pkg = {
      entity_profiles: assembled.entityProfiles,
      memories: assembled.memories,
      summaries: assembled.summaries,
      user_context: assembled.userContext,
      built_at: new Date().toISOString(),
    }
    if (!(await writePackageToSupabase(userId, pkg))) {
      result.failed.push('Could not write the context package')
    }
  } catch (err) {
    console.error('[sentinel] Context package failed', { userId, err })
    result.failed.push('Could not assemble the context package')
  }
}

// ── Extraction via Haiku ─────────────────────────────────────────────────────

export async function extractFromMessage(
  messageText: string,
  role: MessageRole
): Promise<ExtractionResult> {
  const extraction = await extract(messageText, role)
  return extraction.ok ? extraction.value : { entities: [], facts: [] }
}

type Extraction = { ok: true; value: ExtractionResult } | { ok: false }

// Tells a failed extraction ({ ok: false }) from one that found nothing worth keeping.
async function extract(messageText: string, role: MessageRole): Promise<Extraction> {
  if (messageText.trim().length < MIN_MESSAGE_LENGTH) {
    return { ok: true, value: { entities: [], facts: [] } }
  }

  try {
    const response = await anthropic.messages.create({
      model: EXTRACTION_MODEL,
      max_tokens: 512,
      system: `You extract structured information from conversation messages.
Return ONLY valid JSON (no markdown, no explanation) matching:
{"entities":[{"name":"string","type":"person|place|project|thing|resource","description":"string"}],"facts":["string"]}
- entities: named people, places, or projects mentioned with meaningful context
- facts: discrete, self-contained statements about the user's life, preferences, or relationships
- If nothing is worth remembering, return {"entities":[],"facts":[]}`,
      messages: [{ role: 'user', content: `Extract from this ${role} message:\n\n${messageText}` }],
    })

    const text = response.content
      .filter(b => b.type === 'text')
      .map(b => b.text)
      .join('')

    return { ok: true, value: JSON.parse(text) as ExtractionResult }
  } catch (err) {
    console.warn('[sentinel] Extraction failed', { role, err })
    return { ok: false }
  }
}

// ── Package write ────────────────────────────────────────────────────────────

/** Writes the package; resolves to whether it was written. Never throws. */
async function writePackageToSupabase(userId: string, pkg: unknown): Promise<boolean> {
  try {
    const supabase = createServiceClient()
    const { error } = await supabase.from('sentinel_context').upsert(
      { user_id: userId, package: pkg as Json, built_at: new Date().toISOString() },
      { onConflict: 'user_id' }
    )
    if (error) throw error
    return true
  } catch (err) {
    console.error('[sentinel] Supabase write failed', { event: 'sentinel_write_fail', userId, err })
    return false
  }
}

// ── Package read ─────────────────────────────────────────────────────────────

const SENTINEL_PACKAGE_MAX_AGE_MS = 24 * 60 * 60 * 1000 // 24h

export async function readSentinelPackageFromSupabase(userId: string): Promise<SentinelPackage | null> {
  try {
    const supabase = createServiceClient()
    const { data } = await supabase
      .from('sentinel_context')
      .select('package, built_at')
      .eq('user_id', userId)
      .maybeSingle()
    if (!data?.package || !data.built_at) return null
    // Reject stale packages
    const age = Date.now() - new Date(data.built_at).getTime()
    if (age > SENTINEL_PACKAGE_MAX_AGE_MS) return null
    if (!isValidPackage(data.package)) return null
    return data.package as unknown as SentinelPackage
  } catch (err) {
    console.warn('[sentinel] Supabase package read failed', { userId, err })
    return null
  }
}

function isValidPackage(pkg: unknown): boolean {
  if (!pkg || typeof pkg !== 'object') return false
  const p = pkg as Record<string, unknown>
  return 'built_at' in p
}
