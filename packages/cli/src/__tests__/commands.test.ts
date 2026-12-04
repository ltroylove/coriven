import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { run, startStandIn, tempHome, unreachableUrl, type RunResult, type StandIn } from './stand-in'
import { withOffset } from '../time'

// Made up: never a real token.
const TOKEN = 'cvn_test_commands_0123456789abcdef'

let server: StandIn
let home: ReturnType<typeof tempHome>
let env: Record<string, string>
const outputs: RunResult[] = []

async function cli(argv: string[], options: { stdin?: string | Buffer[]; env?: Record<string, string> } = {}) {
  const result = await run(argv, { env: options.env ?? env, stdin: options.stdin })
  outputs.push(result)
  return result
}

beforeEach(async () => {
  server = await startStandIn()
  home = tempHome()
  env = { ...home.env, CORIVEN_TOKEN: TOKEN, CORIVEN_URL: server.url }
})

afterEach(async () => {
  // AC6: the token never appears in anything the CLI printed, error output included.
  for (const o of outputs.splice(0)) {
    expect(o.stdout).not.toContain(TOKEN)
    expect(o.stderr).not.toContain(TOKEN)
  }
  await server.close()
  home.cleanup()
})

const toolReply = (content: unknown, is_error = false) => ({
  status: 200,
  body: { content: typeof content === 'string' ? content : JSON.stringify(content), is_error },
})

