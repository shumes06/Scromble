import { expect, test } from '@playwright/test'
import { healthResponseSchema } from '@scromble/shared'

test('the health endpoint answers on the app origin', async ({ request }) => {
  const res = await request.get('/health')

  expect(res.ok()).toBe(true)
  const body = healthResponseSchema.parse(await res.json())
  expect(body.status).toBe('ok')
})

test('the app loads and reaches the API', async ({ page }) => {
  await page.goto('/')

  await expect(page.getByRole('heading', { name: 'Scromble' })).toBeVisible()
  await expect(page.getByTestId('api-status')).toContainText('API ok')
})

test('an unknown API path returns a JSON 404, not an HTML page', async ({ request }) => {
  const res = await request.get('/api/does-not-exist')

  expect(res.status()).toBe(404)
  expect(await res.json()).toEqual({ error: { code: 'not_found', message: 'Not found' } })
})
