/**
 * The token commands, on the server's database (`CORIVEN_DB_PATH`, or the owner's default):
 *
 *   npm run token:create -w apps/local -- <name>   prints the new token, once
 *   npm run token:revoke -w apps/local -- <id or name>
 *   npm run token:list -w apps/local
 */
import { closeDb, databasePath, getDb } from '../src/server/db'
import { createToken, listTokens, revokeToken } from '../src/server/tokens'

const USAGE = 'Usage: token.ts create <name> | revoke <id or name> | list'

type Db = Awaited<ReturnType<typeof getDb>>

function create(db: Db, name: string): number {
  console.log(createToken(db, name))
  console.error(`Created token "${name}" in ${databasePath()}. It is shown only now.`)
  return 0
}

function revoke(db: Db, idOrName: string): number {
  const revoked = revokeToken(db, idOrName)
  console.log(`Revoked ${revoked} token${revoked === 1 ? '' : 's'}.`)
  return revoked === 0 ? 1 : 0
}

function list(db: Db): number {
  const tokens = listTokens(db)
  if (tokens.length === 0) console.log('No tokens.')
  for (const t of tokens) {
    const state = t.revokedAt ? `revoked ${t.revokedAt}` : 'active'
    console.log(`${t.id}  ${t.name}  created ${t.createdAt}  last used ${t.lastUsedAt ?? 'never'}  ${state}`)
  }
  return 0
}

/** Each command, and whether it needs an argument. */
const COMMANDS: Record<string, { run: (db: Db, arg: string) => number; needsArg: boolean }> = {
  create: { run: create, needsArg: true },
  revoke: { run: revoke, needsArg: true },
  list: { run: db => list(db), needsArg: false },
}

async function main(argv: string[]): Promise<number> {
  const [command, rawArg] = argv
  const entry = Object.hasOwn(COMMANDS, command ?? '') ? COMMANDS[command] : undefined
  const arg = rawArg?.trim() ?? ''
  if (!entry || (entry.needsArg && !arg)) {
    console.error(USAGE)
    return 2
  }

  const db = await getDb()
  try {
    return entry.run(db, arg)
  } finally {
    await closeDb()
  }
}

main(process.argv.slice(2)).then(
  code => {
    process.exitCode = code
  },
  err => {
    console.error(err instanceof Error ? err.message : err)
    process.exitCode = 1
  },
)