describe('AC1: each subcommand sends the right request and prints the result', () => {
  it('AC1: context GETs /api/agent/context with the Bearer token and prints the text', async () => {
    server.reply({ status: 200, body: "Today:\n- Water the plants — due 15:00\n" })
    const r = await cli(['context'])
    expect(r.code).toBe(0)
    expect(server.requests).toHaveLength(1)
    const [req] = server.requests
    expect(req.method).toBe('GET')
    expect(req.url).toBe('/api/agent/context')
    expect(req.authorization).toBe(`Bearer ${TOKEN}`)
    expect(r.stdout).toBe("Today:\n- Water the plants — due 15:00\n")
  })

  it('AC1: today GETs the JSON context and prints tasks and reminders one per line', async () => {
    server.reply({
      status: 200,
      body: {
        timezone: 'UTC',
        today: {
          tasks: [
            { title: 'Pay the made-up bill', due: '09:00', overdue: true },
            { title: 'Call the test plumber', due: '14:00', overdue: false },
          ],
          reminders: [{ title: 'Stretch', at: '16:30' }],
        },
        goals: [],
        people: [],
        facts: [],
        trimmed: false,
      },
    })
    const r = await cli(['today'])
    expect(r.code).toBe(0)
    const [req] = server.requests
    expect(req.method).toBe('GET')
    expect(req.url).toBe('/api/agent/context?format=json')
    expect(req.authorization).toBe(`Bearer ${TOKEN}`)
    expect(r.stdout.trim().split('\n')).toEqual([
      '- Pay the made-up bill — due 09:00 (overdue)',
      '- Call the test plumber — due 14:00',
      '- Reminder: Stretch at 16:30',
    ])
  })

  it('AC1: today says so when nothing is scheduled', async () => {
    server.reply({ status: 200, body: { today: { tasks: [], reminders: [] } } })
    const r = await cli(['today'])
    expect(r.code).toBe(0)
    expect(r.stdout).toBe('Nothing scheduled today.\n')
  })

  it('AC1: task add POSTs create_task with title, due_at, priority and description', async () => {
    server.reply(toolReply({ id: 't1', title: 'Buy test bulbs', priority: 'high' }))
    const r = await cli([
      'task', 'add', 'Buy test bulbs',
      '--due', '2026-12-05T15:00:00Z',
      '--priority', 'high',
      '--description', 'The made-up kind',
    ])
    expect(r.code).toBe(0)
    const [req] = server.requests
    expect(req.method).toBe('POST')
    expect(req.url).toBe('/api/agent/tools/create_task')
    expect(req.authorization).toBe(`Bearer ${TOKEN}`)
    expect(req.contentType).toBe('application/json')
    expect(JSON.parse(req.body)).toEqual({
      title: 'Buy test bulbs',
      due_at: '2026-12-05T15:00:00Z',
      priority: 'high',
      description: 'The made-up kind',
    })
    expect(r.stdout).toContain('"title": "Buy test bulbs"')
  })

  it('AC1: task add with only a title sends only the title', async () => {
    server.reply(toolReply({ id: 't2', title: 'Plain' }))
    const r = await cli(['task', 'add', 'Plain'])
    expect(r.code).toBe(0)
    expect(JSON.parse(server.requests[0].body)).toEqual({ title: 'Plain' })
  })

  it('AC1: remind POSTs create_task with one reminders entry, recurrence none by default', async () => {
    server.reply(toolReply({ id: 't3', title: 'Water the plants', task_reminders: [{ remind_at: '2026-12-05T15:00:00Z' }] }))
    const r = await cli(['remind', 'Water the plants', '--at', '2026-12-05T15:00:00Z'])
    expect(r.code).toBe(0)
    const [req] = server.requests
    expect(req.method).toBe('POST')
    expect(req.url).toBe('/api/agent/tools/create_task')
    expect(req.authorization).toBe(`Bearer ${TOKEN}`)
    expect(JSON.parse(req.body)).toEqual({
      title: 'Water the plants',
      reminders: [{ remind_at: '2026-12-05T15:00:00Z', recurrence_type: 'none' }],
    })
    expect(r.stdout).toContain('Water the plants')
    expect(r.stdout).toContain('task_reminders')
  })

  it('AC1: remind --repeat sends the recurrence', async () => {
    server.reply(toolReply({ id: 't4' }))
    const r = await cli(['remind', 'Stand up', '--at', '2026-12-05T09:00:00+01:00', '--repeat', 'weekdays'])
    expect(r.code).toBe(0)
    expect(JSON.parse(server.requests[0].body).reminders).toEqual([
      { remind_at: '2026-12-05T09:00:00+01:00', recurrence_type: 'weekdays' },
    ])
  })

  it('AC1: tell with an argument POSTs { text } and prints entities, facts and failed', async () => {
    server.reply({
      status: 200,
      body: {
        entities: [{ name: 'Sam Example', type: 'person' }],
        facts: ['Sam Example likes made-up tea'],
        failed: ['fact: one test failure'],
      },
    })
    const r = await cli(['tell', 'Sam Example likes made-up tea'])
    expect(r.code).toBe(0)
    const [req] = server.requests
    expect(req.method).toBe('POST')
    expect(req.url).toBe('/api/agent/tell')
    expect(req.authorization).toBe(`Bearer ${TOKEN}`)
    expect(req.contentType).toBe('application/json')
    expect(JSON.parse(req.body)).toEqual({ text: 'Sam Example likes made-up tea' })
    expect(r.stdout).toBe(
      'Entities:\n- Sam Example (person)\nFacts:\n- Sam Example likes made-up tea\nFailed:\n- fact: one test failure\n',
    )
  })

  it('AC1: tell reads the text from stdin when no argument is given', async () => {
    server.reply({ status: 200, body: { entities: [], facts: ['The test cat is grey'], failed: [] } })
    const r = await cli(['tell'], { stdin: 'The test cat is grey\n' })
    expect(r.code).toBe(0)
    expect(server.requests[0].method).toBe('POST')
    expect(server.requests[0].url).toBe('/api/agent/tell')
    expect(server.requests[0].authorization).toBe(`Bearer ${TOKEN}`)
    expect(JSON.parse(server.requests[0].body)).toEqual({ text: 'The test cat is grey' })
    expect(r.stdout).toBe('Facts:\n- The test cat is grey\n')
  })

  it('AC1: tell keeps a UTF-8 character that stdin splits across two chunks', async () => {
    server.reply({ status: 200, body: { entities: [], facts: [], failed: [] } })
    const bytes = Buffer.from('Café test note', 'utf8')
    const split = bytes.indexOf(0xc3) + 1 // between the two bytes of é
    const r = await cli(['tell'], { stdin: [bytes.subarray(0, split), bytes.subarray(split)] })
    expect(r.code).toBe(0)
    expect(JSON.parse(server.requests[0].body)).toEqual({ text: 'Café test note' })
  })

  it('AC1: recall POSTs recall_memories with query and limit and prints the matches', async () => {
    server.reply(toolReply('1. The test cat is grey (0.91)'))
    const r = await cli(['recall', 'cat colour', '--limit', '3'])
    expect(r.code).toBe(0)
    const [req] = server.requests
    expect(req.method).toBe('POST')
    expect(req.url).toBe('/api/agent/tools/recall_memories')
    expect(req.authorization).toBe(`Bearer ${TOKEN}`)
    expect(JSON.parse(req.body)).toEqual({ query: 'cat colour', limit: 3 })
    expect(r.stdout).toBe('1. The test cat is grey (0.91)\n')
  })

  it('AC1: recall without --limit sends only the query', async () => {
    server.reply(toolReply('No memories found.'))
    await cli(['recall', 'anything'])
    expect(JSON.parse(server.requests[0].body)).toEqual({ query: 'anything' })
  })

  it('AC1: --priority and --repeat outside their lists are refused before any request', async () => {
    const a = await cli(['task', 'add', 'X', '--priority', 'whenever'])
    const b = await cli(['remind', 'X', '--at', '2026-12-05T15:00:00Z', '--repeat', 'hourly'])
    expect(a.code).toBe(1)
    expect(a.stderr).toContain('--priority must be one of low, medium, high, urgent')
    expect(b.code).toBe(1)
    expect(b.stderr).toContain('--repeat must be one of none, daily, weekdays, weekly, monthly, yearly')
    expect(server.requests).toHaveLength(0)
  })

  it('AC1: --help lists every subcommand, and mcp is not yet available', async () => {
    const help = await cli(['--help'])
    expect(help.code).toBe(0)
    for (const name of ['context', 'today', 'task add', 'remind', 'tell', 'recall', 'token set', 'mcp']) {
      expect(help.stdout).toContain(name)
    }
    const mcp = await cli(['mcp'])
    expect(mcp.code).toBe(1)
    expect(mcp.stderr).toContain('not yet available')
  })
})

