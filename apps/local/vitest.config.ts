import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// `node` by default; a component test opts into jsdom with `// @vitest-environment jsdom`. The React
// plugin transforms JSX, which the tsconfig's `"jsx": "preserve"` leaves for Next.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'node',
  },
})
