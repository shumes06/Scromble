/**
 * Intrinsic dimensions for the formats a chat actually receives, read from the header
 * bytes. This exists so the client can reserve the right space before an image loads
 * and the conversation does not jump around underneath the reader.
 *
 * A dependency would parse far more formats than this needs, and this is about sixty
 * lines. Anything unrecognised returns null, which the client treats as "size unknown"
 * rather than as an error.
 */
export type Dimensions = { width: number; height: number } | null

export function imageSize(buffer: Buffer): Dimensions {
  return png(buffer) ?? gif(buffer) ?? webp(buffer) ?? jpeg(buffer)
}

function png(b: Buffer): Dimensions {
  if (b.length < 24) return null
  if (b.readUInt32BE(0) !== 0x89504e47) return null
  // IHDR is always the first chunk, and always carries the dimensions first.
  if (b.toString('ascii', 12, 16) !== 'IHDR') return null
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) }
}

function gif(b: Buffer): Dimensions {
  if (b.length < 10) return null
  if (b.toString('ascii', 0, 3) !== 'GIF') return null
  return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) }
}

function webp(b: Buffer): Dimensions {
  if (b.length < 30) return null
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WEBP') return null

  const format = b.toString('ascii', 12, 16)
  if (format === 'VP8 ') {
    return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff }
  }
  if (format === 'VP8L') {
    const bits = b.readUInt32LE(21)
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
  }
  if (format === 'VP8X') {
    const width = 1 + (b.readUIntLE(24, 3) & 0xffffff)
    const height = 1 + (b.readUIntLE(27, 3) & 0xffffff)
    return { width, height }
  }
  return null
}

function jpeg(b: Buffer): Dimensions {
  if (b.length < 4 || b.readUInt16BE(0) !== 0xffd8) return null

  let offset = 2
  while (offset + 9 < b.length) {
    if (b[offset] !== 0xff) {
      offset++
      continue
    }
    const marker = b[offset + 1] ?? 0
    // SOFn carries the dimensions; SOF4/SOF8/SOFC are not frame headers.
    const isFrameHeader =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (isFrameHeader) {
      return { height: b.readUInt16BE(offset + 5), width: b.readUInt16BE(offset + 7) }
    }
    const length = b.readUInt16BE(offset + 2)
    if (length < 2) return null
    offset += 2 + length
  }
  return null
}
