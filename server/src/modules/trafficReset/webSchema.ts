import { z } from 'zod'

const uuidv4 = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i, '无效的 UUID')

export const webNewYearIntentBodySchema = z.object({
  requestId: uuidv4,
}).strict()

export const webNewYearConfirmBodySchema = z.object({
  intentId: uuidv4,
  confirmationToken: z.string().regex(/^[a-f0-9]{32}$/, '无效的确认凭证'),
  requestId: uuidv4,
}).strict()

export const webNewYearOperationParamSchema = z.object({
  operationId: uuidv4,
}).strict()

export const webNewYearIntentParamSchema = z.object({
  intentId: uuidv4,
}).strict()
