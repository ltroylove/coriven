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

async function main(argv: string[]): Promise<number> {
  const [command, arg] = argv
  const known = command === 'list' || command === 'create' || command === 'revoke'
  if (!known || (command !== 'list' && !arg?.trim())) {
    console.error(USAGE)
    return 2
  }

  const db = await getDb()
  try {
    if (command === 'create') {
      const token = createToken(db, arg.trim())
      console.log(token)
      console.error(`Created token "${arg.trim()}" in ${databasePath()}. It is shown only now.`)
    } else if (command === 'revoke') {
      const revoked = revokeToken(db, arg.trim())
      console.log(`Revoked ${revoked} token${revoked === 1 ? '' : 's'}.`)
      if (revoked === 0) return 1
    } else {
      const tokens = listTokens(db)
      if (tokens.length === 0) console.log('No tokens.')
      for (const t of tokens) {
        const state = t.revokedAt ? `revoked ${t.revokedAt}` : 'active'
        console.log(`${t.id}  ${t.name}  created ${t.createdAt}  last used ${t.lastUsedAt ?? 'never'}  ${state}`)
      }
    }
    return 0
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
