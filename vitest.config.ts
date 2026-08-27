import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Playwright owns e2e/. Vitest owns everything else.
    include: ['apps/*/src/**/*.test.ts', 'packages/*/src/**/*.test.ts'],
    environment: 'node',
  },
})
