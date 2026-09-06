/**
 * Work that happens after a response has gone out: unfurling a link, sending a push.
 *
 * Both are deliberately not awaited by the request that started them — an author should
 * not wait on somebody else's web server, or on a push service in another country. But
 * "not awaited" is not the same as "forgotten": the process needs to know this work is
 * outstanding so a shutdown can let it finish rather than killing a half-written row, and
 * so a test can assert on it without racing it.
 */
export class BackgroundTasks {
  private readonly pending = new Set<Promise<void>>()

  constructor(private readonly onError: (err: unknown) => void = () => {}) {}

  /** Starts the work and returns at once. Failures are reported, never thrown here. */
  run(task: () => Promise<void>): void {
    const promise = task()
      .catch((err: unknown) => this.onError(err))
      .finally(() => this.pending.delete(promise))

    this.pending.add(promise)
  }

  /**
   * Waits for everything outstanding, including work that other work started. Loops
   * rather than awaiting once, because a task may well queue another — a notification
   * dispatch that fans out to several subscriptions, say.
   */
  async drain(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.allSettled([...this.pending])
    }
  }

  get size(): number {
    return this.pending.size
  }
}
