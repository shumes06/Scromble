import { defineConfig, devices } from '@playwright/test'

/**
 * Point E2E_BASE_URL at the deployed `chat.` hostname to exercise the real tunnel.
 * With it unset, Playwright starts the API and the Vite dev server locally.
 *
 * From Phase 3 on, realtime tests must run through cloudflared at least in CI —
 * localhost never drops an idle socket, so it hides the reconnect bugs this
 * deployment guarantees.
 */
const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost:5173'
const usingLocalStack = !process.env.E2E_BASE_URL

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  // Several tests drive two browser contexts at once; the default worker count starves
  // a small CI runner and shows up as browsers timing out during setup.
  workers: process.env.CI ? 2 : 4,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    trace: 'on-first-retry',
    /**
     * `scripts/e2e-tunnel.sh` sets this to `MAP <host> <ip>` after resolving the
     * tunnel's hostname itself. Chromium ships its own resolver, and on networks that
     * answer slowly for a just-created name it reports ERR_NAME_NOT_RESOLVED while
     * everything else on the machine resolves it fine. Pinning the address changes
     * nothing about the request — same hostname, same SNI, same edge — it only stops
     * the browser's DNS being the flakiest part of the test.
     */
    launchOptions: process.env.E2E_HOST_RESOLVER_RULES
      ? { args: [`--host-resolver-rules=${process.env.E2E_HOST_RESOLVER_RULES}`] }
      : {},
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: usingLocalStack
    ? [
        {
          command: 'pnpm --filter @scromble/api dev',
          url: 'http://localhost:3000/health',
          reuseExistingServer: !process.env.CI,
          env: {
            NODE_ENV: 'test',
            LOG_LEVEL: 'silent',
            DATABASE_URL:
              process.env.DATABASE_URL ?? 'postgres://scromble:scromble@localhost:5432/scromble',
          },
        },
        {
          command: 'pnpm --filter @scromble/web dev',
          url: 'http://localhost:5173',
          reuseExistingServer: !process.env.CI,
        },
      ]
    : undefined,
})
