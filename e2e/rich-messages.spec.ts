import { expect, test, type Locator, type Page } from '@playwright/test'
import {
  ADMIN,
  MEMBER,
  createChannel,
  joinChannel,
  overNetwork,
  pngBytes,
  say,
  sendVia,
  signIn,
  unique,
  waitForLive,
} from './helpers.js'

/**
 * Waits for an image to have actually decoded, not merely to be laid out.
 *
 * The element has a reserved aspect ratio the moment it renders, so `toBeVisible`
 * passes long before any bytes arrive — fast enough to look fine on loopback and not
 * over a real network. `naturalWidth` is only meaningful once `complete` is true.
 */
async function expectImageLoaded(image: Locator, width: number) {
  await expect
    .poll(
      () => image.evaluate((el: HTMLImageElement) => (el.complete ? el.naturalWidth : 0)),
      { timeout: 20_000 },
    )
    .toBe(width)
}

/** Attaches a file to whichever composer is open, and waits for the upload to finish. */
async function attach(page: Page, testId: string, name: string, content: Buffer) {
  await page.getByTestId(testId).setInputFiles({
    name,
    mimeType: 'image/png',
    buffer: content,
  })
  await expect(page.getByTestId('pending-attachments')).toContainText(name)
}

/**
 * The phase's headline criterion, in one test: a threaded reply carrying an image, with
 * three reactions on it, arriving live in a second browser.
 */
test.describe('a rich message', () => {
  test('reaches a second browser complete, and live', async ({ page, browser }) => {
    test.slow()

    await signIn(page, ADMIN)
    const channel = await createChannel(page, unique('rich'))

    const context = await browser.newContext()
    const watcher = await context.newPage()
    await signIn(watcher, MEMBER)
    await joinChannel(watcher, channel.id)

    await page.goto(`/c/${channel.slug}`)
    await watcher.goto(`/c/${channel.slug}`)
    await waitForLive(page)
    await waitForLive(watcher)

    // --- A message to hang a thread off ---------------------------------------
    const opener = unique('the-original')
    await say(page, opener)
    await expect(watcher.getByText(opener, { exact: true })).toBeVisible({ timeout: 2000 })

    // --- A threaded reply, with an image on it --------------------------------
    await page.getByTestId('message').last().hover()
    await page.getByTestId('reply-in-thread').last().click()
    await expect(page.getByTestId('thread-panel')).toBeVisible()

    await attach(page, 'thread-file-input', 'photo.png', pngBytes(320, 240))
    const replyText = unique('a-threaded-reply')
    await page.getByTestId('thread-composer').fill(replyText)
    await page.getByTestId('thread-composer').press('Enter')

    // The reply belongs to the thread, so the channel shows a count rather than the
    // reply itself.
    await expect(page.getByTestId('open-thread')).toContainText('1 reply')
    await expect(watcher.getByTestId('open-thread')).toContainText('1 reply', { timeout: 5000 })

    // --- Three reactions on that reply ----------------------------------------
    const replyRow = page.getByTestId('thread-replies').getByTestId('message').last()
    for (const emoji of ['👍', '🎉', '🔥']) {
      await replyRow.hover()
      await replyRow.getByTestId('add-reaction').click()
      await page.getByTestId(`pick-${emoji}`).click()
      await expect(replyRow.getByTestId('reaction').filter({ hasText: '1' })).toHaveCount(
        ['👍', '🎉', '🔥'].indexOf(emoji) + 1,
      )
    }

    // --- And the watcher sees all of it, without a reload ---------------------
    await watcher.getByTestId('open-thread').click()
    await expect(watcher.getByTestId('thread-panel')).toBeVisible()

    const watched = watcher.getByTestId('thread-replies').getByTestId('message').last()
    await expect(watched).toContainText(replyText, { timeout: 10_000 })

    // The image, at the size the server measured, so nothing jumped as it loaded.
    const image = watched.getByTestId('attachment').locator('img')
    await expect(image).toHaveAttribute('src', /^\/files\/[0-9a-f-]+\?exp=\d+&sig=/)
    await expectImageLoaded(image, 320)

    await expect(watched.getByTestId('reaction')).toHaveCount(3, { timeout: 10_000 })
    for (const emoji of ['👍', '🎉', '🔥']) {
      await expect(watched.locator(`[data-testid="reaction"][data-emoji="${emoji}"]`)).toContainText(
        '1',
      )
    }

    await context.close()
  })
})

