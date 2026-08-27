import { hash, verify } from '@node-rs/argon2'
import type { Algorithm } from '@node-rs/argon2'

/**
 * Argon2id (security invariant 4). Parameters are the OWASP baseline: 19 MiB, two
 * passes. On a single host serving ~50 people, login is rare enough that we can
 * afford to be slow on purpose.
 */
// Algorithm.Argon2id. The package declares its enum as `const`, which cannot be
// imported as a value under verbatimModuleSyntax — password.test.ts asserts the
// resulting hash really does carry the $argon2id$ prefix.
const ARGON2ID = 2 as Algorithm

const OPTIONS = {
  algorithm: ARGON2ID,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const

export function hashPassword(plain: string): Promise<string> {
  return hash(plain, OPTIONS)
}

export async function verifyPassword(storedHash: string, plain: string): Promise<boolean> {
  try {
    return await verify(storedHash, plain, OPTIONS)
  } catch {
    // A malformed hash in the database is a failed login, not a 500.
    return false
  }
}

/**
 * Argon2id hash of a value nobody knows, verified against when the handle does not
 * exist so that "no such user" and "wrong password" take the same time. Without it
 * the login endpoint is a user-enumeration oracle.
 */
let dummyHash: Promise<string> | undefined

export async function burnVerifyTime(plain: string): Promise<void> {
  dummyHash ??= hashPassword('scromble-timing-equaliser-not-a-real-password')
  await verifyPassword(await dummyHash, plain)
}
