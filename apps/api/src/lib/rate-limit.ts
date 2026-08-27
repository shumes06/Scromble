/**
 * In-process fixed-window counter. No Redis: one API process holds every request for
 * ~50 people, so a Map is the whole implementation. If this ever needs to be shared
 * across processes, replace the internals — the surface is two methods.
 */
export type RateLimitResult = { allowed: true } | { allowed: false; retryAfterSeconds: number }

type Window = { count: number; resetAt: number }

export class RateLimiter {
  private readonly windows = new Map<string, Window>()

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** Reads the current state without recording anything. */
  check(key: string, now = Date.now()): RateLimitResult {
    const window = this.windows.get(key)
    if (!window || window.resetAt <= now) return { allowed: true }
    if (window.count < this.limit) return { allowed: true }
    return { allowed: false, retryAfterSeconds: Math.ceil((window.resetAt - now) / 1000) }
  }

  /** Records one failure against the key. */
  record(key: string, now = Date.now()): void {
    const window = this.windows.get(key)
    if (!window || window.resetAt <= now) {
      this.windows.set(key, { count: 1, resetAt: now + this.windowMs })
      return
    }
    window.count += 1
  }

  /** A success clears the key: honest users who mistype twice are not punished. */
  clear(key: string): void {
    this.windows.delete(key)
  }

  /** Windows are only dropped when touched, so sweep occasionally to bound the Map. */
  sweep(now = Date.now()): void {
    for (const [key, window] of this.windows) {
      if (window.resetAt <= now) this.windows.delete(key)
    }
  }

  get size(): number {
    return this.windows.size
  }
}
