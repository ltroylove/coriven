import { beforeEach, describe, expect, it, vi } from 'vitest'
import { withConfigFileEnv } from './config-env'

/** The SDK constructors, mocked: nothing here reaches the network. */
const sdk = vi.hoisted(() => ({
  anthropic: vi.fn(),
  gemini: vi.fn(),
}))

vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    constructor(options: unknown) {
      sdk.anthropic(options)
    }
  },
}))

vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    constructor(options: unknown) {
      sdk.gemini(options)
    }
  },
}))

/** Made-up keys: never real ones. */
const ANTHROPIC = 'sk-ant-made-up-key'
const GEMINI = 'gemini-made-up-key'

const { write } = withConfigFileEnv('coriven-ai-')

beforeEach(() => {
  vi.resetModules()
  sdk.anthropic.mockClear()
  sdk.gemini.mockClear()
})

describe('ai: no key', () => {
  it('AC9: importing ai.ts with no keys does not throw', async () => {
    await expect(import('../ai')).resolves.toBeDefined()
  })

  it('AC9: anthropic() without a key throws MissingKeyError naming anthropic_api_key and config.json', async () => {
    const { anthropic, MissingKeyError } = await import('../ai')
    expect(() => anthropic()).toThrow(MissingKeyError)
    expect(() => anthropic()).toThrow(/anthropic_api_key/)
    expect(() => anthropic()).toThrow(/config\.json/)
    expect(sdk.anthropic).not.toHaveBeenCalled()
  })

  it('AC9: gemini() without a key throws MissingKeyError naming gemini_api_key and config.json', async () => {
    const { gemini, MissingKeyError } = await import('../ai')
    expect(() => gemini()).toThrow(MissingKeyError)
    expect(() => gemini()).toThrow(/gemini_api_key/)
    expect(() => gemini()).toThrow(/config\.json/)
    expect(sdk.gemini).not.toHaveBeenCalled()
  })
})

describe('ai: with keys', () => {
  it('AC10: anthropic() and gemini() each construct their SDK client with { apiKey } and its own key', async () => {
    write({ anthropic_api_key: ANTHROPIC, gemini_api_key: GEMINI })
    const { anthropic, gemini } = await import('../ai')

    anthropic()
    gemini()

    expect(sdk.anthropic).toHaveBeenCalledTimes(1)
    expect(sdk.anthropic).toHaveBeenCalledWith({ apiKey: ANTHROPIC })
    expect(sdk.gemini).toHaveBeenCalledTimes(1)
    expect(sdk.gemini).toHaveBeenCalledWith({ apiKey: GEMINI })
  })

  it('AC10: a client is reused for the same key and rebuilt when config.json changes the key', async () => {
    write({ anthropic_api_key: ANTHROPIC })
    const { anthropic } = await import('../ai')

    const first = anthropic()
    expect(anthropic()).toBe(first)
    expect(sdk.anthropic).toHaveBeenCalledTimes(1)

    write({ anthropic_api_key: 'sk-ant-made-up-edited-key' })
    expect(anthropic()).not.toBe(first)
    expect(sdk.anthropic).toHaveBeenLastCalledWith({ apiKey: 'sk-ant-made-up-edited-key' })
  })

  it('AC10: chatModel() and sentinelModel() default to claude-sonnet-5-5 and claude-haiku-5-5', async () => {
    const { CHAT_MODEL, SENTINEL_MODEL, chatModel, sentinelModel } = await import('../ai')
    expect(CHAT_MODEL).toBe('claude-sonnet-5-5')
    expect(SENTINEL_MODEL).toBe('claude-haiku-5-5')
    expect(chatModel()).toBe('claude-sonnet-5-5')
    expect(sentinelModel()).toBe('claude-haiku-5-5')
  })

  it("AC10: chatModel() and sentinelModel() return config.json's models overrides", async () => {
    write({ models: { chat: 'made-up-chat-model', sentinel: 'made-up-sentinel-model' } })
    const { chatModel, sentinelModel } = await import('../ai')
    expect(chatModel()).toBe('made-up-chat-model')
    expect(sentinelModel()).toBe('made-up-sentinel-model')
  })
})