test.describe('threads', () => {
  test('keep replies out of the channel unless asked, and echo them when asked', async ({
    page,
  }) => {
    await signIn(page, ADMIN)
    const channel = await createChannel(page, unique('threads'))
    await page.goto(`/c/${channel.slug}`)
    await waitForLive(page)

    const opener = unique('opener')
    await say(page, opener)
    await expect(page.getByText(opener, { exact: true })).toBeVisible()

    await page.getByTestId('message').last().hover()
    await page.getByTestId('reply-in-thread').last().click()

    const quiet = unique('quiet-reply')
    await page.getByTestId('thread-composer').fill(quiet)
    await page.getByTestId('thread-composer').press('Enter')
    await expect(page.getByTestId('thread-replies')).toContainText(quiet)
    // Not in the channel.
    await expect(page.getByTestId('messages').getByText(quiet, { exact: true })).toHaveCount(0)

    const loud = unique('echoed-reply')
    await page.getByTestId('also-send-to-channel').check()
    await page.getByTestId('thread-composer').fill(loud)
    await page.getByTestId('thread-composer').press('Enter')

    await expect(page.getByTestId('messages').getByText(loud, { exact: true })).toBeVisible({
      timeout: 5000,
    })
    await expect(page.getByTestId('open-thread')).toContainText('2 replies')
  })
})

test.describe('reactions', () => {
  test('toggle off when you click your own again, and count both people', async ({
    page,
    browser,
  }) => {
    await signIn(page, ADMIN)
    const channel = await createChannel(page, unique('reacting'))
    await page.goto(`/c/${channel.slug}`)
    await waitForLive(page)

    const text = unique('react-to-me')
    await say(page, text)
    await expect(page.getByText(text, { exact: true })).toBeVisible()

    const row = page.getByTestId('message').last()
    await row.hover()
    await row.getByTestId('add-reaction').click()
    await page.getByTestId('pick-👍').click()

    const reaction = row.locator('[data-testid="reaction"][data-emoji="👍"]')
    await expect(reaction).toContainText('1')
    await expect(reaction).toHaveAttribute('data-mine', 'true')

    // A second person makes it two, and it is not "mine" for them.
    const context = await browser.newContext()
    const other = await context.newPage()
    await signIn(other, MEMBER)
    await joinChannel(other, channel.id)
    await other.goto(`/c/${channel.slug}`)
    await waitForLive(other)

    const theirRow = other.getByTestId('message').last()
    const theirReaction = theirRow.locator('[data-testid="reaction"][data-emoji="👍"]')
    await expect(theirReaction).toHaveAttribute('data-mine', 'false', { timeout: 5000 })
    await theirReaction.click()
    await expect(theirReaction).toContainText('2')
    await expect(reaction).toContainText('2', { timeout: 5000 })

    // Clicking your own again takes it back.
    await reaction.click()
    await expect(reaction).toContainText('1', { timeout: 5000 })
    await expect(reaction).toHaveAttribute('data-mine', 'false')

    await context.close()
  })
})

test.describe('markdown', () => {
  test('renders the marks as elements, and never as markup', async ({ page }) => {
    await signIn(page, ADMIN)
    const channel = await createChannel(page, unique('markdown'))
    await page.goto(`/c/${channel.slug}`)
    await waitForLive(page)

    const marker = unique('md')
    await say(page, `${marker} **bold** *italic* ~~struck~~ \`code\``)

    const body = page.getByTestId('message-body').last()
    await expect(body.locator('strong')).toHaveText('bold')
    await expect(body.locator('em')).toHaveText('italic')
    await expect(body.locator('s')).toHaveText('struck')
    await expect(body.locator('code')).toHaveText('code')
  })

  test('renders a code block without formatting inside it', async ({ page }) => {
    await signIn(page, ADMIN)
    const channel = await createChannel(page, unique('codeblock'))
    await page.goto(`/c/${channel.slug}`)
    await waitForLive(page)

    // Sent over the API so the newlines survive; the composer is a single line.
    await sendVia(page, channel.id, '```ts\nconst x = **not bold**\n```')

    const pre = page.getByTestId('message-body').last().locator('pre')
    await expect(pre).toContainText('const x = **not bold**')
    await expect(pre.locator('strong')).toHaveCount(0)
  })

  /**
   * The renderer builds React elements rather than HTML, so a message cannot introduce
   * markup at all — and a link whose scheme could execute is shown as the text it is.
   */
  test('treats a hostile message as text', async ({ page }) => {
    await signIn(page, ADMIN)
    const channel = await createChannel(page, unique('xss'))
    await page.goto(`/c/${channel.slug}`)
    await waitForLive(page)

    let dialogs = 0
    page.on('dialog', (d) => {
      dialogs++
      void d.dismiss()
    })

    await sendVia(page, channel.id, '<img src=x onerror="alert(1)"> [click](javascript:alert(1))')

    const body = page.getByTestId('message-body').last()
    await expect(body).toContainText('<img src=x onerror="alert(1)">')
    await expect(body).toContainText('[click](javascript:alert(1))')
    // No element was created, and no link was made from the unusable scheme.
    await expect(body.locator('img')).toHaveCount(0)
    await expect(body.locator('a')).toHaveCount(0)
    expect(dialogs).toBe(0)
  })

  test('links a bare URL and leaves the sentence intact', async ({ page }) => {
    await signIn(page, ADMIN)
    const channel = await createChannel(page, unique('links'))
    await page.goto(`/c/${channel.slug}`)
    await waitForLive(page)

    await say(page, 'read https://example.com/docs today')

    const link = page.getByTestId('message-body').last().locator('a')
    await expect(link).toHaveAttribute('href', 'https://example.com/docs')
    await expect(link).toHaveAttribute('rel', /noopener/)
  })
})

