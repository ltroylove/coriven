import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { run, startStandIn, tempHome, unreachableUrl, type RunResult, type StandIn } from './stand-in'
import { HOOK_TIMEOUT_MS } from '../index'

// Made up: never a real token.
const TOKEN = 'cvn_test_hook_fedcba9876543210'
// Short, so no test waits the real 5 s (Vitest's own default test timeout is also 5 s).
const SHORT_TIMEOUT_MS = 200

let server: StandIn
let home: ReturnType<typeof tempHome>
let env: Record<string, string>
const outputs: RunResult[] = []

async function hook(overrides: Record<string, string | undefined> = {}) {
  const r = await run(['context', '--hook'], {
    env: { ...env, ...overrides },
    hookTimeoutMs: SHORT_TIMEOUT_MS,
  })
  outputs.push(r)
  return r
}

/** Exit 0, nothing on stdout, exactly one line on stderr. */
function expectQuietFailure(r: RunResult) {
  expect(r.code).toBe(0)
  expect(r.stdout).toBe('')
  expect(r.stderr.endsWith('\n')).toBe(true)
  expect(r.stderr.trimEnd().split('\n')).toHaveLength(1)
}

beforeEach(async () => {
  server = await startStandIn()
  home = tempHome()
  env = { ...home.env, CORIVEN_TOKEN: TOKEN, CORIVEN_URL: server.url }
})

afterEach(async () => {
  // AC6: the token never appears in the hook's output.
  for (const o of outputs.splice(0)) {
    expect(o.stdout).not.toContain(TOKEN)
    expect(o.stderr).not.toContain(TOKEN)
  }
  await server.close()
  home.cleanup()
})

describe('AC4: context --hook never fails a session start', () => {
  it('AC4: prints the summary and exits 0 when the server answers', async () => {
    server.reply({ status: 200, body: 'Today:\n- Nothing scheduled.\n' })
    const r = await hook()
    expect(r.code).toBe(0)
    expect(r.stdout).toBe('Today:\n- Nothing scheduled.\n')
    expect(r.stderr).toBe('')
  })

  it('AC4: no token: nothing on stdout, one stderr line, exit 0, no request', async () => {
    const r = await hook({ CORIVEN_TOKEN: undefined })
    expectQuietFailure(r)
    expect(r.stderr).toContain('coriven token set')
    expect(server.requests).toHaveLength(0)
  })

  it('AC4: unreachable server: nothing on stdout, one stderr line, exit 0', async () => {
    const url = await unreachableUrl()
    const r = await hook({ CORIVEN_URL: url })
    expectQuietFailure(r)
    expect(r.stderr).toContain(url)
  })

  it('AC4: 401: nothing on stdout, one stderr line, exit 0', async () => {
    server.reply({ status: 401, body: { error: 'Unauthorized' } })
    const r = await hook()
    expectQuietFailure(r)
    expect(r.stderr).toContain('coriven token set')
  })

  it('AC4: 500: nothing on stdout, one stderr line, exit 0', async () => {
    server.reply({ status: 500, body: 'Internal\ntest\nfailure' })
    const r = await hook()
    expectQuietFailure(r)
    expect(r.stderr).toContain('500')
  })

  it('AC4: an answer after the timeout: nothing on stdout, one stderr line, exit 0', async () => {
    server.reply({ status: 200, body: 'Too late', delayMs: SHORT_TIMEOUT_MS * 5 })
    const started = Date.now()
    const r = await hook()
    expectQuietFailure(r)
    expect(r.stderr).toContain(`did not answer within ${SHORT_TIMEOUT_MS} ms`)
    expect(Date.now() - started).toBeLessThan(SHORT_TIMEOUT_MS * 5)
  })

  it('AC4: a bad argument still exits 0 with nothing on stdout', async () => {
    const r = await run(['context', '--hook', '--bogus'], { env, hookTimeoutMs: SHORT_TIMEOUT_MS })
    outputs.push(r)
    expectQuietFailure(r)
  })

  it("AC4: the hook's default timeout is 5000 ms", () => {
    expect(HOOK_TIMEOUT_MS).toBe(5000)
  })

  it('AC4: without --hook, the same failure exits 1', async () => {
    server.reply({ status: 500, body: 'x' })
    const r = await run(['context'], { env })
    outputs.push(r)
    expect(r.code).toBe(1)
  })
})
