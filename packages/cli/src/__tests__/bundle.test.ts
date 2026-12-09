import { execFileSync, execSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

describe('AC7: the bundled bin runs with plain node outside the repository', () => {
  it(
    'AC7: after a build, node coriven.js --help in a folder under os.tmpdir() exits 0 and lists the subcommands',
    () => {
      execSync('npm run build', { cwd: packageDir, stdio: 'pipe' })
      const dir = mkdtempSync(path.join(tmpdir(), 'coriven-bundle-'))
      try {
        const bin = path.join(dir, 'coriven.js')
        copyFileSync(path.join(packageDir, 'dist', 'coriven.js'), bin)
        // execFileSync throws on a non-zero exit, so returning means exit 0.
        const out = execFileSync(process.execPath, [bin, '--help'], {
          cwd: dir,
          // No token, no URL, and a config folder that is the temp folder: nothing real is read.
          env: { PATH: process.env.PATH ?? '', APPDATA: dir, XDG_CONFIG_HOME: dir, HOME: dir },
          encoding: 'utf8',
        })
        for (const name of ['context', 'today', 'task add', 'remind', 'tell', 'recall', 'token set', 'mcp']) {
          expect(out).toContain(name)
        }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
    60_000,
  )
})