test.describe('attachments', () => {
  test('upload, preview inline, and survive a reload', async ({ page }) => {
    await signIn(page, ADMIN)
    const channel = await createChannel(page, unique('files'))
    await page.goto(`/c/${channel.slug}`)
    await waitForLive(page)

    await attach(page, 'file-input', 'holiday.png', pngBytes(200, 100))
    const caption = unique('with-a-picture')
    await say(page, caption)

    await expectImageLoaded(page.getByTestId('attachment').last().locator('img'), 200)

    // A cold load rebuilds it from REST, with a freshly signed URL.
    await page.reload()
    await expect(page.getByText(caption, { exact: true })).toBeVisible({ timeout: 10_000 })
    await expectImageLoaded(page.getByTestId('attachment').last().locator('img'), 200)
  })

  /**
   * A file the server could not positively identify is offered as a download, never
   * rendered — see the API's uploads/mime.ts for why that matters on this origin.
   */
  test('offer an unidentifiable file as a download rather than rendering it', async ({ page }) => {
    await signIn(page, ADMIN)
    const channel = await createChannel(page, unique('download'))
    await page.goto(`/c/${channel.slug}`)
    await waitForLive(page)

    await page.getByTestId('file-input').setInputFiles({
      name: 'notes.html',
      mimeType: 'text/html',
      buffer: Buffer.from('<html><script>alert(1)</script></html>'),
    })
    await expect(page.getByTestId('pending-attachments')).toContainText('notes.html')
    await say(page, unique('a-file'))

    const attachment = page.getByTestId('attachment').last()
    await expect(attachment).toHaveAttribute('data-mime', 'application/octet-stream')
    await expect(attachment.locator('a[download]')).toBeVisible()
    await expect(attachment.locator('img')).toHaveCount(0)
  })

  test('report a file over the size cap clearly', async ({ page }) => {
    test.setTimeout(overNetwork(60_000))

    await signIn(page, ADMIN)
    const channel = await createChannel(page, unique('toobig'))
    await page.goto(`/c/${channel.slug}`)
    await waitForLive(page)

    await page.getByTestId('file-input').setInputFiles({
      name: 'huge.bin',
      mimeType: 'application/octet-stream',
      buffer: Buffer.alloc(26 * 1024 * 1024, 1),
    })

    // 26MB has to reach the server before it can be refused, and over a real tunnel that
    // is the slowest thing in this suite by a wide margin.
    const error = page.getByTestId('upload-error')
    await expect(error).toBeVisible({ timeout: overNetwork(30_000) })
    await expect(error).toContainText('25MB')
  })
})

test.describe('custom emoji', () => {
  test('can be uploaded and then used as a reaction', async ({ page }) => {
    await signIn(page, ADMIN)
    const channel = await createChannel(page, unique('emoji'))

    const name = `sparkle${Date.now().toString(36).slice(-6)}`
    await page.getByTestId('emoji-toggle').click()
    await page.getByLabel('Emoji name').fill(name)
    await page.getByLabel('Emoji image').setInputFiles({
      name: `${name}.png`,
      mimeType: 'image/png',
      buffer: pngBytes(64, 64),
    })
    await page.getByRole('button', { name: 'Add emoji' }).click()
    await expect(page.getByTestId('emoji-list')).toContainText(`:${name}:`, { timeout: 10_000 })

    await page.goto(`/c/${channel.slug}`)
    await waitForLive(page)
    await say(page, unique('react-with-custom'))

    const row = page.getByTestId('message').last()
    await row.hover()
    await row.getByTestId('add-reaction').click()
    await page.getByTestId(`pick-:${name}:`).click()

    const reaction = row.locator(`[data-testid="reaction"][data-emoji=":${name}:"]`)
    await expect(reaction).toContainText('1')
    // Drawn as its image, not as its name.
    await expect(reaction.locator('img')).toBeVisible()
  })
})
