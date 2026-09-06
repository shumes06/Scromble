import { randomBytes } from 'node:crypto'
import { z } from 'zod'

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  API_PORT: z.coerce.number().int().positive().default(3000),
  /** The `pages.` origin (Phase 7). Serves 404s until then, but the port is claimed now. */
  PAGES_PORT: z.coerce.number().int().positive().default(3001),
  HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().url(),
  APP_VERSION: z.string().default('0.0.0'),
  /** Origin of the `chat.` host. Invite and reset links printed by the CLI use it. */
  APP_BASE_URL: z.string().url().default('http://localhost:5173'),

  /**
   * Signs attachment URLs. Required in production — see the guard below — and random
   * per boot otherwise, which only means dev links stop working across a restart.
   */
  APP_SECRET: z.string().min(32).optional(),

  /** Where the Storage interface's local implementation keeps files. */
  UPLOAD_DIR: z.string().default('./uploads'),

  /**
   * Web Push. Both optional: without them push is simply off, which is better than
   * refusing to start a chat app over a feature nobody has asked for yet. Generate a
   * pair with `pnpm --filter @scromble/api exec web-push generate-vapid-keys`.
   */
  VAPID_PUBLIC_KEY: z.string().min(1).optional(),
  VAPID_PRIVATE_KEY: z.string().min(1).optional(),
  /** Identifies this deployment to the push service if a message bounces. */
  VAPID_SUBJECT: z.string().default('mailto:admin@example.com'),
})

export type Env = z.infer<typeof envSchema> & { APP_SECRET: string }

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source)
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n')
    throw new Error(`Invalid environment:\n${issues}`)
  }

  const env = parsed.data
  if (env.NODE_ENV === 'production' && !env.APP_SECRET) {
    // A random secret would work until the first restart, then silently invalidate
    // every attachment URL already rendered in someone's client.
    throw new Error('Invalid environment:\n  APP_SECRET: required in production')
  }

  return { ...env, APP_SECRET: env.APP_SECRET ?? randomBytes(32).toString('hex') }
}
