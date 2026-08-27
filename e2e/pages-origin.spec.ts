import { expect, test } from '@playwright/test'

/**
 * The second tunnel hostname. Phase 7 serves member HTML here; today it must serve
 * nothing. Only runs against a deployed tunnel, since the two hostnames only exist
 * once cloudflared is routing them.
 */
const pagesBaseUrl = process.env.E2E_PAGES_BASE_URL

test.skip(!pagesBaseUrl, 'set E2E_PAGES_BASE_URL to test the pages. hostname')

test('the pages origin is reachable and 404s everything', async ({ request }) => {
  for (const path of ['/', '/health', '/@someone']) {
    const res = await request.get(`${pagesBaseUrl}${path}`)
    expect(res.status(), path).toBe(404)
  }
})
