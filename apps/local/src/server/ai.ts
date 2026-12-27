import { GoogleGenAI } from '@google/genai'
import { geminiKey, models } from './config-file'

/**
 * The Gemini client, built on demand from the key in `config.json` (`config-file.ts`), and the
 * Claude model names. Claude itself runs through the owner's Claude Code login (`claude.ts`), never
 * an API key, so there is no Anthropic client here.
 *
 * Nothing is built at import, so a missing key is a `MissingKeyError` when the client is asked for,
 * not a crash. The client is cached by its key only, so an edited `config.json` takes effect without
 * a restart. Gemini gets its key passed explicitly (decision 006).
 */

export const CHAT_MODEL = 'claude-sonnet-5-5'
export const SENTINEL_MODEL = 'claude-haiku-5-5'

/** The client was asked for without its key. The message names the key and where it goes, never a value. */
export class MissingKeyError extends Error {
  constructor(
    public readonly fileKey: 'gemini_api_key',
    envVar: 'GEMINI_API_KEY',
  ) {
    super(`No ${fileKey} is set: add it to config.json (or set ${envVar})`)
    this.name = 'MissingKeyError'
  }
}

let geminiCache: { key: string; client: GoogleGenAI } | undefined

export function gemini(): GoogleGenAI {
  const apiKey = geminiKey()
  if (!apiKey) throw new MissingKeyError('gemini_api_key', 'GEMINI_API_KEY')
  if (geminiCache?.key !== apiKey) geminiCache = { key: apiKey, client: new GoogleGenAI({ apiKey }) }
  return geminiCache.client
}

/** The chat model: `models.chat` from `config.json`, else `CHAT_MODEL`. */
export function chatModel(): string {
  return models().chat ?? CHAT_MODEL
}

/** The Sentinel's model: `models.sentinel` from `config.json`, else `SENTINEL_MODEL`. */
export function sentinelModel(): string {
  return models().sentinel ?? SENTINEL_MODEL
}
