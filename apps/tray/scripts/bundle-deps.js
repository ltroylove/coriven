// Run before `tauri dev` and `tauri build` (`npm run dev` / `npm run build`).
// The webview has no vendor bundles and nothing to generate: it only reports
// whether the optional dist/config.js exists. Without it the tray talks to the
// daily instance, http://127.0.0.1:3202.
//
// Run: node scripts/bundle-deps.js

import { existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(__dirname, '..', 'dist/config.js');

if (existsSync(configPath)) {
  console.log('[bundle-deps] Config: dist/config.js found — its apiBaseUrl is used');
} else {
  console.log(
    '[bundle-deps] Config: no dist/config.js — the tray uses http://127.0.0.1:3202.\n' +
    '  Copy dist/config.example.js to dist/config.js to point it elsewhere.'
  );
}

console.log('[bundle-deps] Done.');
