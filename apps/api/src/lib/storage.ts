import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rm, stat } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { Readable } from 'node:stream'

/**
 * Files live on a local Docker volume, behind this interface so S3 or R2 becomes a
 * config change rather than a rewrite (roadmap §2). It is not a placeholder: for fifty
 * people a volume is the right answer, and the interface exists so that stays a choice.
 */
export interface Storage {
  put(key: string, data: Readable): Promise<{ size: number }>
  open(key: string): Readable
  size(key: string): Promise<number>
  delete(key: string): Promise<void>
}

export class LocalStorage implements Storage {
  constructor(private readonly root: string) {}

  /**
   * Keys are generated server-side, never taken from a filename, but this is the last
   * line between a key and the rest of the filesystem — so it is checked rather than
   * assumed. A key that escapes the root is a bug, and this turns it into an error.
   */
  private path(key: string): string {
    const full = resolve(this.root, key)
    const root = resolve(this.root)
    if (full !== root && !full.startsWith(root + sep)) {
      throw new Error('storage key escapes the root')
    }
    return full
  }

  async put(key: string, data: Readable): Promise<{ size: number }> {
    const target = this.path(key)
    await mkdir(dirname(target), { recursive: true })

    let size = 0
    data.on('data', (chunk: Buffer) => {
      size += chunk.length
    })
    await pipeline(data, createWriteStream(target))
    return { size }
  }

  open(key: string): Readable {
    return createReadStream(this.path(key))
  }

  async size(key: string): Promise<number> {
    return (await stat(this.path(key))).size
  }

  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true })
  }
}

/** Sharded by the first two characters so one directory never holds every file. */
export const storageKeyFor = (id: string, kind: 'attachments' | 'emoji'): string =>
  join(kind, id.slice(0, 2), id)
