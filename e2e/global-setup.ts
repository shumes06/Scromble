import { execSync } from 'node:child_process'

/**
 * The local stack needs a migrated, seeded database before anything can sign in.
 * A deployed target (E2E_BASE_URL) is left alone — nothing here should touch a real
 * workspace's data.
 */
export default function globalSetup(): void {
  if (process.env.E2E_BASE_URL) return
  execSync('pnpm db:migrate && pnpm db:seed', { stdio: 'inherit' })
}
