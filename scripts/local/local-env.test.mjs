import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseStatusEnv,
  assertLocalUrl,
  BLANKED_VARS,
  LOCAL_PORT,
  buildLocalEnv,
} from './local-env.mjs';

const STATUS_TEXT = [
  'ANON_KEY="local-anon-key"',
  'API_URL="http://127.0.0.1:54421"',
  'DB_URL="postgresql://postgres:postgres@127.0.0.1:54422/postgres"',
  'SERVICE_ROLE_KEY=local-service-role-key',
  'STUDIO_URL="http://127.0.0.1:54423"',
  '',
  'Stopped services: [supabase_imgproxy_coriven]',
].join('\n');

const LOCAL_STATUS = {
  url: 'http://127.0.0.1:54421',
  anonKey: 'local-anon-key',
  serviceRoleKey: 'local-service-role-key',
};

test('AC1: parseStatusEnv reads quoted and unquoted values and ignores other lines', () => {
  assert.deepEqual(parseStatusEnv(STATUS_TEXT), LOCAL_STATUS);
});

test('AC1: parseStatusEnv handles CRLF line endings', () => {
  assert.deepEqual(parseStatusEnv(STATUS_TEXT.replace(/\n/g, '\r\n')), LOCAL_STATUS);
});

test('AC1: parseStatusEnv leaves a missing value undefined', () => {
  assert.deepEqual(parseStatusEnv('STUDIO_URL="x"\n'), {
    url: undefined,
    anonKey: undefined,
    serviceRoleKey: undefined,
  });
});

test('AC2: assertLocalUrl accepts 127.0.0.1 and localhost', () => {
  assert.doesNotThrow(() => assertLocalUrl('http://127.0.0.1:54421'));
  assert.doesNotThrow(() => assertLocalUrl('http://localhost:54421'));
});

test('AC2: assertLocalUrl refuses a hosted Supabase URL', () => {
  assert.throws(() => assertLocalUrl('https://abcdefghijklmnop.supabase.co'));
});

test('AC2: assertLocalUrl refuses any other host, including look-alikes', () => {
  for (const url of [
    'http://example.com:54421',
    'http://10.0.0.5:54421',
    'http://127.0.0.1.example.com:54421',
    'http://localhost.example.com:54421',
    'http://127.0.0.10:54421',
    'http://localhostx:54421',
  ]) {
    assert.throws(() => assertLocalUrl(url), undefined, url);
  }
});

test('AC2: assertLocalUrl refuses a missing, empty or unparseable URL', () => {
  assert.throws(() => assertLocalUrl(undefined));
  assert.throws(() => assertLocalUrl(null));
  assert.throws(() => assertLocalUrl(''));
  assert.throws(() => assertLocalUrl('not a url'));
});

test('AC2: buildLocalEnv throws when the status URL is not local', () => {
  assert.throws(() =>
    buildLocalEnv({}, { ...LOCAL_STATUS, url: 'https://abcdefghijklmnop.supabase.co' }),
  );
  assert.throws(() => buildLocalEnv({}, { ...LOCAL_STATUS, url: undefined }));
});

test('AC3: BLANKED_VARS holds every live or paid credential named for E-4', () => {
  for (const name of [
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'GEMINI_API_KEY',
    'NANGO_SECRET_KEY',
    'NANGO_HOST',
    'NEXT_PUBLIC_NANGO_HOST',
    'VAPID_PRIVATE_KEY',
    'CRON_SECRET',
    'DATABASE_URL',
    'SUPABASE_DB_PASSWORD',
    'PGPASSWORD',
  ]) {
    assert.ok(BLANKED_VARS.includes(name), name);
  }
});

test('AC3: buildLocalEnv sets every blanked name to the empty string, even when the base env has it', () => {
  const base = Object.fromEntries(BLANKED_VARS.map((name) => [name, `live-${name}`]));
  const env = buildLocalEnv(base, LOCAL_STATUS);
  for (const name of BLANKED_VARS) {
    assert.ok(Object.hasOwn(env, name), name);
    assert.equal(env[name], '', name);
  }
});

test('AC3: buildLocalEnv sets blanked names to "" when the base env lacks them', () => {
  const env = buildLocalEnv({}, LOCAL_STATUS);
  for (const name of BLANKED_VARS) {
    assert.equal(env[name], '', name);
  }
});

test('AC4: buildLocalEnv sets PORT to 3200 and NEXT_PUBLIC_APP_URL to match', () => {
  assert.equal(LOCAL_PORT, 3200);
  const env = buildLocalEnv({ PORT: '3000', NEXT_PUBLIC_APP_URL: 'https://coriven.app' }, LOCAL_STATUS);
  assert.equal(env.PORT, '3200');
  assert.equal(env.NEXT_PUBLIC_APP_URL, 'http://127.0.0.1:3200');
});

test('AC4: buildLocalEnv sets the Supabase variables from the status, over the base env', () => {
  const env = buildLocalEnv(
    {
      NEXT_PUBLIC_SUPABASE_URL: 'https://live.supabase.co',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'live-anon',
      SUPABASE_SERVICE_ROLE_KEY: 'live-service',
      PATH: '/usr/bin',
    },
    LOCAL_STATUS,
  );
  assert.equal(env.NEXT_PUBLIC_SUPABASE_URL, LOCAL_STATUS.url);
  assert.equal(env.NEXT_PUBLIC_SUPABASE_ANON_KEY, LOCAL_STATUS.anonKey);
  assert.equal(env.SUPABASE_SERVICE_ROLE_KEY, LOCAL_STATUS.serviceRoleKey);
  assert.equal(env.PATH, '/usr/bin');
});

test('AC4: buildLocalEnv does not change the base env', () => {
  const base = { ANTHROPIC_API_KEY: 'live' };
  buildLocalEnv(base, LOCAL_STATUS);
  assert.deepEqual(base, { ANTHROPIC_API_KEY: 'live' });
});
