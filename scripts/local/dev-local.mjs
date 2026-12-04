// `npm run dev:local`: serves the web app on the test slot (3200) against the local Supabase stack,
// with every live or paid credential blanked. Refuses to start unless the stack's URL is local.
import { spawn, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLocalEnv, LOCAL_PORT, parseStatusEnv } from './local-env.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const isWindows = process.platform === 'win32';

/** Reads the local stack's URL and keys from `npx supabase status -o env`, or exits. */
export function readLocalStatus() {
  const result = spawnSync('npx', ['supabase', 'status', '-o', 'env'], {
    cwd: root,
    encoding: 'utf8',
    shell: isWindows,
  });
  if (result.error || result.status !== 0) {
    console.error('Could not read the local Supabase stack. Is it running? Start it with `npx supabase start`.');
    const detail = (result.stderr || result.error?.message || '').trim();
    if (detail) console.error(detail);
    process.exit(1);
  }
  return parseStatusEnv(result.stdout);
}

function main() {
  const status = readLocalStatus();
  let env;
  try {
    env = buildLocalEnv(process.env, status);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }

  console.log(`Coriven on http://127.0.0.1:${LOCAL_PORT}, against the local stack at ${status.url}.`);
  console.log('Live AI, Nango and payment keys are blanked: chat and embeddings fail locally.');

  const child = spawn('npx', ['next', 'dev', '--turbopack', '-p', String(LOCAL_PORT)], {
    cwd: `${root}apps/web`,
    env,
    stdio: 'inherit',
    shell: isWindows,
  });

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      if (!child.killed) child.kill(signal);
    });
  }
  child.on('error', (error) => {
    console.error(error.message);
    process.exit(1);
  });
  child.on('exit', (code, signal) => {
    process.exit(code ?? (signal ? 1 : 0));
  });
}

// Run only when started directly; seed-test-users.mjs imports readLocalStatus from here.
const normalize = (path) => (isWindows ? resolve(path).toLowerCase() : resolve(path));
if (process.argv[1] && normalize(process.argv[1]) === normalize(fileURLToPath(import.meta.url))) {
  main();
}
