// @vitest-environment node
/**
 * The agent_tokens migration (S-3, issue #35): the table, its one select policy, and grants that
 * keep token_hash unreadable by `authenticated`. And the generated types that carry the row.
 */
import { describe, it, expect, expectTypeOf } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Database } from '@/types/supabase'

const REPO_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', '..', '..', '..')
const MIGRATION = join(REPO_ROOT, 'supabase', 'migrations', '20261202200000_add_agent_tokens.sql')

/** The SQL with `--` comments removed, so a comment can never satisfy or break a match. */
function sql(): string {
  return readFileSync(MIGRATION, 'utf8').replace(/--[^\n]*/g, '')
}

/** The body of `CREATE TABLE public.agent_tokens ( … );`, one column definition per entry. */
function columns(source: string): string[] {
  const m = /CREATE TABLE\s+(?:public\.)?agent_tokens\s*\(([\s\S]*?)\);/i.exec(source)
  if (!m) throw new Error('no CREATE TABLE agent_tokens')
  return m[1].split(',').map(c => c.trim().replace(/\s+/g, ' ')).filter(Boolean)
}

function column(source: string, name: string): string {
  const def = columns(source).find(c => c.split(' ')[0] === name)
  if (!def) throw new Error(`no column ${name}`)
  return def
}

/** Each statement that mentions agent_tokens, whitespace collapsed. */
function statements(source: string): string[] {
  return source.split(';').map(s => s.trim().replace(/\s+/g, ' ')).filter(s => /agent_tokens/i.test(s))
}

describe('the agent_tokens migration', () => {
  it('AC1: creates agent_tokens with its columns, user_id cascading from auth.users and token_hash unique', () => {
    const s = sql()
    expect(columns(s).map(c => c.split(' ')[0]).sort()).toEqual(
      ['created_at', 'id', 'last_used_at', 'name', 'prefix', 'revoked_at', 'token_hash', 'user_id'],
    )
    expect(column(s, 'id')).toMatch(/^id uuid PRIMARY KEY/i)
    expect(column(s, 'user_id')).toMatch(/NOT NULL REFERENCES auth\.users ?\(id\) ON DELETE CASCADE/i)
    expect(column(s, 'name')).toMatch(/^name text NOT NULL/i)
    expect(column(s, 'token_hash')).toMatch(/^token_hash text NOT NULL UNIQUE/i)
    expect(column(s, 'prefix')).toMatch(/^prefix text NOT NULL/i)
    expect(column(s, 'created_at')).toMatch(/^created_at timestamptz NOT NULL DEFAULT now\(\)/i)
    expect(column(s, 'last_used_at')).toMatch(/^last_used_at timestamptz$/i)
    expect(column(s, 'revoked_at')).toMatch(/^revoked_at timestamptz$/i)
  })

  it('AC1: enables row-level security with exactly one policy, a SELECT on auth.uid() = user_id', () => {
    const s = sql()
    expect(s).toMatch(/ALTER TABLE\s+(?:public\.)?agent_tokens\s+ENABLE ROW LEVEL SECURITY/i)

    const policies = statements(s).filter(st => /^CREATE POLICY/i.test(st))
    expect(policies).toHaveLength(1)
    expect(policies[0]).toMatch(/ON (?:public\.)?agent_tokens FOR SELECT/i)
    expect(policies[0]).toMatch(/USING \( ?\(?auth\.uid\(\)\)? = user_id ?\)/i)
    expect(policies[0]).not.toMatch(/FOR (INSERT|UPDATE|DELETE|ALL)/i)
  })

  it('AC2: revokes all from anon and authenticated, grants authenticated only the safe columns and service_role all', () => {
    const grants = statements(sql()).filter(st => /^(GRANT|REVOKE)/i.test(st))

    expect(grants).toContainEqual(expect.stringMatching(
      /^REVOKE ALL ON (?:TABLE )?(?:public\.)?agent_tokens FROM anon, authenticated$/i,
    ))
    expect(grants).toContainEqual(expect.stringMatching(
      /^GRANT ALL ON (?:TABLE )?(?:public\.)?agent_tokens TO service_role$/i,
    ))

    const columnGrants = grants.filter(g => /^GRANT SELECT ?\(/i.test(g))
    expect(columnGrants).toHaveLength(1)
    const cols = /\(([^)]*)\)/.exec(columnGrants[0])![1].split(',').map(c => c.trim()).sort()
    expect(cols).toEqual(['created_at', 'id', 'last_used_at', 'name', 'prefix', 'revoked_at', 'user_id'])
    expect(cols).not.toContain('token_hash')
    expect(columnGrants[0]).toMatch(/ON (?:TABLE )?(?:public\.)?agent_tokens TO authenticated$/i)

    // No table-level grant to anon or authenticated: only the column grant above names them.
    const tableGrantsToClients = grants.filter(g =>
      /^GRANT/i.test(g) && !/^GRANT SELECT ?\(/i.test(g) && /\b(anon|authenticated)\b/i.test(g),
    )
    expect(tableGrantsToClients).toEqual([])
  })

  it('AC3: the generated types carry the agent_tokens row', () => {
    type Row = Database['public']['Tables']['agent_tokens']['Row']
    expectTypeOf<Row['id']>().toEqualTypeOf<string>()
    expectTypeOf<Row['user_id']>().toEqualTypeOf<string>()
    expectTypeOf<Row['name']>().toEqualTypeOf<string>()
    expectTypeOf<Row['token_hash']>().toEqualTypeOf<string>()
    expectTypeOf<Row['prefix']>().toEqualTypeOf<string>()
    expectTypeOf<Row['created_at']>().toEqualTypeOf<string>()
    expectTypeOf<Row['last_used_at']>().toEqualTypeOf<string | null>()
    expectTypeOf<Row['revoked_at']>().toEqualTypeOf<string | null>()
  })
})
