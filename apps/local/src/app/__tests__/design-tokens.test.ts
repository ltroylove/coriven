import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { compile } from 'tailwindcss'
import { beforeAll, describe, expect, it } from 'vitest'

const APP = dirname(dirname(fileURLToPath(import.meta.url)))
const SRC = dirname(APP)
const LOCAL = dirname(SRC)
const ROOT = dirname(dirname(LOCAL))
const THEME = join(APP, 'theme.css')
// The delivered design system's build: it holds the system's primitives, so it is the one other
// file allowed raw colours. It is delivered from Studio and never edited here (PROVENANCE.json).
const DELIVERED_TOKENS = join(APP, 'design', 'coriven.css')

const PALETTE = [
  'slate', 'gray', 'zinc', 'neutral', 'stone', 'red', 'orange', 'amber', 'yellow', 'lime', 'green',
  'emerald', 'teal', 'cyan', 'sky', 'blue', 'indigo', 'violet', 'purple', 'fuchsia', 'pink', 'rose',
]
const PREFIXES = [
  'bg', 'text', 'border', 'ring', 'outline', 'fill', 'stroke', 'from', 'via', 'to', 'divide',
  'placeholder', 'accent', 'caret', 'decoration', 'shadow',
]

const RAW_COLOUR: { kind: string; pattern: RegExp }[] = [
  { kind: 'hex colour', pattern: /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/ },
  { kind: 'colour function', pattern: /\b(?:rgba?|hsla?|oklch)\(/i },
  {
    kind: 'palette utility',
    pattern: new RegExp(
      `(?<![\\w-])(?:[\\w-]+:)*(?:${PREFIXES.join('|')})(?:-[xytrbl])?-(?:(?:${PALETTE.join('|')})-\\d{2,3}|white|black)(?![\\w-])`,
    ),
  },
]

export interface RawColourHit {
  line: number
  kind: string
  text: string
}

/** Every line of `source` that holds a raw colour: a hex, a colour function or a Tailwind palette utility. */
export function findRawColours(source: string): RawColourHit[] {
  const hits: RawColourHit[] = []
  source.split(/\r?\n/).forEach((text, i) => {
    for (const { kind, pattern } of RAW_COLOUR) {
      if (pattern.test(text)) hits.push({ line: i + 1, kind, text: text.trim() })
    }
  })
  return hits
}

function styledFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return styledFiles(path)
    return /\.(tsx|css)$/.test(entry.name) ? [path] : []
  })
}

describe('the raw-colour guard', () => {
  it('AC1: finds no raw colour in apps/local/src outside src/app/theme.css and the delivered design/coriven.css', () => {
    const files = styledFiles(SRC).filter(f => f !== THEME && f !== DELIVERED_TOKENS)
    expect(files.length).toBeGreaterThan(0)
    const found = files.flatMap(f =>
      findRawColours(readFileSync(f, 'utf8')).map(h => `${relative(SRC, f).split(sep).join('/')}:${h.line} ${h.kind}: ${h.text}`),
    )
    expect(found).toEqual([])
  })

  it.each([
    'className="bg-gray-800"',
    'className="text-emerald-500"',
    'className="border-white"',
    "style={{ color: '#1a2b3c' }}",
    'color: rgb(0 0 0)',
    'className="hover:bg-slate-50/50"',
    'background: hsl(0 0% 0%)',
  ])('AC2: flags %s', fixture => {
    expect(findRawColours(fixture)).not.toEqual([])
  })

  it('AC2: does not flag role utilities', () => {
    expect(findRawColours('className="bg-surface text-muted border-border bg-accent"')).toEqual([])
    expect(findRawColours('className="text-text bg-surface-raised ring-focus-ring text-accent-text"')).toEqual([])
  })
})

