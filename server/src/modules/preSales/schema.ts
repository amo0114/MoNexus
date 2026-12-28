import { z } from 'zod'

export const PRE_SALES_BODY_MAX = 2000

const bodySchema = z
  .string()
  .trim()
  .min(1, '消息内容不能为空')
  .max(PRE_SALES_BODY_MAX, `消息内容最多 ${PRE_SALES_BODY_MAX} 字`)

const aiDisclosureVersionSchema = z.string().trim().min(1).max(20).optional()

export const conversationNoParamSchema = z.object({
  conversationNo: z.string().regex(/^MNPS\d{8}-[0-9A-Z]{12}$/, '售前会话编号无效'),
})

export const entryQuerySchema = z
  .object({
    merchantId: z.coerce.number().int().positive().optional(),
    productId: z.coerce.number().int().positive().optional(),
  })
  .strict()

export const buyerListQuerySchema = z.object({
  status: z.enum(['active', 'closed', 'all']).default('all'),
  page: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().positive().optional(),
})

export const merchantListQuerySchema = z.object({
  view: z.enum(['active', 'waiting_human', 'mine', 'closed', 'all']).default('active'),
  page: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().positive().optional(),
})

export const detailQuerySchema = z.object({
  afterMessageId: z.coerce.number().int().positive().optional(),
})

export const createConversationSchema = z
  .object({
    sourceType: z.enum(['shop', 'product']),
    merchantId: z.number().int().positive().optional(),
    productId: z.number().int().positive().optional(),
    body: bodySchema,
    aiDisclosureVersion: aiDisclosureVersionSchema,
  })
  .strict()
export type CreatePreSalesInput = z.infer<typeof createConversationSchema>

export const buyerMessageSchema = z
  .object({
    body: bodySchema,
    aiDisclosureVersion: aiDisclosureVersionSchema,
  })
  .strict()
export type BuyerPreSalesMessageInput = z.infer<typeof buyerMessageSchema>

export const merchantClaimSchema = z.preprocess(
  (v) => (v === undefined ? {} : v),
  z
    .object({
      takeover: z.boolean().optional().default(false),
    })
    .strict(),
)

export const merchantReplySchema = z
  .object({
    body: bodySchema,
    takeover: z.boolean().optional().default(false),
  })
  .strict()

export const contextProductSchema = z
  .object({
    productId: z.number().int().positive(),
  })
  .strict()

export const markReadSchema = z
  .object({
    lastReadMessageId: z.number().int().min(0),
  })
  .strict()

export const merchantMarkReadSchema = z
  .object({
    lastReadMessageId: z.number().int().min(0),
    publicReceiptMessageId: z.number().int().positive().optional(),
    /** Raw un-trimmed public receipt epoch; empty or mismatched values still allow personal cursor update while rejecting public receipt in-tx. */
    publicReceiptEpoch: z.string().max(128).optional(),
  })
  .strict()
  .refine(
    (data) => data.publicReceiptMessageId === undefined || data.publicReceiptMessageId <= data.lastReadMessageId,
    {
      path: ['publicReceiptMessageId'],
      message: '已读回执消息编号不能大于已读游标',
    },
  )
