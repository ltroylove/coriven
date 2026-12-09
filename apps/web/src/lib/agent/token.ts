import { createHash, randomBytes } from 'node:crypto'

/**
 * Personal access tokens for the agent routes (ADR-016).
 *
 * A token is `cvn_` plus 32 random bytes as unpadded base64url (43 characters). Only its
 * SHA-256, as lowercase hex, is stored; the plaintext is shown to its owner once.
 */
export const AGENT_TOKEN_PATTERN = /^cvn_[A-Za-z0-9_-]{43}$/

export function hashAgentToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function generateAgentToken(): { token: string; tokenHash: string; prefix: string } {
  const token = `cvn_${randomBytes(32).toString('base64url')}`
  return { token, tokenHash: hashAgentToken(token), prefix: token.slice(0, 8) }
}
