import { z } from 'zod'

export const MAX_EVENTS_PER_BATCH = 12
export const EVENT_BATCH_TOO_LARGE_MESSAGE = `Array must contain at most ${MAX_EVENTS_PER_BATCH} element(s)`

export const eventBatchSchema = z.object({
  listToken: z.string().min(1).max(4096), visitorId: z.guid(),
  events: z.array(z.object({ type: z.enum(['impression', 'click']), productId: z.number().int().positive() }).strict())
    .min(1).max(MAX_EVENTS_PER_BATCH, EVENT_BATCH_TOO_LARGE_MESSAGE),
}).strict()
export type EventBatch = z.infer<typeof eventBatchSchema>
export const reportQuerySchema = z.object({
  range: z.enum(['7d', '30d', '90d']).default('30d'),
  groupBy: z.enum(['tier', 'seller', 'position']).default('tier'),
}).strict()
export type ReportQuery = z.infer<typeof reportQuerySchema>
