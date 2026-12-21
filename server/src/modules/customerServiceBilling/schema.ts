import { createHash } from 'node:crypto'
import { z } from 'zod'
import { badRequest } from '../../lib/httpError.js'
import { MAX_CONFIGURABLE_PAGE_SIZE } from '../../lib/paginationPolicy.js'

export const PG_INT32_MAX = 2_147_483_647

/** Matches generateBusinessNumber('MNCS') format (Crockford base32 without I/L/O/U). */
export const CS_ORDER_NO_REGEX = /^MNCS[0-9]{8}-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{12}$/
export const CS_OUTAGE_EVENT_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/
export const CS_PLAN_CODE_REGEX = /^[a-z0-9][a-z0-9_-]{1,63}$/

export const positiveInt32Param = z
  .string()
  .regex(/^[1-9]\d{0,9}$/, 'ID 必须为正整数')
  .transform(Number)
  .refine((n) => Number.isSafeInteger(n) && n >= 1 && n <= PG_INT32_MAX, 'ID 超出范围')

export const positiveInt32Field = z
  .number()
  .int('必须为整数')
  .min(1, '必须为正整数')
  .max(PG_INT32_MAX, '数值超出范围')

export const csPlanIdParamSchema = z.object({ id: positiveInt32Param })
export const csEntitlementIdParamSchema = z.object({ id: positiveInt32Param })
export const csMerchantIdParamSchema = z.object({ merchantId: positiveInt32Param })
export const csOrderNoParamSchema = z.object({
  orderNo: z.string().regex(CS_ORDER_NO_REGEX, '购买单号格式不正确'),
})

export const csPlanTypeSchema = z.enum(['trial', 'paid'])
export const csPlanStatusSchema = z.enum(['active', 'inactive'])
export const csRolloutModeSchema = z.enum(['off', 'pilot', 'all'])
export const csAdjustmentReasonCategorySchema = z.enum([
  'outage_refund',
  'merchant_cancel',
  'billing_error',
  'goodwill_partial',
  'no_refund',
])

export const createPlanSchema = z
  .object({
    code: z.string().trim().regex(CS_PLAN_CODE_REGEX, '套餐编码须为 2-64 位小写字母、数字、下划线或短横线'),
    label: z.string().trim().min(1, '请填写套餐名称').max(80, '套餐名称过长'),
    planType: csPlanTypeSchema,
    durationDays: z.number().int().min(1).max(3650),
    includedReplies: z.number().int().min(1).max(1_000_000),
    pricePoints: z.number().int().min(0).max(100_000_000),
    sortOrder: z.number().int().min(-1000).max(1000).default(0),
    status: csPlanStatusSchema.default('active'),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.planType === 'trial' && val.pricePoints !== 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['pricePoints'], message: '免费试用套餐积分价格必须为 0' })
    }
    if (val.planType === 'paid' && val.pricePoints <= 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['pricePoints'], message: '付费套餐积分价格必须为正整数' })
    }
  })

export const updatePlanSchema = z
  .object({
    expectedVersion: positiveInt32Field.optional(),
    label: z.string().trim().min(1).max(80).optional(),
    durationDays: z.number().int().min(1).max(3650).optional(),
    includedReplies: z.number().int().min(1).max(1_000_000).optional(),
    pricePoints: z.number().int().min(0).max(100_000_000).optional(),
    sortOrder: z.number().int().min(-1000).max(1000).optional(),
    status: csPlanStatusSchema.optional(),
  })
  .strict()
  .refine(
    (val) =>
      val.label !== undefined
      || val.durationDays !== undefined
      || val.includedReplies !== undefined
      || val.pricePoints !== undefined
      || val.sortOrder !== undefined
      || val.status !== undefined,
    { message: '至少提供一项需要修改的套餐字段' },
  )

export const updateRolloutSchema = z
  .object({
    csPreSalesMode: csRolloutModeSchema.optional(),
    csTrialMode: csRolloutModeSchema.optional(),
    csPaidPurchaseMode: csRolloutModeSchema.optional(),
  })
  .strict()
  .refine(
    (val) =>
      val.csPreSalesMode !== undefined
      || val.csTrialMode !== undefined
      || val.csPaidPurchaseMode !== undefined,
    { message: '至少提供一项开放模式配置' },
  )

export const updateMerchantPilotSchema = z
  .object({
    pilot: z.boolean(),
  })
  .strict()

export const purchasePaidPlanSchema = z
  .object({
    planId: positiveInt32Field,
    expectedPricePoints: z.number().int().min(1).max(100_000_000),
    expectedPlanVersion: positiveInt32Field,
    confirmOverrideTrial: z.boolean().optional().default(false),
  })
  .strict()

export const claimTrialPlanSchema = z
  .object({
    planId: positiveInt32Field,
    expectedPlanVersion: positiveInt32Field,
  })
  .strict()

export const refundAdjustmentSchema = z
  .object({
    refundPoints: z.number().int('退款积分必须为整数').min(0, '退款积分不能为负数').max(100_000_000),
    revokeEntitlement: z.boolean(),
    reasonCategory: csAdjustmentReasonCategorySchema,
    reason: z.string().trim().min(2, '请填写调整原因').max(500, '调整原因不能超过 500 字'),
    outageEventId: z
      .string()
      .trim()
      .regex(CS_OUTAGE_EVENT_ID_REGEX, '停服事件编号格式不正确')
      .optional(),
  })
  .strict()

