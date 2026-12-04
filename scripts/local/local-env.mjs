// The rules for running Coriven against the local Supabase stack, as pure functions with no I/O.
// dev-local.mjs and seed-test-users.mjs do the I/O; local-env.test.mjs tests these rules.

/** The port `npm run dev:local` serves on: Coriven's test slot in the ports schedule. */
export const LOCAL_PORT = 3200;

/** The only hosts a local run will talk to. */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);

/**
 * Every live or paid credential. A local run sets each to the empty string, not unset: Next never
 * lets an env file override a variable the process already has, so `.env.local` cannot fill it in.
 *
 * The STRIPE_* names are those found in tracked files; `.env.example` is not read by any run, so
 * the list was not checked against it.
 */
export const BLANKED_VARS = Object.freeze([
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'GEMINI_API_KEY',
  'NANGO_SECRET_KEY',
  'NANGO_HOST',
  'NEXT_PUBLIC_NANGO_HOST',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'STRIPE_PRICE_CORE_MONTHLY',
  'STRIPE_PRICE_CORE_ANNUAL',
  'STRIPE_PRICE_PRO_MONTHLY',
  'STRIPE_PRICE_PRO_ANNUAL',
  'STRIPE_PRICE_LIFETIME',
  'NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY',
  'VAPID_PRIVATE_KEY',
  'CRON_SECRET',
  'DATABASE_URL',
  'SUPABASE_DB_PASSWORD',
  'PGPASSWORD',
]);

/**
 * Parses the `KEY="value"` lines of `npx supabase status -o env`. Values may be quoted or not;
 * any other line is ignored.
 * @param {string} text
 * @returns {{ url: string | undefined, anonKey: string | undefined, serviceRoleKey: string | undefined }}
 */
export function parseStatusEnv(text) {
  const values = {};
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const match = raw.trim().match(/^([A-Z0-9_]+)=(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    }
    values[match[1]] = value;
  }
  return {
    url: values.API_URL,
    anonKey: values.ANON_KEY,
    serviceRoleKey: values.SERVICE_ROLE_KEY,
  };
}

/**
 * Throws unless `url` parses and its hostname is exactly `127.0.0.1` or `localhost`.
 * @param {string | undefined | null} url
 */
export function assertLocalUrl(url) {
  if (!url) {
    throw new Error('No Supabase URL: is the local stack running? Start it with `npx supabase start`.');
  }
  let hostname;
  try {
    hostname = new URL(url).hostname;
  } catch {
    throw new Error(`The Supabase URL is not a URL: ${url}`);
  }
  if (!LOCAL_HOSTS.has(hostname)) {
    throw new Error(`Refusing a non-local Supabase URL: ${url} (only 127.0.0.1 and localhost are allowed).`);
  }
}

/**
 * The environment for a local run: a copy of `baseEnv` pointed at the local stack, with every live
 * credential blanked and the app's URL and port set to the test slot.
 * @param {Record<string, string | undefined>} baseEnv
 * @param {{ url?: string, anonKey?: string, serviceRoleKey?: string }} status
 * @returns {Record<string, string | undefined>}
 */
export function buildLocalEnv(baseEnv, status) {
  assertLocalUrl(status?.url);
  const env = { ...baseEnv };
  env.NEXT_PUBLIC_SUPABASE_URL = status.url;
  env.NEXT_PUBLIC_SUPABASE_ANON_KEY = status.anonKey ?? '';
  env.SUPABASE_SERVICE_ROLE_KEY = status.serviceRoleKey ?? '';
  for (const name of BLANKED_VARS) {
    env[name] = '';
  }
  env.NEXT_PUBLIC_APP_URL = `http://127.0.0.1:${LOCAL_PORT}`;
  env.PORT = String(LOCAL_PORT);
  return env;
}