describe('AC2: times are sent with an offset', () => {
  it('AC2: remind --at without an offset sends the local time with its local offset', async () => {
    server.reply(toolReply({ id: 't5' }))
    const r = await cli(['remind', 'Water the plants', '--at', '2026-12-05T15:00'])
    expect(r.code).toBe(0)
    const sent: string = JSON.parse(server.requests[0].body).reminders[0].remind_at
    expect(sent).toMatch(/^2026-12-05T15:00:00[+-]\d{2}:\d{2}$/)
    // The same instant as 15:00 on this machine's clock.
    expect(Date.parse(sent)).toBe(new Date(2026, 11, 5, 15, 0, 0).getTime())
  })

  it('AC2: task add --due without an offset sends the local time with its local offset', async () => {
    server.reply(toolReply({ id: 't6' }))
    const r = await cli(['task', 'add', 'File the test form', '--due', '2026-07-01T08:30:15'])
    expect(r.code).toBe(0)
    const sent: string = JSON.parse(server.requests[0].body).due_at
    expect(sent).toMatch(/^2026-07-01T08:30:15[+-]\d{2}:\d{2}$/)
    expect(Date.parse(sent)).toBe(new Date(2026, 6, 1, 8, 30, 15).getTime())
  })

  it('AC2: an explicit offset or Z is sent unchanged', async () => {
    server.reply(toolReply({ id: 't7' }))
    await cli(['remind', 'A', '--at', '2026-12-05T15:00:00-06:00'])
    await cli(['task', 'add', 'B', '--due', '2026-12-05T21:00Z'])
    await cli(['remind', 'C', '--at', '2026-12-05T15:00:00.250+05:30'])
    expect(JSON.parse(server.requests[0].body).reminders[0].remind_at).toBe('2026-12-05T15:00:00-06:00')
    expect(JSON.parse(server.requests[1].body).due_at).toBe('2026-12-05T21:00Z')
    expect(JSON.parse(server.requests[2].body).reminders[0].remind_at).toBe('2026-12-05T15:00:00.250+05:30')
  })

  it.each([
    'Friday at 3',
    '2026-13-01T10:00',
    '2026-02-30T10:00',
    '2026-12-05T25:00',
    '2026-12-05',
    '2026-12-05T15:00+99:00',
  ])('AC2: refuses %s with exit 1 and sends no request', async (value) => {
    const a = await cli(['remind', 'X', '--at', value])
    const b = await cli(['task', 'add', 'X', '--due', value])
    for (const r of [a, b]) {
      expect(r.code).toBe(1)
      expect(r.stderr).toContain('Not a valid ISO 8601 time')
      expect(r.stdout).toBe('')
    }
    expect(server.requests).toHaveLength(0)
  })

  it('AC2: withOffset keeps fractional seconds and adds the local offset', () => {
    const out = withOffset('2026-12-05T15:00:00.5')
    expect(out).toMatch(/^2026-12-05T15:00:00\.500[+-]\d{2}:\d{2}$/)
    expect(Date.parse(out)).toBe(new Date(2026, 11, 5, 15, 0, 0, 500).getTime())
  })
})

