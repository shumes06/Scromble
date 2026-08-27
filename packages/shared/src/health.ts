import { z } from 'zod'

/**
 * Liveness only. It deliberately does not touch Postgres: this is what the tunnel
 * and Compose healthchecks poll, and a slow database should not read as a dead API.
 */
export const healthResponseSchema = z.object({
  status: z.literal('ok'),
  version: z.string(),
  uptimeSeconds: z.number().nonnegative(),
})

export type HealthResponse = z.infer<typeof healthResponseSchema>
