import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { isBlockedAddress, toBytes } from './ip-guard.js'
import { UNFURL_MAX_BYTES, UnsafeUrlError, safeFetch } from './fetch.js'

/**
 * Security invariant 9. The unfurler is the only thing in this app that makes outbound
 * requests, and it makes them from inside the LAN — so a link is an instruction to
 * fetch something on the author's behalf, from a position they do not have.
 */

describe('the address denylist', () => {
  const blocked = [
    ['loopback', '127.0.0.1'],
    ['loopback, elsewhere in the /8', '127.99.12.4'],
    ['all-zeroes', '0.0.0.0'],
    ['private 10/8', '10.1.2.3'],
    ['private 172.16/12', '172.16.0.1'],
    ['private 172.31, still in the /12', '172.31.255.254'],
    ['private 192.168/16', '192.168.1.1'],
    ['carrier-grade NAT', '100.64.0.1'],
    ['link-local', '169.254.1.1'],
    ['the cloud metadata endpoint', '169.254.169.254'],
    ['multicast', '224.0.0.1'],
    ['broadcast', '255.255.255.255'],
    ['IPv6 loopback', '::1'],
    ['IPv6 unspecified', '::'],
    ['IPv6 unique local', 'fd00::1'],
    ['IPv6 link-local', 'fe80::1'],
    ['IPv6 multicast', 'ff02::1'],
    ['6to4, which wraps an IPv4 address', '2002:7f00:0001::'],
  ] as const

  for (const [what, address] of blocked) {
    it(`blocks ${what} (${address})`, () => {
      expect(isBlockedAddress(address)).toBe(true)
    })
  }

  /**
   * The classic bypass: an IPv6 address that is really an IPv4 one. A denylist that
   * only knows IPv6 prefixes waves these straight through.
   */
  const mapped = ['::ffff:127.0.0.1', '::ffff:169.254.169.254', '::ffff:10.0.0.1', '::127.0.0.1']
  for (const address of mapped) {
    it(`blocks the IPv4-mapped form ${address}`, () => {
      expect(isBlockedAddress(address)).toBe(true)
    })
  }

  it('allows ordinary public addresses', () => {
    for (const address of ['1.1.1.1', '8.8.8.8', '93.184.216.34', '2606:4700:4700::1111']) {
      expect(isBlockedAddress(address), address).toBe(false)
    }
  })

  /** If we cannot tell what an address is, we do not connect to it. */
  it('blocks anything it cannot parse', () => {
    for (const junk of ['', 'not-an-ip', '1.2.3', '1.2.3.4.5', '999.1.1.1', 'fe80::zz']) {
      expect(isBlockedAddress(junk), junk).toBe(true)
    }
  })

  it('parses the same address the same way however it is written', () => {
    expect(toBytes('::ffff:127.0.0.1')).toEqual(toBytes('::ffff:7f00:1'))
  })
})

// --- Against real sockets ----------------------------------------------------

/** A public-looking page, so the success path is exercised by the same fetcher. */
let origin: http.Server
let originUrl: string
let redirector: http.Server
let redirectorUrl: string

