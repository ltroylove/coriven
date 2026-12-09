// The coriven subcommands. Each takes its own arguments (after the subcommand's name) and the
// I/O it runs with, and returns an exit code. Nothing here prints the token.
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util'
import { TOOL_DEFINITIONS } from '@personal-assistant/types'
import { createClient, CorivenError, type Client } from './client'
import { ConfigError, configPath, resolveSettings, writeTokenConfig, type Env } from './config'
import { TimeError, withOffset } from './time'

export interface Writable {
  write(chunk: string): unknown
}

export interface Io {
  stdin: AsyncIterable<string | Buffer> & { isTTY?: boolean }
  stdout: Writable
  stderr: Writable
  env: Env
  /** The platform the config path is resolved for; defaults to process.platform. */
  platform?: NodeJS.Platform
  /** The hook's timeout, for tests; defaults to HOOK_TIMEOUT_MS. */
  hookTimeoutMs?: number
}

/** How long `context --hook` waits before giving up quietly. */
export const HOOK_TIMEOUT_MS = 5000

/** A mistake in how the command was called; printed with no stack, exit 1. */
export class UsageError extends Error {}

type EnumProperty = { enum?: unknown }

function enumValues(prop: unknown, what: string): readonly string[] {
  const values = (prop as EnumProperty | undefined)?.enum
  if (!Array.isArray(values)) throw new Error(`The tool registry has no ${what} list`)
  return values.map(String)
}

const createTaskProps = TOOL_DEFINITIONS.create_task.input_schema.properties as {
  priority?: unknown
  reminders?: { items?: { properties?: { recurrence_type?: unknown } } }
}

/** `create_task`'s priority values, from the shared tool registry. */
export const PRIORITIES = enumValues(createTaskProps.priority, 'priority')
/** `create_task`'s reminder `recurrence_type` values, from the shared tool registry. */
export const REPEATS = enumValues(
  createTaskProps.reminders?.items?.properties?.recurrence_type,
  'recurrence_type',
)

function line(out: Writable, text: string): void {
  out.write(text.endsWith('\n') ? text : `${text}\n`)
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** Prints a tool's content: pretty JSON when it is JSON, the text otherwise. */
function printContent(out: Writable, content: string): void {
  try {
    const parsed: unknown = JSON.parse(content)
    if (parsed !== null && typeof parsed === 'object') {
      line(out, JSON.stringify(parsed, null, 2))
      return
    }
  } catch {
    // not JSON: print as it is
  }
  line(out, content)
}

function parse<T extends ParseArgsOptionsConfig>(args: string[], options: T) {
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true })
  } catch (err) {
    throw new UsageError((err as Error).message)
  }
}

function clientFor(io: Io, timeoutMs?: number): Client {
  const settings = resolveSettings(io.env, io.platform)
  if (!settings.token) throw new CorivenError('No Coriven token: run `coriven token set`')
  return createClient({ baseUrl: settings.url, token: settings.token, timeoutMs })
}

/** Runs a command body, turning the expected failures into one stderr line and exit 1. */
async function guarded(io: Io, body: () => Promise<number>): Promise<number> {
  try {
    return await body()
  } catch (err) {
    if (
      err instanceof CorivenError ||
      err instanceof ConfigError ||
      err instanceof TimeError ||
      err instanceof UsageError
    ) {
      line(io.stderr, `coriven: ${err.message}`)
      return 1
    }
    throw err
  }
}

/** Runs a tool and prints its content; a tool error goes to stderr with exit 1. */
async function runTool(io: Io, name: string, input: Record<string, unknown>): Promise<number> {
  const result = await clientFor(io).tool(name, input)
  if (result.is_error) {
    line(io.stderr, result.content)
    return 1
  }
  printContent(io.stdout, result.content)
  return 0
}

function onePositional(positionals: string[], what: string): string {
  if (positionals.length !== 1 || positionals[0].trim() === '') {
    throw new UsageError(`expected one ${what}, in quotes`)
  }
  return positionals[0]
}

