import { loadEnv, type Env } from './lib/env.js'

/**
 * Integration tests run against a real Postgres — never a mock. Point DATABASE_URL at a
 * throwaway database; `pnpm db:migrate` has to have run against it first.
 */
export function testEnv(overrides: Record<string, string> = {}): Env {
  return loadEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL:
      process.env.DATABASE_URL ?? 'postgres://scromble:scromble@localhost:5432/scromble',
    ...overrides,
  })
}
