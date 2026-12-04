// The one HTTP client for Coriven's agent routes (the contract in Docs/open-work.md):
//   POST /api/agent/tools/:name  → { content, is_error }, status 200 whenever the tool ran
//   POST /api/agent/tell { text } → { entities, facts, failed }
//   GET  /api/agent/context       → text, or JSON with ?format=json
// Every request carries `Authorization: Bearer <token>`. Failures become typed errors whose
// messages name the base URL and never the token.

export const DEFAULT_TIMEOUT_MS = 60_000

export class CorivenError extends Error {}

/** 401: the token is missing, wrong or revoked. */
export class UnauthorizedError extends CorivenError {
  constructor() {
    super('Coriven token missing, wrong or revoked: run `coriven token set`')
  }
}

/** 404 from the tools route: no tool by that name. */
export class UnknownToolError extends CorivenError {
  constructor(readonly tool: string) {
    super(`Unknown tool: ${tool}`)
  }
}

/** Any other status that isn't 200. */
export class HttpStatusError extends CorivenError {
  constructor(readonly status: number, baseUrl: string, detail?: string) {
    super(`Coriven at ${baseUrl} answered with status ${status}${detail ? `: ${detail}` : ''}`)
  }
}

/** The server could not be reached. */
export class NetworkError extends CorivenError {
  constructor(baseUrl: string, detail?: string) {
    super(`Could not reach Coriven at ${baseUrl}${detail ? ` (${detail})` : ''}`)
  }
}

/** The server did not answer in time. */
export class TimeoutError extends CorivenError {
  constructor(baseUrl: string, readonly timeoutMs: number) {
    super(`Coriven at ${baseUrl} did not answer within ${timeoutMs} ms`)
  }
}

export interface ToolResult {
  content: string
  is_error: boolean
}

export interface TellResult {
  entities: Array<{ name: string; type: string }>
  facts: string[]
  failed?: string[]
}

export interface ClientOptions {
  baseUrl: string
  token: string
  timeoutMs?: number
}

export interface Client {
  tool(name: string, input: Record<string, unknown>): Promise<ToolResult>
  tell(text: string): Promise<TellResult>
  contextText(): Promise<string>
  contextJson(): Promise<unknown>
}

/** A short, single-line detail from an error body: its `error` field when it is JSON. */
function detailOf(body: string): string | undefined {
  let detail = body
  try {
    const parsed = JSON.parse(body) as { error?: unknown }
    if (parsed && typeof parsed.error === 'string') detail = parsed.error
  } catch {
    // not JSON: use the text
  }
  detail = detail.replace(/\s+/g, ' ').trim()
  if (detail === '') return undefined
  return detail.length > 200 ? `${detail.slice(0, 200)}…` : detail
}

export function createClient(options: ClientOptions): Client {
  const baseUrl = options.baseUrl.replace(/\/+$/, '')
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS

  async function request(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    on404?: () => CorivenError,
  ): Promise<{ text: string }> {
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)
    try {
      const headers: Record<string, string> = { Authorization: `Bearer ${options.token}` }
      if (body !== undefined) headers['Content-Type'] = 'application/json'
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      })
      const text = await res.text()
      if (res.status === 401) throw new UnauthorizedError()
      if (res.status === 404 && on404) throw on404()
      if (res.status !== 200) throw new HttpStatusError(res.status, baseUrl, detailOf(text))
      return { text }
    } catch (err) {
      if (err instanceof CorivenError) throw err
      if (timedOut) throw new TimeoutError(baseUrl, timeoutMs)
      const cause = (err as { cause?: { code?: unknown } }).cause
      const code = cause && typeof cause.code === 'string' ? cause.code : undefined
      throw new NetworkError(baseUrl, code)
    } finally {
      clearTimeout(timer)
    }
  }

  function parseJson(text: string): unknown {
    try {
      return JSON.parse(text)
    } catch {
      throw new CorivenError(`Coriven at ${baseUrl} answered with something that isn't JSON`)
    }
  }

  return {
    async tool(name, input) {
      const { text } = await request(
        'POST',
        `/api/agent/tools/${encodeURIComponent(name)}`,
        input,
        () => new UnknownToolError(name),
      )
      const parsed = parseJson(text) as Partial<ToolResult>
      return { content: String(parsed.content ?? ''), is_error: parsed.is_error === true }
    },
    async tell(text) {
      const res = await request('POST', '/api/agent/tell', { text })
      const parsed = parseJson(res.text) as Partial<TellResult>
      return {
        entities: Array.isArray(parsed.entities) ? parsed.entities : [],
        facts: Array.isArray(parsed.facts) ? parsed.facts : [],
        failed: Array.isArray(parsed.failed) ? parsed.failed : [],
      }
    },
    async contextText() {
      return (await request('GET', '/api/agent/context')).text
    },
    async contextJson() {
      return parseJson((await request('GET', '/api/agent/context?format=json')).text)
    },
  }
}
