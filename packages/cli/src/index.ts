// The coriven command's entry point. `main(argv, io)` returns an exit code, so tests run the CLI
// in-process; the bundled bin (dist/coriven.js, built with __CORIVEN_BIN__ defined) calls it with
// the real process and exits with that code.
import {
  context,
  configPathOrUndefined,
  recall,
  remind,
  taskAdd,
  tell,
  today,
  tokenSet,
  PRIORITIES,
  REPEATS,
  type Io,
} from './commands'

export type { Io } from './commands'
export { HOOK_TIMEOUT_MS } from './commands'

export function helpText(io?: Io): string {
  const file = io ? configPathOrUndefined(io) : undefined
  return [
    'coriven — Coriven from any terminal',
    '',
    'Usage: coriven <command> [options]',
    '',
    'Commands:',
    '  context [--hook]          Print the session-start summary. With --hook, any failure',
    '                            prints nothing to stdout and exits 0.',
    "  today                     Print today's tasks and reminders, one per line.",
    '  task add "<title>"        Create a task.',
    '      [--due <time>]',
    `      [--priority ${PRIORITIES.join('|')}]`,
    '      [--description <text>]',
    '  remind "<title>" --at <time>',
    `      [--repeat ${REPEATS.join('|')}]`,
    '                            Create a task with a reminder.',
    '  tell "<text>"             Tell Coriven something to remember (or pipe the text on stdin).',
    '  recall "<query>" [--limit n]',
    '                            Search what Coriven remembers.',
    '  token set [--url <base>]  Store the token, read from stdin, and optionally the base URL.',
    '  mcp                       The MCP server (not yet available).',
    '',
    'Times are ISO 8601. A time with no offset (2026-12-05T15:00) is read as local time.',
    '',
    `Config: ${file ?? 'the coriven/config.json file in your user config folder'}`,
    'CORIVEN_TOKEN and CORIVEN_URL override the file.',
    '',
  ].join('\n')
}

export async function main(argv: string[], io: Io): Promise<number> {
  const [command, ...rest] = argv
  const wantsHelp = rest.includes('--help') || rest.includes('-h')

  if (command === undefined) {
    io.stderr.write(helpText(io))
    return 1
  }
  if (command === '--help' || command === '-h' || command === 'help' || wantsHelp) {
    io.stdout.write(helpText(io))
    return 0
  }

  switch (command) {
    case 'context':
      return context(rest, io)
    case 'today':
      return today(rest, io)
    case 'task':
      if (rest[0] === 'add') return taskAdd(rest.slice(1), io)
      break
    case 'remind':
      return remind(rest, io)
    case 'tell':
      return tell(rest, io)
    case 'recall':
      return recall(rest, io)
    case 'token':
      if (rest[0] === 'set') return tokenSet(rest.slice(1), io)
      break
    case 'mcp':
      // The MCP server is L-2 (#54).
      io.stderr.write('coriven: mcp is not yet available\n')
      return 1
  }
  // The arguments are not echoed: a mistyped command may hold a pasted token.
  io.stderr.write('coriven: unknown command; run coriven --help\n')
  return 1
}

declare const __CORIVEN_BIN__: boolean | undefined

if (typeof __CORIVEN_BIN__ !== 'undefined' && __CORIVEN_BIN__) {
  main(process.argv.slice(2), {
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    env: process.env,
  }).then(
    (code) => {
      process.exitCode = code
    },
    (err: unknown) => {
      process.stderr.write(`coriven: ${err instanceof Error ? err.message : String(err)}\n`)
      process.exitCode = 1
    },
  )
}
