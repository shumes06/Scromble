import { eq } from 'drizzle-orm'
import type { Db } from '../../db/client.js'
import { messageUnfurls } from '../../db/schema.js'
import type { EventBus } from '../../lib/eventbus.js'
import { touchMessage } from '../messages/service.js'
import { safeFetch } from './fetch.js'
import { extractMetadata, firstLinkIn } from './metadata.js'

/**
 * Unfurling happens after the send, never during it.
 *
 * The alternative is holding a message the author has already written while this
 * process makes a request to a stranger's server — so a slow site would make the chat
 * feel slow, and an unreachable one would look like a failed send. Instead the message
 * lands immediately and the preview arrives as an ordinary update a moment later, on
 * exactly the same path a reaction or an edit takes.
 *
 * Fire-and-forget rather than a job queue, because the roadmap is explicit that fifty
 * people do not need one. The cost is that a preview is lost if the process restarts
 * mid-fetch, which is a missing preview and nothing else.
 */
export function unfurlInBackground(
  db: Db,
  bus: EventBus,
  message: { id: string; body: string },
  log: { warn: (o: object, m: string) => void },
): void {
  const url = firstLinkIn(message.body)
  if (!url) return

  void unfurlMessage(db, bus, message.id, url).catch((err: unknown) => {
    // A link that will not load is the most ordinary thing in the world; it must not
    // look like an application error.
    log.warn({ err, messageId: message.id }, 'unfurl failed')
  })
}

export async function unfurlMessage(
  db: Db,
  bus: EventBus,
  messageId: string,
  url: string,
  /** Passed straight to the fetcher; see the note on its test seam. */
  opts: Parameters<typeof safeFetch>[1] = {},
): Promise<void> {
  // Claim it first, so a retry or a second send of the same message cannot start a
  // second outbound request.
  const claimed = await db
    .insert(messageUnfurls)
    .values({ messageId, url })
    .onConflictDoNothing()
    .returning({ messageId: messageUnfurls.messageId })
  if (claimed.length === 0) return

  try {
    const page = await safeFetch(url, opts)
    const metadata = extractMetadata(page)

    // A preview with nothing in it is worse than none: it is an empty box under the
    // message. The row stays, marked failed, so it is not attempted again.
    if (!metadata.title && !metadata.description && !metadata.imageUrl) {
      await db
        .update(messageUnfurls)
        .set({ failedAt: new Date() })
        .where(eq(messageUnfurls.messageId, messageId))
      return
    }

    await db
      .update(messageUnfurls)
      .set({ ...metadata, fetchedAt: new Date() })
      .where(eq(messageUnfurls.messageId, messageId))

    // Only now does anyone hear about it, and they hear about it as a changed message.
    await touchMessage(db, bus, messageId)
  } catch (err) {
    await db
      .update(messageUnfurls)
      .set({ failedAt: new Date() })
      .where(eq(messageUnfurls.messageId, messageId))
    throw err
  }
}
