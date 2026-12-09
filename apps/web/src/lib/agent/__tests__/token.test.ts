// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { generateAgentToken, hashAgentToken, AGENT_TOKEN_PATTERN } from '../token'

describe('generateAgentToken', () => {
  it('AC4: returns a cvn_ token of 43 base64url characters, its SHA-256 as lowercase hex, and its first 8 characters', () => {
    const { token, tokenHash, prefix } = generateAgentToken()

    expect(token).toMatch(/^cvn_[A-Za-z0-9_-]{43}$/)
    expect(token).toMatch(AGENT_TOKEN_PATTERN)
    expect(tokenHash).toMatch(/^[0-9a-f]{64}$/)
    expect(tokenHash).toBe(createHash('sha256').update(token).digest('hex'))
    expect(prefix).toBe(token.slice(0, 8))
    expect(prefix).toHaveLength(8)
  })

  it('AC4: two calls return different tokens', () => {
    const a = generateAgentToken()
    const b = generateAgentToken()
    expect(a.token).not.toBe(b.token)
    expect(a.tokenHash).not.toBe(b.tokenHash)
  })

  it('AC4: hashAgentToken returns the hash generateAgentToken gave', () => {
    const { token, tokenHash } = generateAgentToken()
    expect(hashAgentToken(token)).toBe(tokenHash)
  })

  it('AC4: AGENT_TOKEN_PATTERN is exactly /^cvn_[A-Za-z0-9_-]{43}$/', () => {
    expect(AGENT_TOKEN_PATTERN.source).toBe('^cvn_[A-Za-z0-9_-]{43}$')
    expect(AGENT_TOKEN_PATTERN.flags).toBe('')
  })
})
