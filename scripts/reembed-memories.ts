// Re-embeds every stored memory with Gemini (decision 006). A dry run unless --apply is passed.
//
//   npx tsx --env-file=.env.local scripts/reembed-memories.ts           # dry run: embeds, writes nothing
//   npx tsx --env-file=.env.local scripts/reembed-memories.ts --apply   # writes the new embeddings
//
// Reads NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and GEMINI_API_KEY from the
// environment; it never reads a .env file itself. The logic is in apps/web/src/lib/memory/reembed.ts.
import { createClient } from '@supabase/supabase-js'
import { embedMemories } from '../apps/web/src/lib/memory/embedding'
import { reembedMemories } from '../apps/web/src/lib/memory/reembed'

async function main(): Promise<number> {
  const apply = process.argv.slice(2).includes('--apply')

  const required = ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'GEMINI_API_KEY']
  const missing = required.filter(name => !process.env[name])
  if (missing.length > 0) {
    console.error(`Missing environment variables: ${missing.join(', ')}`)
    return 1
  }

  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } }
  )

  console.log(apply ? 'Re-embedding memories (--apply: writing embeddings)' : 'Dry run: embedding memories, writing nothing (pass --apply to write)')
  const result = await reembedMemories({ supabase, embed: embedMemories, apply })

  console.log(`scanned:    ${result.scanned}`)
  console.log(`skipped:    ${result.skipped} (tombstones)`)
  console.log(`reembedded: ${result.reembedded}`)
  console.log(`written:    ${result.written}`)
  console.log(`failed:     ${result.failed}`)
  for (const failure of result.failures) {
    console.log(`  ${failure.id}: ${failure.error}`)
  }
  return result.failed > 0 ? 1 : 0
}

main().then(
  code => {
    process.exitCode = code
  },
  err => {
    console.error(err instanceof Error ? err.message : err)
    process.exitCode = 1
  }
)
