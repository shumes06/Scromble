import { loadEnv } from '../lib/env.js'
import { createDb } from './client.js'

/**
 * Grows with the project: Phase 2 seeds an admin and a member, Phase 3 channels and
 * messages, and by Phase 6 enough volume to make search regressions visible.
 * For now it proves the connection string works.
 */
const env = loadEnv()
const { sql } = createDb(env.DATABASE_URL)

try {
  await sql`select 1`
  console.log('database reachable; no fixtures to seed yet')
} finally {
  await sql.end()
}