describe('theme.css', () => {
  let theme = ''
  beforeAll(() => {
    theme = readFileSync(THEME, 'utf8')
  })

  it('AC3: compiles with Tailwind v4 into role utilities that read the role variables', async () => {
    const require = createRequire(import.meta.url)
    const compiler = await compile(theme, {
      base: APP,
      loadStylesheet: async (id: string, base: string) => {
        const path = id === 'tailwindcss' ? require.resolve('tailwindcss/index.css') : join(base, id)
        return { path, base: dirname(path), content: readFileSync(path, 'utf8') }
      },
    })
    const css = compiler.build(['bg-surface', 'text-muted', 'border-border', 'bg-accent'])
    const rule = (selector: string) => {
      const match = css.match(new RegExp(`\\.${selector}\\s*\\{([^}]*)\\}`))
      expect(match, `no rule for .${selector}`).not.toBeNull()
      return match![1]
    }
    expect(rule('bg-surface')).toMatch(/var\(--surface\)/)
    expect(rule('text-muted')).toMatch(/var\(--text-muted\)/)
    expect(rule('border-border')).toMatch(/var\(--border\)/)
    expect(rule('bg-accent')).toMatch(/var\(--accent\)/)
  })

  const COLOURS = [
    '--surface', '--surface-raised', '--surface-sunken', '--text', '--text-muted', '--text-inverse',
    '--border', '--focus-ring', '--accent', '--accent-text', '--success', '--warning', '--danger',
  ]
  const SHAPE = ['--radius-sm', '--radius-md', '--font-sans', '--font-mono']

  /** The declarations of the first `:root { … }` block in `css`. */
  const rootBlock = (css: string) => css.match(/:root\s*\{([^}]*)\}/)?.[1] ?? ''
  const defines = (block: string, token: string) => new RegExp(`(^|[\\s;])${token}\\s*:`).test(block)

  it('AC4: defines every token in the light-mode :root', () => {
    const light = rootBlock(theme.replace(/@media[^{]*\{[\s\S]*?\}\s*\}/g, ''))
    for (const token of [...COLOURS, ...SHAPE]) expect(defines(light, token), token).toBe(true)
  })

  it('AC4: redefines every colour token under prefers-color-scheme: dark', () => {
    const dark = theme.match(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{([\s\S]*?\})\s*\}/)?.[1]
    expect(dark).toBeDefined()
    const block = rootBlock(dark!)
    for (const token of COLOURS) expect(defines(block, token), token).toBe(true)
  })
})

describe('the layout and the page', () => {
  it('AC5: layout.tsx imports ./theme.css and puts role utilities on <body>', () => {
    const layout = readFileSync(join(APP, 'layout.tsx'), 'utf8')
    expect(layout).toMatch(/import\s+['"]\.\/theme\.css['"]/)
    const body = layout.match(/<body\s+className="([^"]*)"/)?.[1]?.split(/\s+/) ?? []
    expect(body).toEqual(expect.arrayContaining(['bg-surface', 'text-text']))
  })

  it('AC5: page.tsx uses text-muted', () => {
    const page = readFileSync(join(APP, 'page.tsx'), 'utf8')
    expect(page).toMatch(/className="[^"]*\btext-muted\b[^"]*"/)
  })
})

describe('the build setup', () => {
  it('AC6: postcss.config.mjs loads @tailwindcss/postcss', async () => {
    const { default: config } = await import(pathToFileURL(join(LOCAL, 'postcss.config.mjs')).href)
    expect(config.plugins).toContain('@tailwindcss/postcss')
  })

  it('AC7: apps/local pins tailwindcss and @tailwindcss/postcss to the root oxide pin', () => {
    const local = JSON.parse(readFileSync(join(LOCAL, 'package.json'), 'utf8'))
    const root = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
    const pin: string = root.optionalDependencies['@tailwindcss/oxide-linux-x64-gnu']
    expect(pin).toMatch(/^4\.3\.\d+$/)
    expect(local.devDependencies.tailwindcss).toBe(`^${pin}`)
    expect(local.devDependencies['@tailwindcss/postcss']).toBe(`^${pin}`)
  })
})
