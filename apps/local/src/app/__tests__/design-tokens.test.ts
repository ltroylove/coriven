import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { compileTheme } from './compile-theme'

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

// theme.css's imports, its @theme inline mapping and the absence of its own :root and dark block
// are checked in theme.test.ts.
describe('theme.css', () => {
  let theme = ''
  beforeAll(() => {
    theme = readFileSync(THEME, 'utf8')
  })

  it('AC1: compiles with Tailwind v4 into role utilities that read the design system roles', async () => {
    const css = await compileTheme(theme, APP, ['bg-surface', 'text-muted', 'border-border', 'bg-accent'])
    const rule = (selector: string) => {
      const match = css.match(new RegExp(`\\.${selector}\\s*\\{([^}]*)\\}`))
      expect(match, `no rule for .${selector}`).not.toBeNull()
      return match![1]
    }
    expect(rule('bg-surface')).toMatch(/var\(--role-color-ground\)/)
    expect(rule('text-muted')).toMatch(/var\(--role-color-ink-quiet\)/)
    expect(rule('border-border')).toMatch(/var\(--role-color-line\)/)
    expect(rule('bg-accent')).toMatch(/var\(--role-color-action\)/)
  })
})

describe('the layout and the page', () => {
  it('AC1: layout.tsx imports ./theme.css and puts the shell component on <body>', () => {
    const layout = readFileSync(join(APP, 'layout.tsx'), 'utf8')
    expect(layout).toMatch(/import\s+['"]\.\/theme\.css['"]/)
    const body = layout.match(/<body\s+className="([^"]*)"/)?.[1]?.split(/\s+/) ?? []
    expect(body).toContain('shell')
  })

  it('AC1: the shell component paints <body> with the ground and ink roles', () => {
    const components = readFileSync(join(APP, 'design', 'components.css'), 'utf8')
    const shell = components.match(/(?:^|\n)\.shell\s*\{([^}]*)\}/)?.[1]
    expect(shell, 'components.css has no .shell rule').toBeDefined()
    expect(shell).toMatch(/(?:^|[\s;])background\s*:\s*var\(--role-color-ground\)/)
    expect(shell).toMatch(/(?:^|[\s;])color\s*:\s*var\(--role-color-ink\)/)
  })

  // U-2 AC5: the board is built from the design system's components, so the page head is the
  // system's `pagehead`, not a role utility on a plain heading.
  it("AC5, U-2 AC5: page.tsx uses the design system's pagehead", () => {
    const page = readFileSync(join(APP, 'page.tsx'), 'utf8')
    expect(page).toMatch(/className="pagehead"/)
    expect(page).toMatch(/className="pagehead__title"/)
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
