import type { z } from 'zod'
import { AppError } from './errors.js'

/**
 * Every wire payload is a Zod schema from packages/shared. This is the one place a
 * parse failure turns into a 400 so route handlers never see unvalidated input.
 */
export function parseBody<T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> {
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
      .join('; ')
    throw new AppError(400, 'invalid_request', detail)
  }
  return parsed.data
}
