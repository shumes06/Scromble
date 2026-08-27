import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import * as schema from './schema.js'

export type Db = ReturnType<typeof createDb>['db']

export function createDb(url: string) {
  // One process, ~50 users: a small pool is the whole story.
  const sql = postgres(url, { max: 10 })
  return { sql, db: drizzle(sql, { schema }) }
}
