import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compile } from 'tailwindcss'
import { describe, expect, it } from 'vitest'

const APP = dirname(dirname(fileURLToPath(import.meta.url)))
const SRC = dirname(APP)
const THEME = join(APP, 'theme.css')
const CORIVEN = join(APP, 'design', 'coriven.css')

const theme = readFileSync(THEME, 'utf8')
const coriven = readFileSync(CORIVEN, 'utf8')

/** The declarations of `theme.css`'s `@theme inline { … }` block, as name → value. */
function themeInline(): Map<string, string> {
  const block = theme.match(/@theme\s+inline\s*\{([^}]*)\}/)?.[1]
  expect(block, 'theme.css has no @theme inline block').toBeDefined()
  const declarations = new Map<string, string>()
  for (const [, name, value] of block!.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(--[\w*-]+)\s*:\s*([^;]+);/g)) {
    declarations.set(name, value.trim())
  }
  return declarations
}

/** The custom properties declared in the first block whose selector is exactly `selector`. */
function definedIn(css: string, selector: RegExp): Set<string> {
  const block = css.match(new RegExp(`${selector.source}\\s*\\{([^}]*)\\}`))?.[1]
  expect(block, `no block for ${selector.source}`).toBeDefined()
  return new Set([...block!.matchAll(/(--[\w-]+)\s*:/g)].map(m => m[1]))
}

// The table in the issue's `## Reported`: each utility's theme variable and the role it reads.
const MAPPING: Record<string, string> = {
  '--color-surface': '--role-color-ground',
  '--color-panel': '--role-color-surface',
  '--color-surface-sunken': '--role-color-sunken',
  '--color-ink': '--role-color-ink',
  '--color-muted': '--role-color-ink-quiet',
  '--color-inverse': '--role-color-on-action',
  '--color-border': '--role-color-line',
  '--color-line-strong': '--role-color-line-strong',
  '--color-line-field': '--role-color-line-field',
  '--color-focus-ring': '--role-color-focus',
  '--color-accent': '--role-color-action',
  '--color-accent-text': '--role-color-on-action',
  '--radius-sm': '--role-radius-control',
  '--radius-md': '--role-radius-panel',
  '--font-sans': '--role-font-prose',
  '--font-voice': '--role-font-voice',
  '--font-mono': '--role-font-mono',
}

describe('theme.css reads the coriven design system', () => {
  it.each(['./design/coriven.css', './design/components.css', './design/fonts.css'])('AC2: imports %s', file => {
    expect(theme).toMatch(new RegExp(`@import\\s+["']${file.replace(/\./g, '\\.')}["']`))
  })

  it('AC2: every colour, radius and font utility in @theme inline is a var(--role-…)', () => {
    const declarations = [...themeInline()].filter(([name]) => /^--(color|radius|font)-/.test(name) && name !== '--color-*')
    expect(declarations.length).toBeGreaterThan(0)
    for (const [name, value] of declarations) expect(value, name).toMatch(/^var\(--role-[\w-]+\)$/)
  })

  it('AC2: maps each utility to its role as the issue says', () => {
    const declarations = themeInline()
    for (const [name, role] of Object.entries(MAPPING)) expect(declarations.get(name), name).toBe(`var(${role})`)
  })

  it('AC2: defines no --color-success, --color-warning or --color-danger', () => {
    expect(theme).not.toMatch(/--color-(success|warning|danger)\b/)
  })

  it('AC2: holds no :root of its own and no prefers-color-scheme block', () => {
    expect(theme).not.toMatch(/:root/)
    expect(theme).not.toMatch(/prefers-color-scheme/)
  })

  it('AC2: every role it reads is defined by coriven.css, in light and in dark', () => {
    const roles = [...theme.matchAll(/var\((--role-[\w-]+)\)/g)].map(m => m[1])
    expect(roles.length).toBeGreaterThan(0)
    const light = definedIn(coriven, /(?:^|\n):root/)
    const darkByOs = definedIn(coriven, /@media \(prefers-color-scheme: dark\)\s*\{\s*:root:not\(\[data-mode\]\)/)
    const darkByMode = definedIn(coriven, /:root\[data-mode="dark"\]/)
    for (const role of roles) {
      expect(light.has(role), `${role} in light`).toBe(true)
      expect(darkByOs.has(role), `${role} in dark (OS)`).toBe(true)
      expect(darkByMode.has(role), `${role} in dark (data-mode)`).toBe(true)
    }
  })
})

const STATE_UTILITY = /(?<![\w-])(?:[\w-]+:)*(?:bg|text|border|ring|outline|fill|stroke|from|via|to|divide|placeholder|accent|caret|decoration|shadow)(?:-[xytrbl])?-(?:success|warning|danger)(?![\w-])/

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(path)
    return /\.(tsx?|css)$/.test(entry.name) ? [path] : []
  })
}

describe('no state colour utilities', () => {
  it('AC4: no file under apps/local/src uses a success, warning or danger utility', () => {
    const files = sourceFiles(SRC)
    expect(files.length).toBeGreaterThan(0)
    const found = files.flatMap(f =>
      readFileSync(f, 'utf8')
        .split(/\r?\n/)
        .flatMap((line, i) => (STATE_UTILITY.test(line) ? [`${relative(SRC, f).split(sep).join('/')}:${i + 1}: ${line.trim()}`] : [])),
    )
    expect(found).toEqual([])
  })

  it('AC4: the pattern flags a state utility and passes a role utility', () => {
    expect(STATE_UTILITY.test('className="text-danger"')).toBe(true)
    expect(STATE_UTILITY.test('className="hover:bg-success/50"')).toBe(true)
    expect(STATE_UTILITY.test('className="border-l-warning"')).toBe(true)
    expect(STATE_UTILITY.test('className="text-muted bg-panel"')).toBe(false)
  })

  it('AC4: theme.css compiles no success, warning or danger utility', async () => {
    const require = createRequire(import.meta.url)
    const compiler = await compile(theme, {
      base: APP,
      loadStylesheet: async (id: string, base: string) => {
        const path = id === 'tailwindcss' ? require.resolve('tailwindcss/index.css') : join(base, id)
        return { path, base: dirname(path), content: readFileSync(path, 'utf8') }
      },
    })
    const css = compiler.build(['text-danger', 'bg-success', 'border-warning'])
    expect(css).not.toMatch(/\.(text-danger|bg-success|border-warning)\s*\{/)
  })
})