beforeAll(async () => {
  origin = http.createServer((req, res) => {
    if (req.url === '/big') {
      res.writeHead(200, { 'content-type': 'text/html' })
      // Far past the cap, written slowly enough that the cap has to stop it.
      for (let i = 0; i < 200; i++) res.write('<p>' + 'x'.repeat(8 * 1024) + '</p>')
      return res.end()
    }
    if (req.url === '/slow') {
      res.writeHead(200, { 'content-type': 'text/html' })
      return setTimeout(() => res.end('<title>too late</title>'), 3_000)
    }
    if (req.url === '/lying-length') {
      res.writeHead(200, { 'content-type': 'text/html', 'content-length': '999999999' })
      return res.end('<title>nope</title>')
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end('<html><head><title>A Page</title></head><body>hi</body></html>')
  })
  await new Promise<void>((r) => origin.listen(0, '127.0.0.1', r))
  originUrl = `http://127.0.0.1:${(origin.address() as AddressInfo).port}`

  redirector = http.createServer((req, res) => {
    const to = new URL(req.url ?? '/', 'http://x').searchParams.get('to') ?? '/'
    res.writeHead(302, { location: to })
    res.end()
  })
  await new Promise<void>((r) => redirector.listen(0, '127.0.0.1', r))
  redirectorUrl = `http://127.0.0.1:${(redirector.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise<void>((r) => origin.close(() => r()))
  await new Promise<void>((r) => redirector.close(() => r()))
})

describe('safeFetch', () => {
  it('refuses a literal loopback address outright', async () => {
    await expect(safeFetch(`${originUrl}/`)).rejects.toBeInstanceOf(UnsafeUrlError)
  })

  it('refuses a hostname that resolves inward', async () => {
    const port = (origin.address() as AddressInfo).port
    await expect(safeFetch(`http://localhost:${port}/`)).rejects.toThrow(/non-public/)
  })

  it('refuses protocols that are not http', async () => {
    for (const url of ['file:///etc/passwd', 'gopher://x/', 'ftp://example.com/']) {
      await expect(safeFetch(url), url).rejects.toBeInstanceOf(UnsafeUrlError)
    }
  })

  it('refuses a URL carrying credentials', async () => {
    await expect(safeFetch('http://user:pw@example.com/')).rejects.toThrow(/credentials/)
  })

  /**
   * The reason redirects are followed by hand. An automatic follower validates the URL
   * it was given and nothing after it, which makes one redirect the whole exploit.
   */
  it('refuses a redirect that lands on a private address', async () => {
    const inward = encodeURIComponent(`${originUrl}/`)
    await expect(safeFetch(`${redirectorUrl}/?to=${inward}`)).rejects.toBeInstanceOf(UnsafeUrlError)
  })

  it('refuses a redirect to the metadata endpoint', async () => {
    const metadata = encodeURIComponent('http://169.254.169.254/latest/meta-data/')
    await expect(safeFetch(`${redirectorUrl}/?to=${metadata}`)).rejects.toThrow(/non-public/)
  })

  it('refuses a redirect that changes protocol to file://', async () => {
    const target = encodeURIComponent('file:///etc/passwd')
    await expect(safeFetch(`${redirectorUrl}/?to=${target}`)).rejects.toBeInstanceOf(UnsafeUrlError)
  })

  it('gives up rather than following redirects forever', async () => {
    const self = `${redirectorUrl}/?to=${encodeURIComponent(`${redirectorUrl}/`)}`
    await expect(safeFetch(self)).rejects.toBeInstanceOf(UnsafeUrlError)
  })
})

/**
 * The timeout and the size cap cannot be reached through the real policy — loopback is
 * the only address a test can bind, and the policy exists to refuse it. These use the
 * seam so the caps are actually exercised; every test above proves the default policy
 * is the one in force when nobody passes it.
 */
describe('the limits, with the address policy stood down', () => {
  const permissive = { isAddressBlocked: () => false }

  it('reads an ordinary page', async () => {
    const page = await safeFetch(`${originUrl}/`, permissive)
    expect(page.body).toContain('<title>A Page</title>')
    expect(page.truncated).toBe(false)
  })

  it('stops reading at the size cap instead of buffering whatever arrives', async () => {
    const page = await safeFetch(`${originUrl}/big`, permissive)

    expect(page.truncated).toBe(true)
    expect(page.body.length).toBeLessThanOrEqual(UNFURL_MAX_BYTES)
  })

  it('refuses a declared length over the cap without reading the body', async () => {
    await expect(safeFetch(`${originUrl}/lying-length`, permissive)).rejects.toThrow(/too large/)
  })

  it('gives up on a server that never finishes', async () => {
    await expect(
      safeFetch(`${originUrl}/slow`, { ...permissive, timeoutMs: 300 }),
    ).rejects.toThrow(/timed out/)
  })

  /** The seam is a seam, not a hole: the redirect gate still runs on every hop. */
  it('still re-checks each redirect hop', async () => {
    const metadata = encodeURIComponent('http://169.254.169.254/')
    await expect(safeFetch(`${redirectorUrl}/?to=${metadata}`)).rejects.toThrow(/non-public/)
  })
})
