import { useEffect, useState } from 'react'

/**
 * Phase 3 needs one thing a router would give it — a channel in the URL, so a reload
 * lands you back where you were and a link to a channel is a link. That is small enough
 * to do with history directly; a router can arrive when there is a second thing.
 */
export function navigate(path: string): void {
  if (path === window.location.pathname) return
  window.history.pushState({}, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

export function usePath(): string {
  const [path, setPath] = useState(() => window.location.pathname)

  useEffect(() => {
    const sync = () => setPath(window.location.pathname)
    window.addEventListener('popstate', sync)
    return () => window.removeEventListener('popstate', sync)
  }, [])

  return path
}

export const channelPath = (slug: string): string => `/c/${slug}`

export function channelSlugFrom(path: string): string | null {
  const match = /^\/c\/([^/]+)$/.exec(path)
  return match?.[1] ? decodeURIComponent(match[1]) : null
}