function oneOf(value: string | undefined, allowed: readonly string[], flag: string): string | undefined {
  if (value === undefined) return undefined
  if (!allowed.includes(value)) {
    throw new UsageError(`${flag} must be one of ${allowed.join(', ')}`)
  }
  return value
}

// stdin is decoded with one streaming decoder for the whole stream, so a UTF-8 character split
// across two chunks is kept whole rather than turned into replacement characters.
const decodeChunk = (decoder: TextDecoder, chunk: string | Buffer): string =>
  typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true })

async function readAll(stdin: Io['stdin']): Promise<string> {
  const decoder = new TextDecoder('utf-8')
  let text = ''
  for await (const chunk of stdin) text += decodeChunk(decoder, chunk)
  return text + decoder.decode()
}

async function readFirstLine(stdin: Io['stdin']): Promise<string> {
  const decoder = new TextDecoder('utf-8')
  let text = ''
  for await (const chunk of stdin) {
    text += decodeChunk(decoder, chunk)
    if (text.includes('\n')) break
  }
  return text.split(/\r?\n/)[0]
}

// ── context ────────────────────────────────────────────────────────────────────────────────────

export async function context(args: string[], io: Io): Promise<number> {
  // Known before parsing, so even a bad argument can't fail a session's start.
  const hook = args.includes('--hook')
  try {
    const { positionals } = parse(args, { hook: { type: 'boolean' } })
    if (positionals.length > 0) throw new UsageError('context takes no arguments')
    const timeoutMs = hook ? (io.hookTimeoutMs ?? HOOK_TIMEOUT_MS) : undefined
    const text = await clientFor(io, timeoutMs).contextText()
    line(io.stdout, text)
    return 0
  } catch (err) {
    if (!hook) return guarded(io, () => Promise.reject(err))
    // The SessionStart hook: a session must never fail to start because Coriven is down.
    line(io.stderr, `coriven: ${oneLine(err instanceof Error ? err.message : String(err))}`)
    return 0
  }
}

// ── today ──────────────────────────────────────────────────────────────────────────────────────

interface TodayJson {
  today?: {
    tasks?: Array<{ title?: string; due?: string; overdue?: boolean }>
    reminders?: Array<{ title?: string; at?: string }>
  }
}

export function today(args: string[], io: Io): Promise<number> {
  return guarded(io, async () => {
    const { positionals } = parse(args, {})
    if (positionals.length > 0) throw new UsageError('today takes no arguments')
    const json = (await clientFor(io).contextJson()) as TodayJson
    const tasks = json.today?.tasks ?? []
    const reminders = json.today?.reminders ?? []
    if (tasks.length === 0 && reminders.length === 0) {
      line(io.stdout, 'Nothing scheduled today.')
      return 0
    }
    for (const t of tasks) {
      line(io.stdout, `- ${t.title ?? ''} — due ${t.due ?? ''}${t.overdue ? ' (overdue)' : ''}`)
    }
    for (const r of reminders) line(io.stdout, `- Reminder: ${r.title ?? ''} at ${r.at ?? ''}`)
    return 0
  })
}

// ── task add ───────────────────────────────────────────────────────────────────────────────────

export function taskAdd(args: string[], io: Io): Promise<number> {
  return guarded(io, async () => {
    const { values, positionals } = parse(args, {
      due: { type: 'string' },
      priority: { type: 'string' },
      description: { type: 'string' },
    })
    const title = onePositional(positionals, 'title')
    const input: Record<string, unknown> = { title }
    if (values.due !== undefined) input.due_at = withOffset(String(values.due))
    const priority = oneOf(values.priority as string | undefined, PRIORITIES, '--priority')
    if (priority !== undefined) input.priority = priority
    if (values.description !== undefined) input.description = values.description
    return runTool(io, 'create_task', input)
  })
}

// ── remind ─────────────────────────────────────────────────────────────────────────────────────

