import { z } from 'zod'

/** Every error the API returns has this shape, so the client never guesses at one. */
export const apiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
})
export type ApiErrorBody = z.infer<typeof apiErrorSchema>
