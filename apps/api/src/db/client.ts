import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import * as schema from './schema.js'

export type Db = ReturnType<typeof createDb>['db']
/** The handle a `db.transaction(...)` callback receives. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
/** Anything that can run a statement. Lets a helper be called inside or outside a tx. */
export type DbOrTx = Db | Tx

export function createDb(url: string) {
  // One process, ~50 users: a small pool is the whole story.
  const sql = postgres(url, { max: 10 })
  return { sql, db: drizzle(sql, { schema }) }
}
