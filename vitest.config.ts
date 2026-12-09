// Lets a test file be run from the repository root by its path, e.g.
//   npx vitest run apps/web/src/lib/chat/__tests__/engine.test.ts
// Each workspace keeps its own config (aliases, setup files, environment);
// this file only names them. `npm test` still runs each workspace's own script.
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: ['apps/web', 'apps/local', 'packages/types', 'packages/cli', 'apps/tray'],
  },
})
