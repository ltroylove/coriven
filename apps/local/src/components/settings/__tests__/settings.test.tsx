// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IN_MEMORY, withServerDbEnv } from '../../../server/__tests__/db-env'
import { withConfigFileEnv } from '../../../server/__tests__/config-env'
import { findRawColours } from '../../../app/__tests__/design-tokens.test'

vi.mock('next/navigation', () => ({ usePathname: () => '/settings' }))
// The same functions across `withServerDbEnv`'s module resets.
const revalidatePath = vi.hoisted(() => vi.fn())
vi.mock('next/cache', () => ({ revalidatePath }))
// The action call's request headers: the page's own `Origin` unless a test says otherwise.
const request = vi.hoisted(() => ({ origin: null as string | null }))
vi.mock('next/headers', () => ({ headers: async () => new Headers(request.origin === null ? {} : { origin: request.origin }) }))

withServerDbEnv(() => IN_MEMORY)
const config = withConfigFileEnv('coriven-settings-')

// Made-up keys: never real ones.
const ANTHROPIC = 'sk-test-abcdef1234'
const GEMINI = 'gemini-made-up-key-wxyz'
const NOTICE = 'Chat and memory need your AI keys — add them in Settings'
const PORT = '3200'

let savedPort: string | undefined
beforeEach(() => {
  savedPort = process.env.PORT
  process.env.PORT = PORT
  request.origin = `http://127.0.0.1:${PORT}`
  revalidatePath.mockClear()
})
afterEach(() => {
  cleanup()
  if (savedPort === undefined) delete process.env.PORT
  else process.env.PORT = savedPort
})

async function renderSettings() {
  const { default: SettingsPage } = await import('../../../app/settings/page')
  return render(await SettingsPage())
}

/** The `field` form for one key, by its label. */
function field(container: HTMLElement, label: string): HTMLElement {
  const form = within(container).getByRole('form', { name: label })
  expect(form.classList.contains('field')).toBe(true)
  return form
}

/** The line saying the file's Anthropic key is not used. */
const UNUSED = /Anthropic key in config\.json is not used/

