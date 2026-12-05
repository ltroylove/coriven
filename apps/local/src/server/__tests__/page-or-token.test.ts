import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { IN_MEMORY, withServerDbEnv } from './db-env'

withServerDbEnv(() => IN_MEMORY)

const PORT = '3201'

let savedPort: string | undefined
beforeEach(() => {
  savedPort = process.env.PORT
  process.env.PORT = PORT
})
afterEach(() => {
  if (savedPort === undefined) delete process.env.PORT
  else process.env.PORT = savedPort
})

function request(headers: Record<string, string>): Request {
  return new Request(`http://127.0.0.1:${PORT}/api/chat`, { method: 'POST', headers })
}

async function setup() {
  const { getDb } = await import('../db')
  const { createToken } = await import('../tokens')
  const token = createToken(await getDb(), 'page-or-token test')
  const { requirePageOrToken } = await import('../page-or-token')
  return { token, requirePageOrToken }
}

describe('requirePageOrToken (in support of AC6)', () => {
  it("AC6: lets the service's own origin through, on 127.0.0.1 or localhost", async () => {
    const { requirePageOrToken } = await setup()
    expect(await requirePageOrToken(request({ origin: `http://127.0.0.1:${PORT}` }))).toBeNull()
    expect(await requirePageOrToken(request({ origin: `http://localhost:${PORT}` }))).toBeNull()
  })

  it('AC6: refuses a foreign or wrong-port origin with no token', async () => {
    const { requirePageOrToken } = await setup()
    for (const origin of ['http://evil.example', `http://127.0.0.1:9999`, `https://127.0.0.1:${PORT}`, 'null']) {
      expect((await requirePageOrToken(request({ origin })))?.status, origin).toBe(401)
    }
  })

  it('AC6: refuses a request with neither an origin nor a token', async () => {
    const { requirePageOrToken } = await setup()
    expect((await requirePageOrToken(request({})))?.status).toBe(401)
  })

  it('AC6: lets a valid token through with no origin, and refuses a bad one', async () => {
    const { token, requirePageOrToken } = await setup()
    expect(await requirePageOrToken(request({ authorization: `Bearer ${token}` }))).toBeNull()
    expect((await requirePageOrToken(request({ authorization: 'Bearer cvn_made-up' })))?.status).toBe(401)
  })

  it('AC6: refuses the own origin when the listening port is unknown', async () => {
    const { requirePageOrToken } = await setup()
    delete process.env.PORT
    expect((await requirePageOrToken(request({ origin: `http://127.0.0.1:${PORT}` })))?.status).toBe(401)
  })
})
