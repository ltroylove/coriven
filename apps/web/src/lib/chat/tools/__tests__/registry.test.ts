import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve, relative } from 'node:path'
import * as pkg from '@personal-assistant/types'
import { ALL_TOOL_NAMES, TOOL_REGISTRY } from '../registry'
import fixture from './registry.fixture.json'

// registry.fixture.json holds ALL_TOOL_NAMES and TOOL_REGISTRY exactly as they were
// in apps/web before the tool definitions moved into @personal-assistant/types.

const WEB_SRC = resolve(__dirname, '../../../..')

function nonTestSourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      return entry === '__tests__' ? [] : nonTestSourceFiles(full)
    }
    if (!/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry)) return []
    if (/\.(test|spec)\.[jt]sx?$/.test(entry)) return []
    return [full]
  })
}

describe('tool registry adapter', () => {
  it('AC4: TOOL_REGISTRY deep-equals the pre-move registry in the fixture', () => {
    expect(TOOL_REGISTRY).toEqual(fixture.TOOL_REGISTRY)
  })

  it('AC5: ALL_TOOL_NAMES is the package array itself and equals the fixture list', () => {
    expect(ALL_TOOL_NAMES).toBe((pkg as Record<string, unknown>).ALL_TOOL_NAMES)
    expect(ALL_TOOL_NAMES).toEqual(fixture.ALL_TOOL_NAMES)
  })

  it('AC6: no non-test source file under apps/web/src defines an input_schema object literal', () => {
    const offenders = nonTestSourceFiles(WEB_SRC)
      .filter((file) => /\binput_schema\s*:\s*\{/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(WEB_SRC, file))
    expect(offenders).toEqual([])
  })
})
