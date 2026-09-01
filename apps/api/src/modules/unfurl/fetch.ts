import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import type { LookupFunction } from 'node:net'
import { isBlockedAddress } from './ip-guard.js'

export class UnsafeUrlError extends Error {
  constructor(reason: string) {
    super(reason)
    this.name = 'UnsafeUrlError'
  }
}

export const UNFURL_TIMEOUT_MS = 5_000
export const UNFURL_MAX_BYTES = 512 * 1024
export const UNFURL_MAX_REDIRECTS = 3

/**
 * Validates every address the resolver returns, and then hands those same addresses to
 * the connection.
 *
 * Checking the address separately and connecting by hostname afterwards would leave the
 * classic DNS-rebinding window: the name resolves to a public address for the check and
 * to 127.0.0.1 a moment later for the connect. Because Node dials exactly what this
 * function returns, the address that was inspected is the address that gets used.
 */
type AddressPolicy = (address: string) => boolean

const makeGuardedLookup = (isBlocked: AddressPolicy): LookupFunction => (hostname, options, callback) => {
  dns.lookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
    if (err) return callback(err, '', 0)
    if (addresses.length === 0) {
      return callback(new UnsafeUrlError(`${hostname} did not resolve`), '', 0)
    }

    for (const entry of addresses) {
      if (isBlocked(entry.address)) {
        // Every address, not just the first: a name that answers with one public and
        // one private address must not be reachable through the private one.
        return callback(
          new UnsafeUrlError(`${hostname} resolves to a non-public address`),
          '',
          0,
        )
      }
    }

    const all = (options as { all?: boolean }).all === true
    if (all) return callback(null, addresses)
    const first = addresses[0]
    if (!first) return callback(new UnsafeUrlError(`${hostname} did not resolve`), '', 0)
    return callback(null, first.address, first.family)
  })
}

function assertFetchable(url: URL, isBlocked: AddressPolicy): void {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UnsafeUrlError(`refusing to fetch ${url.protocol}`)
  }
  // Credentials in a URL are a redirect-laundering trick and never appear in a link
  // anyone means to share.
  if (url.username || url.password) throw new UnsafeUrlError('refusing a URL with credentials')

  // A literal address skips the resolver, so it has to be checked here as well.
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (/^[\d.]+$/.test(host) || host.includes(':')) {
    if (isBlocked(host)) throw new UnsafeUrlError('refusing a non-public address')
  }
}

export type FetchedPage = { url: string; contentType: string; body: string; truncated: boolean }

function once(
  url: URL,
  deadline: number,
  isBlocked: AddressPolicy,
): Promise<{ status: number; location?: string; page?: FetchedPage }> {
  assertFetchable(url, isBlocked)
  const transport = url.protocol === 'https:' ? https : http

  return new Promise((resolve, reject) => {
    const remaining = deadline - Date.now()
    if (remaining <= 0) return reject(new UnsafeUrlError('unfurl timed out'))

    const req = transport.request(
      url,
      {
        method: 'GET',
        lookup: makeGuardedLookup(isBlocked),
        // A fresh connection every time: a pooled socket could outlive the check that
        // approved the address it was opened to.
        agent: new transport.Agent({ keepAlive: false }),
        timeout: remaining,
        headers: {
          // Honest about what this is, and asks for something worth parsing.
          'User-Agent': 'Scromble-Unfurl/1.0 (+link preview)',
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Encoding': 'identity',
        },
      },
      (res) => {
        const status = res.statusCode ?? 0
        const location = res.headers.location

        if (status >= 300 && status < 400 && location) {
          // Nothing is read from a redirect; the next hop is validated from scratch.
          res.destroy()
          return resolve({ status, location })
        }

        const contentType = String(res.headers['content-type'] ?? '')
        if (!contentType.includes('html')) {
          res.destroy()
          return resolve({ status, page: { url: url.toString(), contentType, body: '', truncated: false } })
        }

        // Declared length is a hint, not a promise, so the cap is enforced on what
        // actually arrives as well.
        const declared = Number(res.headers['content-length'] ?? 0)
        if (declared > UNFURL_MAX_BYTES) {
          res.destroy()
          return reject(new UnsafeUrlError('response too large'))
        }

        const chunks: Buffer[] = []
        let received = 0
        let truncated = false

        res.on('data', (chunk: Buffer) => {
          received += chunk.length
          if (received > UNFURL_MAX_BYTES) {
            truncated = true
            res.destroy()
            return
          }
          chunks.push(chunk)
        })
        res.on('close', () =>
          resolve({
            status,
            page: {
              url: url.toString(),
              contentType,
              body: Buffer.concat(chunks).toString('utf8'),
              truncated,
            },
          }),
        )
        res.on('error', reject)
      },
    )

    req.on('timeout', () => req.destroy(new UnsafeUrlError('unfurl timed out')))
    req.on('error', reject)
    req.end()
  })
}

/**
 * Follows redirects by hand, one hop at a time, re-validating each. An automatic
 * follower checks the URL you gave it and nothing else, which makes "redirect to
 * 169.254.169.254" the shortest path to the metadata service.
 */
export async function safeFetch(
  target: string,
  opts: {
    timeoutMs?: number
    /**
     * Test seam, and nothing else. The address policy is the whole security property of
     * this module, so it cannot be exercised from a test without one — loopback is the
     * only address a test can bind, and loopback is exactly what the policy forbids.
     * Production has one caller and it never passes this; the default is the real gate.
     */
    isAddressBlocked?: AddressPolicy
  } = {},
): Promise<FetchedPage> {
  const isBlocked = opts.isAddressBlocked ?? isBlockedAddress
  const deadline = Date.now() + (opts.timeoutMs ?? UNFURL_TIMEOUT_MS)
  let url: URL
  try {
    url = new URL(target)
  } catch {
    throw new UnsafeUrlError('not a URL')
  }

  for (let hop = 0; hop <= UNFURL_MAX_REDIRECTS; hop++) {
    const result = await once(url, deadline, isBlocked)

    if (result.location) {
      if (hop === UNFURL_MAX_REDIRECTS) throw new UnsafeUrlError('too many redirects')
      let next: URL
      try {
        next = new URL(result.location, url)
      } catch {
        throw new UnsafeUrlError('redirect to an unparseable URL')
      }
      // The whole point: the new address goes through the same gate as the first one.
      assertFetchable(next, isBlocked)
      url = next
      continue
    }

    if (result.status >= 400) throw new UnsafeUrlError(`upstream returned ${result.status}`)
    if (!result.page) throw new UnsafeUrlError('no response body')
    return result.page
  }

  throw new UnsafeUrlError('too many redirects')
}
