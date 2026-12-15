import { z } from 'zod'

export const maxShown = 50
export const maxStored = 100
export const retentionDays = 30
export const maxPageSize = 12
// JavaScript's safe integer range is wider than the PostgreSQL Int columns.
export const historyId = z.number().int().min(1).max(2_147_483_647)
const contextToken = z.string().min(20).max(220).regex(/^[0-9A-Za-z._-]+$/)
export const viewSchema = z.object({ productId: historyId, context: contextToken }).strict()
export const removeSchema = z.object({ productId: historyId.optional(), context: contextToken }).strict()
export const pageSchema = z.object({
  limit: z.string().regex(/^(?:[1-9]|1[0-2])$/).transform(Number).optional().default(maxPageSize),
  cursor: z.string().min(20).max(220).regex(/^[0-9A-Za-z_-]+$/).optional(),
}).strict()
export type PageQuery = z.infer<typeof pageSchema>

export type ViewEvent = {
  userId: number
  generation: bigint
  productId: number
  viewedAt: Date
}
