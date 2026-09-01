import { isIP } from 'node:net'

/**
 * Security invariant 9: the unfurler runs *inside* the LAN. Whatever it can reach, a
 * message author can reach by pasting a link — the Docker network, the host's other
 * services, the cloud metadata endpoint. So the rule is a denylist of everything that
 * is not the public internet, applied to the resolved address rather than the hostname:
 * `localhost`, `127.0.0.1`, `0x7f.1`, a DNS name that resolves inward and a redirect
 * that lands inward are all the same problem, and only the address sees all of them.
 *
 * Ranges are matched on bytes, not strings, because `010.0.0.1` and `::ffff:7f00:1`
 * are the same addresses written to defeat a string match.
 */

/** Returns the address as bytes — 4 for IPv4, 16 for IPv6 — or null if unparseable. */
export function toBytes(address: string): Uint8Array | null {
  const version = isIP(address)
  if (version === 4) return ipv4ToBytes(address)
  if (version === 6) return ipv6ToBytes(address)
  return null
}

function ipv4ToBytes(address: string): Uint8Array | null {
  const parts = address.split('.')
  if (parts.length !== 4) return null

  const bytes = new Uint8Array(4)
  for (let i = 0; i < 4; i++) {
    const part = parts[i]
    if (part === undefined || !/^\d{1,3}$/.test(part)) return null
    const value = Number(part)
    if (value > 255) return null
    bytes[i] = value
  }
  return bytes
}

function ipv6ToBytes(address: string): Uint8Array | null {
  let text = address
  // A zone index ("%eth0") is not part of the address.
  const zone = text.indexOf('%')
  if (zone !== -1) text = text.slice(0, zone)

  // The trailing group may be written in dotted-quad form: ::ffff:127.0.0.1
  let tail: Uint8Array | null = null
  const lastColon = text.lastIndexOf(':')
  const suffix = text.slice(lastColon + 1)
  if (suffix.includes('.')) {
    tail = ipv4ToBytes(suffix)
    if (!tail) return null
    text = text.slice(0, lastColon + 1) + '0:0'
  }

  const halves = text.split('::')
  if (halves.length > 2) return null

  const parse = (group: string): number[] | null => {
    if (group === '') return []
    const out: number[] = []
    for (const piece of group.split(':')) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(piece)) return null
      out.push(parseInt(piece, 16))
    }
    return out
  }

  const head = parse(halves[0] ?? '')
  const rest = halves.length === 2 ? parse(halves[1] ?? '') : null
  if (!head || (halves.length === 2 && !rest)) return null

  const groups =
    halves.length === 2
      ? [...head, ...Array<number>(8 - head.length - (rest?.length ?? 0)).fill(0), ...(rest ?? [])]
      : head
  if (groups.length !== 8) return null

  const bytes = new Uint8Array(16)
  groups.forEach((value, i) => {
    bytes[i * 2] = value >> 8
    bytes[i * 2 + 1] = value & 0xff
  })

  if (tail) bytes.set(tail, 12)
  return bytes
}

type Range = { prefix: number[]; bits: number }

const v4 = (a: number, b: number, c: number, d: number, bits: number): Range => ({
  prefix: [a, b, c, d],
  bits,
})

/** Everything that is not the public internet. */
const BLOCKED_V4: Range[] = [
  v4(0, 0, 0, 0, 8), // "this network"
  v4(10, 0, 0, 0, 8), // private
  v4(100, 64, 0, 0, 10), // carrier-grade NAT
  v4(127, 0, 0, 0, 8), // loopback
  v4(169, 254, 0, 0, 16), // link-local — this is where cloud metadata lives
  v4(172, 16, 0, 0, 12), // private
  v4(192, 0, 0, 0, 24), // IETF protocol assignments
  v4(192, 0, 2, 0, 24), // TEST-NET-1
  v4(192, 88, 99, 0, 24), // 6to4 relay anycast
  v4(192, 168, 0, 0, 16), // private
  v4(198, 18, 0, 0, 15), // benchmarking
  v4(198, 51, 100, 0, 24), // TEST-NET-2
  v4(203, 0, 113, 0, 24), // TEST-NET-3
  v4(224, 0, 0, 0, 4), // multicast
  v4(240, 0, 0, 0, 4), // reserved, and 255.255.255.255 with it
]

const hex = (text: string): number[] => {
  const out: number[] = []
  for (let i = 0; i < text.length; i += 2) out.push(parseInt(text.slice(i, i + 2), 16))
  return out
}

const BLOCKED_V6: Range[] = [
  { prefix: hex('00000000000000000000000000000000'), bits: 128 }, // unspecified
  { prefix: hex('00000000000000000000000000000001'), bits: 128 }, // loopback
  { prefix: hex('0064ff9b'), bits: 32 }, // NAT64
  { prefix: hex('0100'), bits: 64 }, // discard-only
  { prefix: hex('20010db8'), bits: 32 }, // documentation
  { prefix: hex('2002'), bits: 16 }, // 6to4, which embeds an IPv4 address
  { prefix: hex('fc00'), bits: 7 }, // unique local
  { prefix: hex('fe80'), bits: 10 }, // link-local
  { prefix: hex('ff00'), bits: 8 }, // multicast
]

function inRange(bytes: Uint8Array, range: Range): boolean {
  let remaining = range.bits
  for (let i = 0; i < range.prefix.length && remaining > 0; i++) {
    const take = Math.min(8, remaining)
    const mask = take === 8 ? 0xff : (0xff << (8 - take)) & 0xff
    if (((bytes[i] ?? 0) & mask) !== ((range.prefix[i] ?? 0) & mask)) return false
    remaining -= take
  }
  return true
}

/** An IPv4-mapped IPv6 address (::ffff:a.b.c.d) is really the IPv4 address inside it. */
function unwrapMappedV4(bytes: Uint8Array): Uint8Array | null {
  const prefix = bytes.slice(0, 12)
  const isMapped =
    prefix.every((b, i) => (i < 10 ? b === 0 : b === 0xff)) ||
    // ::a.b.c.d, the deprecated compatible form, is just as inward-pointing.
    prefix.every((b) => b === 0)
  return isMapped ? bytes.slice(12) : null
}

/**
 * The single gate. Anything unparseable is blocked too: if we cannot say what an
 * address is, we do not connect to it.
 */
export function isBlockedAddress(address: string): boolean {
  const bytes = toBytes(address)
  if (!bytes) return true

  if (bytes.length === 4) return BLOCKED_V4.some((range) => inRange(bytes, range))

  const mapped = unwrapMappedV4(bytes)
  if (mapped) {
    // ::ffff:0:0/96 itself is not routable, and what it wraps decides the rest.
    return BLOCKED_V4.some((range) => inRange(mapped, range))
  }
  return BLOCKED_V6.some((range) => inRange(bytes, range))
}
