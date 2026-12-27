import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { withConfigFileEnv } from './config-env'

/** The Gemini SDK constructor, mocked: nothing here reaches the network. */
const sdk = vi.hoisted(() => ({
  gemini: vi.fn(),
}))

vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    constructor(options: unknown) {
      sdk.gemini(options)
    }
  },
}))

/** Made-up keys: never real ones. */
const GEMINI = 'gemini-made-up-key'

const { write } = withConfigFileEnv('coriven-ai-')

beforeEach(() => {
  vi.resetModules()
  sdk.gemini.mockClear()
})

describe('ai: no Anthropic client (issue 117)', () => {
  it('issue 117 AC1: ai.ts exports no anthropic, and does not import @anthropic-ai/sdk', async () => {
    const ai: Record<string, unknown> = await import('../ai')
    expect(ai).not.toHaveProperty('anthropic')
    const source = readFileSync(new URL('../ai.ts', import.meta.url), 'utf8')
    expect(source).not.toContain('@anthropic-ai/sdk')
  })
})

describe('ai: no key', () => {
  it('importing ai.ts with no keys does not throw', async () => {
    await expect(import('../ai')).resolves.toBeDefined()
  })

  it('issue 117 AC2: gemini() without a key throws MissingKeyError naming gemini_api_key and config.json', async () => {
    const { gemini, MissingKeyError } = await import('../ai')
    expect(() => gemini()).toThrow(MissingKeyError)
    expect(() => gemini()).toThrow(/gemini_api_key/)
    expect(() => gemini()).toThrow(/config\.json/)
    expect(sdk.gemini).not.toHaveBeenCalled()
  })
})

describe('ai: with a key', () => {
  it('issue 117 AC2: gemini() builds GoogleGenAI with { apiKey } once, and rebuilds it when config.json changes the key', async () => {
    write({ gemini_api_key: GEMINI })
    const { gemini } = await import('../ai')

    const first = gemini()
    expect(gemini()).toBe(first)
    expect(sdk.gemini).toHaveBeenCalledTimes(1)
    expect(sdk.gemini).toHaveBeenCalledWith({ apiKey: GEMINI })

    write({ gemini_api_key: 'gemini-made-up-edited-key' })
    expect(gemini()).not.toBe(first)
    expect(sdk.gemini).toHaveBeenCalledTimes(2)
    expect(sdk.gemini).toHaveBeenLastCalledWith({ apiKey: 'gemini-made-up-edited-key' })
  })

  it('chatModel() and sentinelModel() default to claude-sonnet-5-5 and claude-haiku-5-5', async () => {
    const { CHAT_MODEL, SENTINEL_MODEL, chatModel, sentinelModel } = await import('../ai')
    expect(CHAT_MODEL).toBe('claude-sonnet-5-5')
    expect(SENTINEL_MODEL).toBe('claude-haiku-5-5')
    expect(chatModel()).toBe('claude-sonnet-5-5')
    expect(sentinelModel()).toBe('claude-haiku-5-5')
  })

  it("chatModel() and sentinelModel() return config.json's models overrides", async () => {
    write({ models: { chat: 'made-up-chat-model', sentinel: 'made-up-sentinel-model' } })
    const { chatModel, sentinelModel } = await import('../ai')
    expect(chatModel()).toBe('made-up-chat-model')
    expect(sentinelModel()).toBe('made-up-sentinel-model')
  })
})
