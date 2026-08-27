import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { createDb } from './client.js'
import { loadEnv } from '../lib/env.js'

const env = loadEnv()
const migrationsFolder = join(dirname(fileURLToPath(import.meta.url)), 'migrations')

const { sql, db } = createDb(env.DATABASE_URL)

try {
  await migrate(db, { migrationsFolder })
  console.log('migrations applied')
} finally {
  await sql.end()
}