describe('AC3: errors go to stderr with exit 1', () => {
  it('AC3: a tool answer with is_error true prints content to stderr and exits 1', async () => {
    server.reply(toolReply('Blocked by a locked constraint: no test tasks after 22:00', true))
    const r = await cli(['task', 'add', 'Late test task'])
    expect(r.code).toBe(1)
    expect(r.stdout).toBe('')
    expect(r.stderr).toBe('Blocked by a locked constraint: no test tasks after 22:00\n')
  })

  it('AC3: a 401 prints the token set hint and exits 1, on every route', async () => {
    server.reply({ status: 401, body: { error: 'Unauthorized' } })
    for (const argv of [['context'], ['today'], ['task', 'add', 'X'], ['tell', 'x'], ['recall', 'x']]) {
      const r = await cli(argv)
      expect(r.code).toBe(1)
      expect(r.stdout).toBe('')
      expect(r.stderr).toContain('Coriven token missing, wrong or revoked: run `coriven token set`')
    }
  })

  it('AC3: a 404 from the tools route says the tool is unknown', async () => {
    server.reply({ status: 404, body: { error: 'Unknown tool' } })
    const r = await cli(['recall', 'x'])
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('Unknown tool: recall_memories')
  })

  it('AC3: another non-200 status says so, naming the base URL', async () => {
    server.reply({ status: 500, body: { error: 'Internal test failure' } })
    const r = await cli(['tell', 'x'])
    expect(r.code).toBe(1)
    expect(r.stderr).toContain(`Coriven at ${server.url} answered with status 500: Internal test failure`)
  })

  it('AC3: an unreachable server says so, naming the base URL', async () => {
    const url = await unreachableUrl()
    const r = await cli(['today'], { env: { ...env, CORIVEN_URL: url } })
    expect(r.code).toBe(1)
    expect(r.stdout).toBe('')
    expect(r.stderr).toContain(`Could not reach Coriven at ${url}`)
  })

  it('AC3: no token at all gives the token set hint and sends nothing', async () => {
    const { CORIVEN_TOKEN: _unused, ...noToken } = env
    const r = await cli(['today'], { env: noToken })
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('run `coriven token set`')
    expect(server.requests).toHaveLength(0)
  })

  it('AC3: an unknown command exits 1 without echoing what was typed', async () => {
    const r = await cli([TOKEN])
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('unknown command')
  })
})