export const outageCompensationSchema = z
  .object({
    outageEventId: z.string().trim().regex(CS_OUTAGE_EVENT_ID_REGEX, '停服事件编号格式不正确'),
    bonusDays: z.number().int().min(0).max(365).default(0),
    bonusReplies: z.number().int().min(0).max(1_000_000).default(0),
    reason: z.string().trim().min(2, '请填写补偿原因').max(500, '补偿原因不能超过 500 字'),
  })
  .strict()
  .refine((val) => val.bonusDays > 0 || val.bonusReplies > 0, {
    message: '补偿天数或补偿有效回复额度至少须有一项大于 0',
  })

const pageQueryField = z.coerce.number().int().min(1).default(1)
const pageSizeQueryField = z.coerce.number().int().min(1).max(MAX_CONFIGURABLE_PAGE_SIZE).default(20)
const optionalMerchantIdQuery = z
  .union([
    z.literal('').transform(() => undefined),
    z.coerce.number().int().min(1).max(PG_INT32_MAX),
  ])
  .optional()
const optionalPositiveIntQuery = z
  .union([
    z.literal('').transform(() => undefined),
    z.coerce.number().int().min(1).max(PG_INT32_MAX),
  ])
  .optional()

export const listPlansQuerySchema = z.object({
  status: csPlanStatusSchema.optional(),
  planType: csPlanTypeSchema.optional(),
})

export const listOrdersQuerySchema = z.object({
  page: pageQueryField,
  pageSize: pageSizeQueryField,
  merchantId: optionalMerchantIdQuery,
  status: z.enum(['completed', 'refunded_partial', 'refunded_full']).optional(),
  planType: csPlanTypeSchema.optional(),
})

export const listMerchantOrdersQuerySchema = z.object({
  page: pageQueryField,
  pageSize: pageSizeQueryField,
  status: z.enum(['completed', 'refunded_partial', 'refunded_full']).optional(),
})

export const listEntitlementsQuerySchema = z.object({
  page: pageQueryField,
  pageSize: pageSizeQueryField,
  merchantId: optionalMerchantIdQuery,
  status: z.enum(['scheduled', 'active', 'expired', 'superseded_by_paid', 'revoked']).optional(),
  planType: csPlanTypeSchema.optional(),
})

export const listMerchantEntitlementsQuerySchema = z.object({
  page: pageQueryField,
  pageSize: pageSizeQueryField,
  status: z.enum(['scheduled', 'active', 'expired', 'superseded_by_paid', 'revoked']).optional(),
})

export const listQuotaLedgerQuerySchema = z.object({
  page: pageQueryField,
  pageSize: pageSizeQueryField,
  merchantId: optionalMerchantIdQuery,
  entitlementId: optionalPositiveIntQuery,
  kind: z.enum(['grant', 'ai_reply_consume', 'outage_grant', 'refund_revoke', 'expire_forfeit']).optional(),
})

export const listMerchantQuotaLedgerQuerySchema = z.object({
  page: pageQueryField,
  pageSize: pageSizeQueryField,
  entitlementId: optionalPositiveIntQuery,
  kind: z.enum(['grant', 'ai_reply_consume', 'outage_grant', 'refund_revoke', 'expire_forfeit']).optional(),
})

export const listAdminMerchantsQuerySchema = z.object({
  page: pageQueryField,
  pageSize: pageSizeQueryField,
  pilot: z.enum(['true', 'false']).optional(),
  search: z.string().trim().max(80).optional(),
})

export const adminObservabilityQuerySchema = z
  .object({
    days: z
      .union([z.literal('1'), z.literal('7'), z.literal('30'), z.literal(1), z.literal(7), z.literal(30)])
      .default(7)
      .transform((v) => Number(v) as 1 | 7 | 30),
    includeMaskedEmail: z
      .union([z.literal('true'), z.literal('false'), z.boolean()])
      .optional()
      .transform((v) => v === true || v === 'true'),
  })
  .strict()

export function parseIdempotencyKeyHeader(raw: string | undefined): string {
  const key = raw?.trim() ?? ''
  if (!key || key.length > 128 || /\s/.test(key) || !/^[\x21-\x7E]+$/.test(key)) {
    throw badRequest('缺少或无效的 Idempotency-Key 请求头（须为 1-128 位可见 ASCII 字符）')
  }
  return key
}

export function canonicalBillingHash(value: unknown): string {
  const sortDeep = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sortDeep)
    if (v !== null && typeof v === 'object') {
      return Object.fromEntries(
        Object.keys(v as Record<string, unknown>)
          .sort()
          .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
          .map((k) => [k, sortDeep((v as Record<string, unknown>)[k])]),
      )
    }
    return v
  }
  return createHash('sha256').update(JSON.stringify(sortDeep(value))).digest('hex')
}

export type CreatePlanInput = z.infer<typeof createPlanSchema>
export type UpdatePlanInput = z.infer<typeof updatePlanSchema>
export type UpdateRolloutInput = z.infer<typeof updateRolloutSchema>
export type PurchasePaidPlanInput = z.infer<typeof purchasePaidPlanSchema>
export type ClaimTrialPlanInput = z.infer<typeof claimTrialPlanSchema>
export type RefundAdjustmentInput = z.infer<typeof refundAdjustmentSchema>
export type OutageCompensationInput = z.infer<typeof outageCompensationSchema>