export function remind(args: string[], io: Io): Promise<number> {
  return guarded(io, async () => {
    const { values, positionals } = parse(args, {
      at: { type: 'string' },
      repeat: { type: 'string' },
    })
    const title = onePositional(positionals, 'title')
    if (values.at === undefined) throw new UsageError('remind needs --at <time>')
    const remindAt = withOffset(String(values.at))
    const repeat = oneOf(values.repeat as string | undefined, REPEATS, '--repeat') ?? 'none'
    return runTool(io, 'create_task', {
      title,
      reminders: [{ remind_at: remindAt, recurrence_type: repeat }],
    })
  })
}

// ── tell ───────────────────────────────────────────────────────────────────────────────────────

export function tell(args: string[], io: Io): Promise<number> {
  return guarded(io, async () => {
    const { positionals } = parse(args, {})
    if (positionals.length > 1) throw new UsageError('expected one text, in quotes')
    let text = positionals[0]
    if (text === undefined) {
      if (io.stdin.isTTY) throw new UsageError('give the text as an argument, or pipe it on stdin')
      text = await readAll(io.stdin)
    }
    if (text.trim() === '') throw new UsageError('there is nothing to tell')
    const result = await clientFor(io).tell(text.trim())
    const { entities, facts, failed = [] } = result
    if (entities.length === 0 && facts.length === 0 && failed.length === 0) {
      line(io.stdout, 'Nothing saved.')
      return 0
    }
    if (entities.length > 0) {
      line(io.stdout, 'Entities:')
      for (const e of entities) line(io.stdout, `- ${e.name} (${e.type})`)
    }
    if (facts.length > 0) {
      line(io.stdout, 'Facts:')
      for (const f of facts) line(io.stdout, `- ${f}`)
    }
    if (failed.length > 0) {
      line(io.stdout, 'Failed:')
      for (const f of failed) line(io.stdout, `- ${f}`)
    }
    return 0
  })
}

// ── recall ─────────────────────────────────────────────────────────────────────────────────────

export function recall(args: string[], io: Io): Promise<number> {
  return guarded(io, async () => {
    const { values, positionals } = parse(args, { limit: { type: 'string' } })
    const query = onePositional(positionals, 'query')
    const input: Record<string, unknown> = { query }
    if (values.limit !== undefined) {
      const limit = Number(values.limit)
      if (!Number.isInteger(limit) || limit < 1) throw new UsageError('--limit must be a whole number above 0')
      input.limit = limit
    }
    return runTool(io, 'recall_memories', input)
  })
}

// ── token set ──────────────────────────────────────────────────────────────────────────────────

export function tokenSet(args: string[], io: Io): Promise<number> {
  return guarded(io, async () => {
    const { values, positionals } = parse(args, { url: { type: 'string' } })
    if (positionals.length > 0) {
      // Never echo it: a positional here may well be the token itself.
      throw new UsageError('token set reads the token from stdin, not from an argument')
    }
    let url: string | undefined
    if (values.url !== undefined) {
      url = String(values.url).replace(/\/+$/, '')
      let parsed: URL
      try {
        parsed = new URL(url)
      } catch {
        throw new UsageError('--url must be a URL, such as http://127.0.0.1:3202')
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new UsageError('--url must start with http:// or https://')
      }
    }
    if (io.stdin.isTTY) line(io.stderr, 'Paste the Coriven token, then press Enter:')
    const token = (await readFirstLine(io.stdin)).trim()
    if (!token.startsWith('cvn_') || token.length <= 4 || /\s/.test(token)) {
      throw new UsageError('that is not a Coriven token (it must start with cvn_); nothing was saved')
    }
    const file = writeTokenConfig(io.env, { token, url }, io.platform)
    line(io.stdout, `Token saved to ${file}`)
    if (url !== undefined) line(io.stdout, `Base URL: ${url}`)
    return 0
  })
}

/** The config file's path, for the help text; undefined when it can't be resolved. */
export function configPathOrUndefined(io: Io): string | undefined {
  try {
    return configPath(io.env, io.platform)
  } catch {
    return undefined
  }
}
