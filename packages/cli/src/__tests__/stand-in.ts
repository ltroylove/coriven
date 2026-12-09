// A stand-in for Coriven's agent routes: a node:http server on port 0 that records every request
// and answers with whatever the test sets. Never Coriven, never a live AI call.
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { main, type Io } from '../index'

export interface RecordedRequest {
  method: string
  url: string
  authorization: string | undefined
  contentType: string | undefined
  body: string
}

export interface Reply {
  status?: number
  body?: unknown
  contentType?: string
  delayMs?: number
}

export interface StandIn {
  url: string
  requests: RecordedRequest[]
  /** Sets the answer for the next requests. */
  reply(reply: Reply | ((req: RecordedRequest) => Reply)): void
  close(): Promise<void>
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (c: string) => (body += c))
    req.on('end', () => resolve(body))
    req.on('error', reject)
  })
}

export async function startStandIn(): Promise<StandIn> {
  const requests: RecordedRequest[] = []
  let replyFor: (req: RecordedRequest) => Reply = () => ({ status: 200, body: '' })
  const server: Server = createServer(async (req, res) => {
    const recorded: RecordedRequest = {
      method: req.method ?? '',
      url: req.url ?? '',
      authorization: req.headers.authorization,
      contentType: req.headers['content-type'],
      body: await readBody(req),
    }
    requests.push(recorded)
    const r = replyFor(recorded)
    const send = () => {
      if (res.destroyed) return
      const isText = typeof r.body === 'string'
      res.writeHead(r.status ?? 200, {
        'Content-Type': r.contentType ?? (isText ? 'text/plain; charset=utf-8' : 'application/json'),
      })
      res.end(isText ? (r.body as string) : JSON.stringify(r.body ?? null))
    }
    if (r.delayMs) setTimeout(send, r.delayMs)
    else send()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    reply(reply) {
      replyFor = typeof reply === 'function' ? reply : () => reply
    },
    close() {
      server.closeAllConnections()
      return new Promise((resolve) => server.close(() => resolve()))
    },
  }
}

/** A base URL nothing listens on: a port that was bound, then released. */
export async function unreachableUrl(): Promise<string> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return `http://127.0.0.1:${port}`
}

/** A fresh config folder under the OS temp folder; APPDATA, XDG_CONFIG_HOME and HOME all point at it. */
export function tempHome(): { dir: string; env: Record<string, string>; cleanup(): void } {
  const dir = mkdtempSync(path.join(tmpdir(), 'coriven-cli-'))
  return {
    dir,
    env: { APPDATA: dir, XDG_CONFIG_HOME: dir, HOME: dir },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

export interface RunResult {
  code: number
  stdout: string
  stderr: string
}

/** Runs the CLI in-process with captured output. */
export async function run(
  argv: string[],
  options: {
    env: Record<string, string | undefined>
    /** One string, or the exact Buffer chunks the stream yields. */
    stdin?: string | Buffer[]
    isTTY?: boolean
    hookTimeoutMs?: number
  },
): Promise<RunResult> {
  let stdout = ''
  let stderr = ''
  const chunks = options.stdin === undefined ? [] : Array.isArray(options.stdin) ? options.stdin : [options.stdin]
  const stdin = Readable.from(chunks) as Io['stdin']
  if (options.isTTY) stdin.isTTY = true
  const code = await main(argv, {
    stdin,
    stdout: { write: (s: string) => (stdout += s) },
    stderr: { write: (s: string) => (stderr += s) },
    env: options.env,
    hookTimeoutMs: options.hookTimeoutMs,
  })
  return { code, stdout, stderr }
}