describe('the settings page', () => {
  it('issue 117 AC7: renders one key form, labelled "Gemini API key", and names neither "Anthropic API key" nor ANTHROPIC_API_KEY', async () => {
    config.write({})
    const { container } = await renderSettings()
    const forms = container.querySelectorAll('form')
    expect(forms).toHaveLength(1)
    expect(forms[0].getAttribute('aria-label')).toBe('Gemini API key')
    expect(container.textContent).not.toContain('Anthropic API key')
    expect(container.textContent).not.toContain('ANTHROPIC_API_KEY')
    expect(container.textContent).toContain('GEMINI_API_KEY')
  })

  it('issue 117 AC8: with anthropic_api_key sk-test-abcdef1234 in the file, a line says it is not used, and the HTML holds neither abcdef nor 1234', async () => {
    config.write({ anthropic_api_key: ANTHROPIC, token: 'made-up-token' })
    const { container } = await renderSettings()
    expect(container.textContent).toMatch(UNUSED)
    expect(container.innerHTML).not.toContain('abcdef')
    expect(container.innerHTML).not.toContain('1234')
    expect(container.innerHTML).not.toContain('made-up-token')
  })

  it('issue 117 AC8: with no anthropic_api_key in the file, the not-used line is absent', async () => {
    config.write({ gemini_api_key: GEMINI })
    const { container } = await renderSettings()
    expect(container.textContent).not.toMatch(UNUSED)
  })

  it('a set key shows state--done "Set" with its last four, a missing one state--due "Needs a key"; the config path is named', async () => {
    config.write({})
    const missing = field((await renderSettings()).container, 'Gemini API key')
    expect(missing.querySelector('.state.state--due')?.textContent).toBe('Needs a key')
    expect(missing.querySelector('.state--done')).toBeNull()
    cleanup()

    config.write({ gemini_api_key: GEMINI })
    const { container } = await renderSettings()
    const gemini = field(container, 'Gemini API key')
    expect(gemini.querySelector('.state.state--done')?.textContent).toBe('Set')
    expect(gemini.querySelector('.state--due')).toBeNull()
    expect(container.innerHTML).toContain('wxyz')
    expect(container.innerHTML).not.toContain('made-up-key')
    expect(container.textContent).toContain(config.file())
  })

  it('a key from its environment variable is shown as set, and the field says the variable is in force', async () => {
    config.write({})
    process.env.GEMINI_API_KEY = GEMINI
    const { container } = await renderSettings()
    const gemini = field(container, 'Gemini API key')
    expect(gemini.querySelector('.state.state--done')?.textContent).toBe('Set')
    expect(gemini.querySelector('.field__value')?.textContent).toContain('wxyz')
    expect(gemini.textContent).toContain('GEMINI_API_KEY is set')
    expect(container.innerHTML).not.toContain('made-up-key')
  })

  it('a pagehead, the key field with field__value holding the last four when set, and one button--primary', async () => {
    config.write({ gemini_api_key: GEMINI })
    const { container } = await renderSettings()

    expect(container.querySelectorAll('header.pagehead')).toHaveLength(1)
    expect(container.querySelector('.pagehead__title')?.textContent).toBe('Settings')

    const forms = Array.from(container.querySelectorAll('form'))
    expect(forms).toHaveLength(1)
    for (const form of forms) {
      expect(form.classList.contains('field')).toBe(true)
      expect(form.querySelector('.field__label')).not.toBeNull()
      expect(form.querySelector('input.field__input')?.getAttribute('type')).toBe('password')
      const primaries = form.querySelectorAll('.button.button--primary')
      expect(primaries).toHaveLength(1)
      expect(primaries[0].textContent).toBe('Save')
    }
    expect(field(container, 'Gemini API key').querySelector('.field__value')?.textContent).toContain('wxyz')
  })

  it('with the input empty, Save is disabled and says why beside it (rule 13); a missing key has no field__value', async () => {
    const { container } = await renderSettings()
    const gemini = field(container, 'Gemini API key')
    const save = within(gemini).getByRole('button', { name: 'Save' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    expect(gemini.textContent).toContain('Enter a key first')
    expect(gemini.querySelector('.field__value')).toBeNull()
  })

  it.each([
    ['is not valid JSON', '{ not json', 'is not valid JSON'],
    ['does not hold a JSON object', '[1, 2]', 'does not hold a JSON object'],
  ])('a config file that %s: the page still renders its pagehead, the error in state--failed, and the key as not set', async (_label, content, words) => {
    config.write(content)
    const { container } = await renderSettings()
    expect(container.querySelectorAll('header.pagehead')).toHaveLength(1)
    const alert = container.querySelector('main > [role="alert"]')
    expect(alert?.querySelector('.state.state--failed')).not.toBeNull()
    expect(alert?.textContent).toContain(config.file())
    expect(alert?.textContent).toContain(words)
    expect(field(container, 'Gemini API key').querySelector('.state.state--due')?.textContent).toBe('Needs a key')
    expect(container.textContent).not.toMatch(UNUSED)
  })

  it('a config file that cannot be read leaves a key from its environment variable shown as set', async () => {
    config.write('{ not json')
    process.env.GEMINI_API_KEY = GEMINI
    const { container } = await renderSettings()
    expect(container.querySelector('main > [role="alert"] .state--failed')).not.toBeNull()
    expect(field(container, 'Gemini API key').querySelector('.state.state--done')?.textContent).toBe('Set')
  })

  it('with no config path to be found (APPDATA or HOME unset), the page still renders and says why', async () => {
    const saved = { CORIVEN_CONFIG_PATH: process.env.CORIVEN_CONFIG_PATH, APPDATA: process.env.APPDATA, HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME }
    for (const k of Object.keys(saved)) delete process.env[k]
    try {
      const { container } = await renderSettings()
      expect(container.querySelectorAll('header.pagehead')).toHaveLength(1)
      const alert = container.querySelector('main > [role="alert"]')
      expect(alert?.querySelector('.state.state--failed')).not.toBeNull()
      expect(alert?.textContent).toMatch(/(APPDATA|HOME) is not set/)
      expect(container.querySelectorAll('form')).toHaveLength(1)
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  })
})

describe('the settings action', () => {
  const form = (key: string) => {
    const data = new FormData()
    data.set('key', key)
    return data
  }

  it('saves the submitted key through setKeys, keeps the rest of the file, and re-renders /settings and /', async () => {
    config.write({ token: 'made-up-token' })
    const { saveKey } = await import('../../../app/settings/actions')
    expect(await saveKey('gemini_api_key', null, form(`  ${GEMINI}  `))).toEqual({ ok: true })
    expect(JSON.parse(readFileSync(config.file(), 'utf8'))).toEqual({ token: 'made-up-token', gemini_api_key: GEMINI })
    expect(revalidatePath).toHaveBeenCalledWith('/settings')
    expect(revalidatePath).toHaveBeenCalledWith('/')
  })

  it("issue 117 AC9: saveKey('anthropic_api_key', …) from the page's own Origin returns 'Unknown key.' and writes nothing", async () => {
    const { saveKey } = await import('../../../app/settings/actions')
    type Name = Parameters<typeof saveKey>[0]
    const refused = { ok: false, message: 'Unknown key.' }

    expect(await saveKey('anthropic_api_key' as Name, null, form(ANTHROPIC))).toEqual(refused)
    expect(() => readFileSync(config.file())).toThrow()

    config.write({ token: 'made-up-token' })
    const before = readFileSync(config.file())
    expect(await saveKey('anthropic_api_key' as Name, null, form(ANTHROPIC))).toEqual(refused)
    expect(readFileSync(config.file()).equals(before)).toBe(true)
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('an empty value returns a refusal message and the file is unchanged', async () => {
    config.write({ token: 'made-up-token', gemini_api_key: GEMINI })
    const before = readFileSync(config.file())
    const { saveKey } = await import('../../../app/settings/actions')
    for (const value of ['', '   ']) {
      const result = await saveKey('gemini_api_key', null, form(value))
      expect(result.ok).toBe(false)
      expect(result.ok === false && result.message).toBeTruthy()
    }
    expect(readFileSync(config.file()).equals(before)).toBe(true)
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it("a call without the page's own Origin is refused and writes nothing", async () => {
    request.origin = null
    const { saveKey } = await import('../../../app/settings/actions')
    expect(await saveKey('gemini_api_key', null, form(GEMINI))).toEqual({ ok: false, message: 'Only the page can do this.' })
    request.origin = 'http://made-up.example'
    expect((await saveKey('gemini_api_key', null, form(GEMINI))).ok).toBe(false)
    expect(() => readFileSync(config.file())).toThrow()
  })
})

describe('the first-run notice on the home page', () => {
  async function renderHome() {
    const { default: Page } = await import('../../../app/page')
    return render(await Page())
  }

  it.each([
    ['no keys', {}],
    ['only anthropic_api_key in the file', { anthropic_api_key: ANTHROPIC }],
    ['a config file that cannot be read', '{ not json'],
  ])('issue 117 AC10: with %s, the home page shows the notice linking to /settings', async (_label, file) => {
    config.write(file)
    const { container } = await renderHome()
    const notices = container.querySelectorAll('.notice')
    expect(notices).toHaveLength(1)
    expect(notices[0].textContent).toBe(NOTICE)
    const link = notices[0].querySelector('a.notice__link')
    expect(link?.getAttribute('href')).toBe('/settings')
  })

  it('issue 117 AC10: with only gemini_api_key set, the home page shows no notice', async () => {
    config.write({ gemini_api_key: GEMINI })
    const { container } = await renderHome()
    expect(container.querySelector('.notice')).toBeNull()
    expect(screen.queryByText(/need your AI keys/)).toBeNull()
  })

  it('with the notice shown, the home page still opens with its one pagehead', async () => {
    const { container } = await renderHome()
    expect(container.querySelector('.notice')).not.toBeNull()
    expect(container.querySelectorAll('header.pagehead')).toHaveLength(1)
  })
})

describe('no raw colour', () => {
  const SRC = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))))
  const files = [
    'app/settings/page.tsx',
    'components/settings/KeyForm.tsx',
    'components/FirstRunNotice.tsx',
    'app/page.tsx',
  ].map(name => ({ name, file: join(SRC, name) }))

  it.each(files)('AC10: findRawColours finds no raw colour in $name', ({ file }) => {
    expect(findRawColours(readFileSync(file, 'utf8'))).toEqual([])
  })
})

describe('Nav', () => {
  it('AC9: NAV_LINKS has "Settings" linking to /settings, right after "Activity"', async () => {
    const { NAV_LINKS, Nav } = await import('../../nav')
    const labels = NAV_LINKS.map(l => l.label)
    expect(labels.indexOf('Settings')).toBe(labels.indexOf('Activity') + 1)
    render(<Nav />)
    const link = screen.getByRole('link', { name: 'Settings' })
    expect(link.getAttribute('href')).toBe('/settings')
    expect(link.getAttribute('aria-current')).toBe('page')
  })
})
