import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { compile } from 'tailwindcss'

/**
 * Compiles `theme` (theme.css's source) with Tailwind v4, resolving its imports from `base`, and
 * returns the CSS Tailwind builds for `candidates`.
 */
export async function compileTheme(theme: string, base: string, candidates: string[]): Promise<string> {
  const require = createRequire(import.meta.url)
  const compiler = await compile(theme, {
    base,
    loadStylesheet: async (id: string, from: string) => {
      const path = id === 'tailwindcss' ? require.resolve('tailwindcss/index.css') : join(from, id)
      return { path, base: dirname(path), content: readFileSync(path, 'utf8') }
    },
  })
  return compiler.build(candidates)
}
