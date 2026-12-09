import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The tray on the local service (A-3b): what its files say, checked as text.

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (path) => readFileSync(root + path, 'utf8');

const DAILY = 'http://127.0.0.1:3202';
const DEV = 'http://127.0.0.1:3201';

function csp() {
  return JSON.parse(read('apps/tray/src-tauri/tauri.conf.json')).app.security.csp;
}

// The CSP as { directive: [sources] }.
function directives(policy) {
  const out = {};
  for (const part of policy.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/).filter(Boolean);
    if (name) out[name] = sources;
  }
  return out;
}

test('AC7: no supabase reference is left in the tray webview, its scripts, package.json or tauri.conf.json', () => {
  for (const path of [
    'apps/tray/dist/app.js',
    'apps/tray/dist/index.html',
    'apps/tray/dist/config.example.js',
    'apps/tray/scripts/bundle-deps.js',
    'apps/tray/package.json',
    'apps/tray/src-tauri/tauri.conf.json',
  ]) {
    assert.doesNotMatch(read(path), /supabase/i, path);
  }
});

test("AC8: the CSP names no host but 'self', 127.0.0.1:3202 and 127.0.0.1:3201", () => {
  const parsed = directives(csp());
  for (const [name, sources] of Object.entries(parsed)) {
    for (const source of sources) {
      const keyword = /^'[a-z-]+'$/.test(source) && !source.includes('.');
      assert.ok(keyword || source === DAILY || source === DEV, `${name} names ${source}`);
    }
  }
});

test("AC8: connect-src is exactly 'self' http://127.0.0.1:3202 http://127.0.0.1:3201", () => {
  assert.deepEqual(directives(csp())['connect-src'], ["'self'", DAILY, DEV]);
});

test('AC9: config.example.js sets apiBaseUrl to the daily instance', () => {
  const window = {};
  new Function('window', read('apps/tray/dist/config.example.js'))(window);
  assert.deepEqual(window.CORIVEN_CONFIG, { apiBaseUrl: DAILY });
});

test('AC9: app.js falls back to the daily instance when CORIVEN_CONFIG.apiBaseUrl is missing', () => {
  const app = read('apps/tray/dist/app.js');
  const fallback = app.match(/var DEFAULT_API_BASE_URL = '([^']+)';/);
  assert.ok(fallback, 'app.js declares DEFAULT_API_BASE_URL');
  assert.equal(fallback[1], DAILY);
  const resolver = app.match(/function apiBaseUrl\(\) \{[\s\S]*?\n\}/);
  assert.ok(resolver, 'app.js has apiBaseUrl()');
  const resolve = (window) =>
    new Function('window', `var DEFAULT_API_BASE_URL = '${DAILY}';\n${resolver[0]}\nreturn apiBaseUrl();`)(window);
  assert.equal(resolve({}), DAILY);
  assert.equal(resolve({ CORIVEN_CONFIG: {} }), DAILY);
  assert.equal(resolve({ CORIVEN_CONFIG: { apiBaseUrl: DEV } }), DEV);
});

test('AC10: poll.rs no longer runs the briefing, approvals or patterns polls, which stay declared', () => {
  assert.doesNotMatch(read('apps/tray/src-tauri/src/poll.rs'), /run_(briefing|approvals|patterns)_poll/);
  const lib = read('apps/tray/src-tauri/src/lib.rs');
  for (const name of ['briefing', 'approvals', 'patterns']) {
    assert.ok(existsSync(`${root}apps/tray/src-tauri/src/${name}.rs`), `${name}.rs exists`);
    assert.match(lib, new RegExp(`^pub mod ${name};$`, 'm'), `lib.rs declares pub mod ${name}`);
  }
});
