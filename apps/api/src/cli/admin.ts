import { parseArgs } from 'node:util'
import { createDb } from '../db/client.js'
import { loadEnv } from '../lib/env.js'
import { AppError } from '../lib/errors.js'
import { resetUrl } from '../modules/accounts/tokens.js'
import { deactivateUser, demote, promote, resetUserPassword, seedUser } from './commands.js'

const USAGE = `
Scromble super-admin CLI. Run it on the host that holds the database:

  pnpm admin:seed --handle=<h> [--role=admin|member] [--display-name="Full Name"]
  pnpm admin:reset --handle=<h>
  pnpm admin:promote --handle=<h>
  pnpm admin:demote --handle=<h>
  pnpm admin:deactivate --handle=<h>

Passwords are never arguments. seed and reset print a one-time link instead; hand it
over face to face or on whatever channel the group already uses.
`.trim()

function fail(message: string): never {
  console.error(`${message}\n\n${USAGE}`)
  process.exit(1)
}

const [command] = process.argv.slice(2)
if (!command || command === '--help' || command === '-h') fail('No command given.')

// strict, so `--password=...` is a hard error rather than a silently ignored flag.
// Passwords are never arguments here (security invariant 4).
let values: { handle?: string; role?: string; 'display-name'?: string }
try {
  ;({ values } = parseArgs({
    args: process.argv.slice(3),
    options: {
      handle: { type: 'string' },
      role: { type: 'string' },
      'display-name': { type: 'string' },
    },
    strict: true,
  }))
} catch (err) {
  fail(err instanceof Error ? err.message : 'Could not parse arguments.')
}

const handle = values.handle
if (!handle) fail(`--handle is required for "${command}".`)

const env = loadEnv()
const { sql, db } = createDb(env.DATABASE_URL)

try {
  switch (command) {
    case 'seed': {
      const role = values.role ?? 'admin'
      // Only member and admin, ever. The super-admin principal is not grantable, and
      // no web route grants either (security invariant 2).
      if (role !== 'admin' && role !== 'member') fail('--role must be "admin" or "member".')

      const result = await seedUser(db, {
        handle,
        role,
        displayName: values['display-name'],
      })
      console.log(
        [
          result.bootstrapped
            ? `Bootstrapped the first account: ${result.user.handle} (${role}).`
            : `Created ${result.user.handle} (${role}).`,
          '',
          'One-time link to set their password:',
          `  ${resetUrl(env.APP_BASE_URL, result.token)}`,
          '',
          `Valid until ${result.expiresAt.toISOString()}. Single use.`,
        ].join('\n'),
      )
      break
    }

    case 'reset': {
      const result = await resetUserPassword(db, handle)
      console.log(
        [
          `Reset issued for ${result.user.handle} (${result.user.role}).`,
          'Every session they held has been revoked.',
          '',
          'One-time link to set a new password:',
          `  ${resetUrl(env.APP_BASE_URL, result.token)}`,
          '',
          `Valid until ${result.expiresAt.toISOString()}. Single use.`,
        ].join('\n'),
      )
      break
    }

    case 'promote': {
      const user = await promote(db, handle)
      console.log(`${user.handle} is now an admin.`)
      break
    }

    case 'demote': {
      const user = await demote(db, handle)
      console.log(`${user.handle} is now a member. Their sessions were revoked.`)
      break
    }

    case 'deactivate': {
      const user = await deactivateUser(db, handle)
      console.log(`${user.handle} is deactivated. Their messages and files are untouched.`)
      break
    }

    default:
      fail(`Unknown command "${command}".`)
  }
} catch (err) {
  if (err instanceof AppError) fail(err.message)
  throw err
} finally {
  await sql.end()
}
