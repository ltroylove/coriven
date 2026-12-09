import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { anthropic, sentinelModel } from '../ai'
import { getDb } from '../db'
import { writeMemory } from './writer'

/**
 * The Sentinel, rewritten for SQLite from `apps/web/src/lib/memory/sentinel.ts` (reference only,
 * never imported), without the context package. It asks the Sentinel model for the entities and
 * facts in a message, upserts the entities and writes each fact through the writer (decision 003).
 *
 * `POST /api/agent/tell` awaits it and returns its result; the chat (U-1a) will run it after its
 * reply without awaiting it.
 */

/** Text shorter than this, after trimming, is not worth an extraction. */
export const MIN_MESSAGE_LENGTH = 10

export type MessageRole = 'user' | 'assistant'

const ENTITY_TYPES = ['person', 'place', 'project', 'thing', 'resource'] as const
type EntityType = (typeof ENTITY_TYPES)[number]

interface ExtractedEntity {
  name: string
  type: EntityType
  description: string | null
}

interface Extraction {
  entities: ExtractedEntity[]
  facts: string[]
}

/** What was saved, and each part that failed: `extraction`, `entity N` or `fact N` (1-based). */
export interface SentinelResult {
  entities: Array<{ name: string; type: EntityType }>
  facts: string[]
  failed: string[]
}

const SYSTEM_PROMPT = `You extract structured information from conversation messages.
Return ONLY valid JSON (no markdown, no explanation) matching:
{"entities":[{"name":"string","type":"person|place|project|thing|resource","description":"string"}],"facts":["string"]}
- entities: named people, places, or projects mentioned with meaningful context
- facts: discrete, self-contained statements about the user's life, preferences, or relationships
- If nothing is worth remembering, return {"entities":[],"facts":[]}`

/**
 * Extracts and saves what `text` holds, with `source` on each memory. Never throws: every failure
 * is a `failed` entry, which never holds a key, the text or the model's raw response.
 */
export async function runSentinel(text: string, role: MessageRole, source: string): Promise<SentinelResult> {
  const result: SentinelResult = { entities: [], facts: [], failed: [] }
  if (text.trim().length < MIN_MESSAGE_LENGTH) return result

  const extraction = await extract(text, role)
  if (!extraction) {
    result.failed.push('extraction')
    return result
  }

  let db: Database.Database
  try {
    db = await getDb()
  } catch {
    console.error(JSON.stringify({ event: 'sentinel_db_failed' }))
    result.failed.push('database')
    return result
  }

  for (const [i, entity] of extraction.entities.entries()) {
    try {
      result.entities.push(upsertEntity(db, entity))
    } catch {
      console.warn(JSON.stringify({ event: 'sentinel_entity_failed', index: i + 1 }))
      result.failed.push(`entity ${i + 1}`)
    }
  }

  for (const [i, fact] of extraction.facts.entries()) {
    try {
      await writeMemory(db, fact, source)
      result.facts.push(fact)
    } catch {
      console.warn(JSON.stringify({ event: 'sentinel_fact_failed', index: i + 1 }))
      result.failed.push(`fact ${i + 1}`)
    }
  }
  return result
}

/** The model's extraction, or null when the call fails or its answer isn't the JSON asked for. */
async function extract(text: string, role: MessageRole): Promise<Extraction | null> {
  try {
    const response = await anthropic().messages.create({
      model: sentinelModel(),
      max_tokens: 512,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: `Extract from this ${role} message:\n\n${text}` }],
    })
    const raw = response.content
      .filter(b => b.type === 'text')
      .map(b => b.text)
      .join('')
    return parseExtraction(JSON.parse(raw))
  } catch (err) {
    console.warn(JSON.stringify({ event: 'sentinel_extraction_failed', error: err instanceof Error ? err.name : 'unknown' }))
    return null
  }
}

/** The extraction checked: two arrays, an entity's name a non-empty string, a fact a non-empty string. */
function parseExtraction(value: unknown): Extraction | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const { entities, facts } = value as Record<string, unknown>
  if (!Array.isArray(entities) || !Array.isArray(facts)) return null

  const outEntities = entities.map(parseEntity).filter((e): e is ExtractedEntity => e !== null)
  const outFacts = facts.filter((f): f is string => typeof f === 'string' && f.trim() !== '').map(f => f.trim())
  return { entities: outEntities, facts: outFacts }
}

/** One extracted entity checked, or null when it isn't an object with a non-empty name. */
function parseEntity(value: unknown): ExtractedEntity | null {
  if (typeof value !== 'object' || value === null) return null
  const { name, type, description } = value as Record<string, unknown>
  if (typeof name !== 'string' || !name.trim()) return null
  return {
    name: name.trim(),
    type: parseEntityType(type),
    description: typeof description === 'string' && description.trim() ? description : null,
  }
}

/** A type outside `entities.type`'s CHECK is stored as `thing`. */
function parseEntityType(type: unknown): EntityType {
  return typeof type === 'string' && (ENTITY_TYPES as readonly string[]).includes(type) ? (type as EntityType) : 'thing'
}

const NOW_SQL = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"

/**
 * Upserts by name, ignoring case (`entities.name` is `COLLATE NOCASE`): a new name is inserted as
 * its first mention; a known one counts the mention, keeps its type and takes a given description.
 */
function upsertEntity(db: Database.Database, entity: ExtractedEntity): { name: string; type: EntityType } {
  return db
    .prepare(
      `INSERT INTO entities (id, name, type, description, last_mentioned, mention_count)
       VALUES (?, ?, ?, ?, ${NOW_SQL}, 1)
       ON CONFLICT (name) DO UPDATE SET
         mention_count = mention_count + 1,
         last_mentioned = ${NOW_SQL},
         description = coalesce(excluded.description, description),
         updated_at = ${NOW_SQL}
       RETURNING name, type`,
    )
    .get(randomUUID(), entity.name, entity.type, entity.description) as { name: string; type: EntityType }
}
