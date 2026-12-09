import { beforeEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { TOOL_DEFINITIONS } from '@personal-assistant/types'
import { IN_MEMORY, withServerDbEnv } from './db-env'

withServerDbEnv(() => IN_MEMORY)

let db: Database.Database
let about: typeof import('../chat/about')
let prompt: typeof import('../chat/prompt')
let tools: typeof import('../tools')

beforeEach(async () => {
  about = await import('../chat/about')
  prompt = await import('../chat/prompt')
  tools = await import('../tools')
  db = await (await import('../db')).getDb()
})

const NOW = new Date('2026-03-10T12:00:00.000Z')
const TZ = 'America/Chicago'

/** True when `text` names `tool` as a whole word: `list_tasks` doesn't count inside `bulk_list_tasks`. */
const names = (text: string, tool: string) => new RegExp(`\\b${tool}\\b`).test(text)

describe('the About Coriven block', () => {
  it('AC1: names every tool apps/local runs, and no tool it does not run', () => {
    const block = about.aboutCoriven()
    const running = Object.keys(tools.TOOLS)
    expect(running.length).toBeGreaterThan(0)
    for (const name of running) expect(names(block, name), name).toBe(true)

    const notRunning = Object.keys(TOOL_DEFINITIONS).filter(name => !running.includes(name))
    expect(notRunning).toContain('get_email_thread')
    for (const name of notRunning) expect(names(block, name), name).toBe(false)
  })

  it('AC4: says Coriven runs only on this PC with its data in one local file, and what it cannot do yet', () => {
    const block = about.aboutCoriven()
    expect(block).toContain('runs only on this PC')
    expect(block).toContain('one local file')
    expect(block).toMatch(/can't yet/i)
    for (const missing of ['email', 'calendar', 'phone notifications']) expect(block).toContain(missing)
  })

  it('AC4: says what is sent to the AI providers, and does not claim nothing is shared', () => {
    const block = about.aboutCoriven()
    expect(block).not.toContain('nothing is shared')
    expect(block).toContain("Anthropic's API")
    expect(block).toContain("Google's Gemini API")
  })

  it('AC4: describes only the UI apps/local has, and says the chat, Activity and Settings are not there yet', () => {
    const block = about.aboutCoriven()
    expect(block).not.toContain('the chat is on the right')
    expect(block).toMatch(/no navigation, chat panel, Activity page or Settings page in the app yet/)
  })
})

describe('buildSystemPrompt', () => {
  it('AC2: the About block, the general-conversation guidance, the date and zone, then the context summary', () => {
    db.prepare('INSERT INTO goals (id, title, status, momentum) VALUES (?, ?, ?, ?)').run(
      'g1', 'Learn to juggle', 'active', 'stable',
    )
    const text = prompt.buildSystemPrompt(db, NOW, TZ)

    const positions = [
      text.indexOf(about.aboutCoriven()),
      text.indexOf(prompt.CONVERSATION_GUIDANCE),
      text.indexOf('It is Tuesday, March 10, 2026'),
      text.indexOf(`in the time zone ${TZ}`),
      text.indexOf('## Context'),
      text.indexOf('Learn to juggle'),
    ]
    for (const position of positions) expect(position).toBeGreaterThanOrEqual(0)
    expect(positions).toEqual([...positions].sort((a, b) => a - b))
    expect(text.startsWith('You are Coriven')).toBe(true)
    expect(prompt.CONVERSATION_GUIDANCE).toMatch(/general questions/)
  })

  it('AC3: holds none of the phrases that restricted the assistant to tasks', () => {
    const text = prompt.buildSystemPrompt(db, NOW, TZ).toLowerCase()
    for (const phrase of [
      'helps the user manage tasks and reminders',
      'only help with tasks',
      'I can only help',
      'only manage tasks',
    ]) {
      expect(text, phrase).not.toContain(phrase.toLowerCase())
    }
  })
})
