import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (path) => readFileSync(root + path, 'utf8');
const readJson = (path) => JSON.parse(read(path));

// The value of `key` inside `[section]` of a TOML file, as its raw text.
function tomlValue(text, section, key) {
  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const header = line.match(/^\[([^\]]+)\]$/);
    if (header) {
      current = header[1];
      continue;
    }
    if (current !== section) continue;
    const entry = line.match(/^([A-Za-z0-9_]+)\s*=\s*(.+)$/);
    if (entry && entry[1] === key) return entry[2].trim();
  }
  return undefined;
}

test('AC7: apps/web dev serves on 3201 and start on 3202', () => {
  const { scripts } = readJson('apps/web/package.json');
  assert.match(scripts.dev, /-p 3201\b/);
  assert.match(scripts.start, /-p 3202\b/);
});

test('AC7: the root package.json has dev:local, db:local:users, and node --test in test', () => {
  const { scripts } = readJson('package.json');
  assert.equal(scripts['dev:local'], 'node scripts/local/dev-local.mjs');
  assert.equal(scripts['db:local:users'], 'node scripts/local/seed-test-users.mjs');
  assert.match(scripts.test, /node --test/);
});

test('AC8: supabase/config.toml names 3200 for auth and 54428 for the inspector', () => {
  const toml = read('supabase/config.toml');
  assert.equal(tomlValue(toml, 'auth', 'site_url'), '"http://127.0.0.1:3200"');
  assert.equal(tomlValue(toml, 'auth', 'additional_redirect_urls'), '["http://127.0.0.1:3200"]');
  assert.equal(tomlValue(toml, 'edge_runtime', 'inspector_port'), '54428');
});

test('AC9: .doctrine/manifest.json starts the app with npm run dev:local', () => {
  assert.equal(readJson('.doctrine/manifest.json').commands.start, 'npm run dev:local');
});
