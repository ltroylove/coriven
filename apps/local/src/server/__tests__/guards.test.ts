import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NextRequest } from 'next/server'
import { checkHost, checkOrigin } from '../guards'
import { middleware } from '../../middleware'

const PORT = '3201'

function request(path: string, headers: Record<string, string>, method = 'GET'): NextRequest {
  return new NextRequest(`http://127.0.0.1:${PORT}${path}`, { method, headers })
}

function corsHeaders(res: Response): string[] {
  return [...res.headers.keys()].filter(k => k.toLowerCase().startsWith('access-control-allow-'))
}

let savedPort: string | undefined
beforeEach(() => {
  savedPort = process.env.PORT
  process.env.PORT = PORT
})
afterEach(() => {
  if (savedPort === undefined) delete process.env.PORT
  else process.env.PORT = savedPort
})

describe('AC1: the Host guard', () => {
  it('AC1: refuses a foreign, wrong-port or missing Host', () => {
    expect(checkHost('evil.example', PORT)).toBe(false)
    expect(checkHost('127.0.0.1:9999', PORT)).toBe(false)
    expect(checkHost('127.0.0.1', PORT)).toBe(false)
    expect(checkHost('localhost.evil.example:3201', PORT)).toBe(false)
    expect(checkHost(null, PORT)).toBe(false)
    expect(checkHost('', PORT)).toBe(false)
  })

  it('AC1: lets 127.0.0.1:<port> and localhost:<port> through', () => {
    expect(checkHost('127.0.0.1:3201', PORT)).toBe(true)
    expect(checkHost('localhost:3201', PORT)).toBe(true)
    expect(checkHost('LOCALHOST:3201', PORT)).toBe(true)
  })

  it('AC1: refuses every Host when the listening port is unknown', () => {
    expect(checkHost('127.0.0.1:3201', undefined)).toBe(false)
  })

  it('AC1: middleware returns 403 for a wrong or missing Host', () => {
    expect(middleware(request('/api/health', { host: 'evil.example' })).status).toBe(403)
    expect(middleware(request('/api/health', { host: '127.0.0.1:9999' })).status).toBe(403)
    expect(middleware(request('/api/health', {})).status).toBe(403)
  })

  it('AC1: middleware lets 127.0.0.1:<port> and localhost:<port> through', () => {
    expect(middleware(request('/api/health', { host: '127.0.0.1:3201' })).status).toBe(200)
    expect(middleware(request('/api/health', { host: 'localhost:3201' })).status).toBe(200)
    expect(middleware(request('/api/health', { host: '127.0.0.1:3201' })).headers.get('x-middleware-next')).toBe('1')
  })

  it('AC1: middleware refuses everything when PORT is not set', () => {
    delete process.env.PORT
    expect(middleware(request('/api/health', { host: '127.0.0.1:3201' })).status).toBe(403)
  })
})

describe('AC2: the Origin guard', () => {
  it('AC2: refuses a foreign Origin', () => {
    expect(checkOrigin('http://evil.example', PORT)).toBe(false)
    expect(checkOrigin('http://127.0.0.1:9999', PORT)).toBe(false)
    expect(checkOrigin('https://127.0.0.1:3201', PORT)).toBe(false)
    expect(checkOrigin('null', PORT)).toBe(false)
  })

  it("AC2: lets the service's own Origin, and no Origin, through", () => {
    expect(checkOrigin('http://127.0.0.1:3201', PORT)).toBe(true)
    expect(checkOrigin('http://localhost:3201', PORT)).toBe(true)
    expect(checkOrigin(null, PORT)).toBe(true)
  })

  it('AC2: middleware returns 403 for a foreign Origin', () => {
    const host = '127.0.0.1:3201'
    expect(middleware(request('/api/health', { host, origin: 'http://evil.example' })).status).toBe(403)
    expect(middleware(request('/api/health', { host, origin: 'http://127.0.0.1:9999' }, 'POST')).status).toBe(403)
  })

  it("AC2: middleware lets the service's own Origin, and no Origin, through", () => {
    const host = '127.0.0.1:3201'
    expect(middleware(request('/api/health', { host, origin: 'http://127.0.0.1:3201' })).status).toBe(200)
    expect(middleware(request('/api/health', { host, origin: 'http://localhost:3201' })).status).toBe(200)
    expect(middleware(request('/api/health', { host })).status).toBe(200)
  })
})

describe('AC3: no CORS', () => {
  it('AC3: no middleware response carries an Access-Control-Allow-* header', () => {
    const host = '127.0.0.1:3201'
    const responses = [
      middleware(request('/api/health', { host })),
      middleware(request('/api/health', { host: 'evil.example' })),
      middleware(request('/api/health', { host, origin: 'http://evil.example' })),
      middleware(request('/api/health', { host, origin: 'http://evil.example', 'access-control-request-method': 'POST' }, 'OPTIONS')),
      middleware(request('/api/health', { host, origin: 'http://127.0.0.1:3201' }, 'OPTIONS')),
      middleware(request('/api/health', { host }, 'OPTIONS')),
    ]
    for (const res of responses) expect(corsHeaders(res)).toEqual([])
  })

  it('AC3: an OPTIONS preflight from a foreign Origin is refused', () => {
    const res = middleware(
      request('/api/health', { host: '127.0.0.1:3201', origin: 'http://evil.example' }, 'OPTIONS'),
    )
    expect(res.status).toBe(403)
  })
})
