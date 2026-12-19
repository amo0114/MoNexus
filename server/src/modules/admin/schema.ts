import { HTTP_INPUT_KEY_PATTERN } from '../../lib/httpFulfillment.js'
import { httpExternalInputKeysSchema } from '../fulfillment/http/schema.js'
import { z } from 'zod'
import { offsetDateTimeSchema } from '../../lib/schemaFormats.js'
import { markNotWritableFields } from '../../middlewares/validate.js'
import { isProtectedCsRolloutConfigKey, systemConfigKeys } from '../../lib/systemConfig.js'
import { businessRegistry } from '../../lib/businessRegistry.js'
import { MAX_CONFIGURABLE_PAGE_SIZE } from '../../lib/paginationPolicy.js'
import { normalizedEmailSchema } from '../../lib/email.js'
import { ORDER_STATUSES } from '../orders/statusPolicy.js'
import { inventoryImportPayloadSchema } from '../../lib/inventoryImport.js'
import { purchaseFormSchema } from '../../lib/purchaseForm.js'
import {
  productDescriptionSchema,
  productDeliveryModeSchema,
  productFixedContentTypeSchema,
  productIconSchema,
  productImageItemSchema,
  productImagesSchema,
  productNameSchema,
  productPriceSchema,
  MAX_PRODUCT_PRICE,
  productRichDescriptionSchema,
  productStockModeSchema,
  productTypeSchema,
  validateProductCommercialFields,
} from '../../lib/productCatalog/fieldSchemas.js'

// A typo-level guard on manual grants; larger moves go through several audited adjustments.
const MAX_ADMIN_POINT_ADJUSTMENT = 1_000_000

export const adjustPointsSchema = z.object({
  type: z.enum(['add', 'deduct']),
  amount: z.number().int().positive('调整数量必须为正整数').max(MAX_ADMIN_POINT_ADJUSTMENT, `单次调整不能超过 ${MAX_ADMIN_POINT_ADJUSTMENT} 积分`),
  reason: z.string().min(1, '请填写操作原因'),
  bucket: z.enum(['general', 'checkin']).default('general'),
  noExpiry: z.boolean().optional(),
})

export const adjustPointsIdempotencyKeySchema = z.string().trim().regex(/^[A-Za-z0-9._:-]{1,128}$/)

export const banUserSchema = z.object({
  reason: z.string().min(1, '请填写封禁原因'),
})

export const systemConfigKeyParamSchema = z.object({
  key: z.enum(systemConfigKeys).refine(
    (key) => !isProtectedCsRolloutConfigKey(key),
    '该客服开放模式开关受保护，禁止通过通用系统配置接口修改，请使用客服发布控制专用接口',
  ),
})

export const updateSystemConfigSchema = z.object({
  value: z.number().int('配置值必须是整数').min(0, '配置值必须是非负整数'),
})

// ---- SPEC-RAP-001 abuse operations ----

const abuseCaseRefSchema = z.string()
  .trim()
  .regex(/^[A-Z][A-Z0-9_]{1,15}-[0-9]{1,12}$/, 'caseRef 格式无效')

export const abuseOverviewQuerySchema = z.object({
  window: z.enum(['1h', '24h']).default('24h'),
}).strict()

export const listAbuseReferralsQuerySchema = z.object({
  state: z.enum(['legacy', 'pending_verification', 'qualified', 'quota_exhausted', 'voided']).optional(),
  q: z.string().trim().min(1).max(100).optional(),
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
}).strict()

export const listAbuseRewardsQuerySchema = z.object({
  state: z.enum(['pending_verification', 'held', 'granted', 'voided']).optional(),
  userId: z.coerce.number().int().positive().optional(),
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
}).strict()

export const setReferralSuspensionSchema = z.object({
  suspended: z.boolean(),
  caseRef: abuseCaseRefSchema,
}).strict()

export const voidAbuseRewardSchema = z.object({
  caseRef: abuseCaseRefSchema,
}).strict()

export type AbuseOverviewQuery = z.infer<typeof abuseOverviewQuerySchema>
export type ListAbuseReferralsQuery = z.infer<typeof listAbuseReferralsQuerySchema>
export type ListAbuseRewardsQuery = z.infer<typeof listAbuseRewardsQuerySchema>

/**
 * B_CAT (SPEC-CATALOG-OPS-001 §7.4): on create, exactly one of `categoryId`
 * or legacy `type` must be supplied. Both together are rejected; neither is
 * rejected. The resolver never sees an ambiguous input.
 */
function assertExactlyOneCategoryInput(
  data: { categoryId?: number; type?: string },
  ctx: z.RefinementCtx,
) {
  const hasCategoryId = data.categoryId != null
  const hasType = data.type != null
  if (hasCategoryId && hasType) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['type'],
      message: '不能同时指定 categoryId 与商品类型',
    })
    return
  }
  if (!hasCategoryId && !hasType) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['categoryId'],
      message: '必须提供 categoryId 或商品类型',
    })
  }
}

const adminProductFieldsSchema = z.object({
  name: productNameSchema,
  description: productDescriptionSchema.optional(),
  richDescription: productRichDescriptionSchema.optional(),
  // B_CAT (SPEC-CATALOG-OPS-001 §7.4): legacy `type` is a compatibility input;
  // new writes should use `categoryId` (exactly one of the two is required on
  // create, enforced by assertExactlyOneCategoryInput).
  type: productTypeSchema.optional(),
  icon: productIconSchema,
  imageUrl: productImageItemSchema.optional(),
  images: productImagesSchema.optional(),
  price: productPriceSchema,
  originalPrice: productPriceSchema.optional(),
  isHot: z.boolean().default(false),
  deliveryMode: productDeliveryModeSchema,
  stockMode: productStockModeSchema.optional(),
  stock: z.number().int().min(0).max(1_000_000).optional(),
  fixedContent: z.string().trim().min(1).max(5000).optional(),
  fixedContentType: productFixedContentTypeSchema.optional(),
  // External provider on the default Offer (platform self-operated products);
  // the id must be registered (checked in the service).
  externalIntegration: z.string().trim().regex(/^[A-Za-z][A-Za-z0-9_]{1,31}$/).toLowerCase().nullable().optional(),
  externalSku: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9]+(?:[-_][a-zA-Z0-9]+)*$/, 'externalSku 格式无效')
    .nullable()
    .optional(),
})

const adminDraftProductFieldsSchema = adminProductFieldsSchema.omit({
  isHot: true,
  stock: true,
})

// SPEC-MERCH-001 AC-MERCH-001 / CHK-HOT-001：isHot 是只读受控字段——客户端传了
// 稳定 400 FIELD_NOT_WRITABLE，绝不落库、不进 DTO。
export const createProductSchema = markNotWritableFields(
  adminDraftProductFieldsSchema.extend({
    icon: productIconSchema.default('package'),
    deliveryMode: productDeliveryModeSchema.default('instant_inventory'),
    // B_CAT (D-CAT-09): explicit categoryId for new writes.
    categoryId: z.number().int().positive().optional(),
  })
    .strict()
    .superRefine(validateProductCommercialFields)
    .superRefine(assertExactlyOneCategoryInput),
  ['isHot'],
)

export type CreateProductInput = z.infer<typeof createProductSchema>

export const updateProductSchema = markNotWritableFields(
  adminDraftProductFieldsSchema.partial().omit({
    externalIntegration: true,
    externalSku: true,
  }).extend({
    // update permits explicit clearing before changing away from instant_fixed.
    fixedContent: z.string().trim().min(1).max(5000).nullable().optional(),
    // `null` is an intentional request to remove the strikethrough price.
    originalPrice: productPriceSchema.nullable().optional(),
    imageUrl: productImageItemSchema.nullable().optional(),
    categoryId: z.number().int().positive().optional(),
    purchaseForm: purchaseFormSchema.optional(),
  }).strict().superRefine(validateProductCommercialFields),
  ['isHot', 'externalIntegration', 'externalSku'],
)
export type UpdateProductInput = z.infer<typeof updateProductSchema>

export const listAdminProductsQuerySchema = z
  .object({
    page: z.coerce.number().int().positive().default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    archived: z.enum(['exclude', 'only', 'all']).default('exclude'),
    status: z.enum(['draft', 'active', 'inactive']).optional(),
    q: z.string().trim().min(1).max(100).optional(),
    guestReview: z.enum(['pending']).optional(),
  })
  .strict()
export type ListAdminProductsQuery = z.infer<typeof listAdminProductsQuerySchema>

export const archiveProductSchema = z.object({
  reason: z.string().trim().min(1).max(200).optional(),
}).strict()

const trimmedCodePointString = (max: number) =>
  z.string().trim().min(1).refine(value => [...value].length <= max, { message: `长度不能超过 ${max} 个字符` })

export const adminOfferPatchSchema = z.object({
  name: trimmedCodePointString(50).optional(),
  price: productPriceSchema.optional(),
  originalPrice: productPriceSchema.nullable().optional(),
  validityDays: z.number().int().min(1).max(3650).nullable().optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
  attributes: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])).optional(),
  expectedCheckoutVersion: z.string().min(1).max(64).optional(),
  externalInputKeys: httpExternalInputKeysSchema.optional(),
  deliveryMode: z.enum(['instant_inventory', 'instant_fixed', 'manual_service']).optional(),
  stockMode: productStockModeSchema.optional(),
  fixedContentType: z.enum(['text', 'url', 'file']).optional(),
  fixedContent: trimmedCodePointString(5000).nullable().optional(),
  fixedFileId: z.number().int().positive().nullable().optional(),
  fixedStructuredContent: z.unknown().nullable().optional(),
}).strict()

// FakaBridge admin (requireAdmin only): set Xboard capacity_limit; null = unlimited.
export const setFakaCapacitySchema = z.object({
  offerId: z.number().int().positive().optional(),
  capacityLimit: z.number().int().min(0).max(1_000_000).nullable(),
}).strict()

export type SetFakaCapacityInput = z.infer<typeof setFakaCapacitySchema>

/** Align with Xboard period keys (half_yearly) and named SKUs (aster-basic-monthly). */
const fakaSkuSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9]+(?:[-_][a-zA-Z0-9]+)*$/, 'externalSku 格式无效')

export const rebindOfferSkuSchema = z.object({
  sku: fakaSkuSchema,
  sourceHash: z.string().regex(/^[0-9a-f]{64}$/, 'sourceHash 格式无效').optional(),
}).strict()

export const fakaSyncActionSchema = z.object({
  type: z.enum(['add_missing', 'archive_removed', 'keep_local', 'restore_product', 'update_sku', 'apply_price']),
  period: z.string().trim().min(1).max(32).optional(),
  offerId: z.number().int().positive().optional(),
  sku: fakaSkuSchema.optional(),
  pricePoints: z.number().int().positive().max(MAX_PRODUCT_PRICE).optional(),
  offerName: z.string().trim().min(1).max(50).optional(),
  validityDays: z.number().int().min(1).max(3650).nullable().optional(),
}).strict()

export const confirmFakaSyncSchema = z.object({
  sourceHash: z.string().regex(/^[0-9a-f]{64}$/, 'sourceHash 格式无效'),
  actions: z.array(fakaSyncActionSchema).max(40).optional(),
}).strict()

const fakaPeriodOfferSchema = z.object({
  period: z.string().trim().min(1).max(32),
  sku: fakaSkuSchema.optional(),
  offerName: z.string().trim().min(1).max(50).optional(),
  // 与 productPriceSchema 对齐：传奇/高价年付可达数千万积分
  pricePoints: z.number().int().positive().max(MAX_PRODUCT_PRICE),
  /** 订阅有效期天数；null/省略 = 按 period 默认映射或永久 */
  validityDays: z.number().int().min(1).max(3650).nullable().optional(),
}).strict()

const fakaCoverChoiceSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('uploaded'),
    // SPEC-CMI-UX-001 §5.3: objectKey is the trust anchor — never a URL.
    objectKey: z.string().trim().min(1).max(512),
  }).strict(),
  z.object({ mode: z.literal('category_default') }).strict(),
])

const fakaImportRequestFields = {
  planId: z.number().int().positive(),
  productName: z.string().trim().min(1).max(100).optional(),
  categoryId: z.number().int().positive(),
  cover: fakaCoverChoiceSchema,
  /** 多规格（推荐） */
  offers: z.array(fakaPeriodOfferSchema).min(1).max(12).optional(),
  /** 单规格兼容字段 */
  period: z.string().trim().min(1).max(32).optional(),
  sku: fakaSkuSchema.optional(),
  offerName: z.string().trim().min(1).max(50).optional(),
  pricePoints: z.number().int().positive().max(MAX_PRODUCT_PRICE).optional(),
} as const

function requireFakaOffers(
  val: { offers?: unknown[]; period?: string; pricePoints?: number },
  ctx: z.RefinementCtx,
) {
    if (val.offers && val.offers.length > 0) return
    if (!val.period || val.pricePoints == null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '请提供 offers 多规格，或 period + pricePoints 单规格',
      })
    }
}

/** Preview is mandatory and side-effect free. New writes use categoryId only. */
export const previewFakaPlanSchema = z.object(fakaImportRequestFields).strict().superRefine(requireFakaOffers)

/** Confirm repeats the complete request and binds it to the preview sourceHash. */
export const importFakaPlanSchema = z.object({
  ...fakaImportRequestFields,
  sourceHash: z.string().regex(/^[0-9a-f]{64}$/, 'sourceHash 格式无效'),
}).strict().superRefine(requireFakaOffers)

export type ImportFakaPlanInput = z.infer<typeof importFakaPlanSchema>
export type PreviewFakaPlanInput = z.infer<typeof previewFakaPlanSchema>

/** 给已有 Faka 商品追加周期规格（仍为一商品多规格） */
export const addFakaOffersSchema = z.object({
  offers: z.array(fakaPeriodOfferSchema).min(1).max(12),
}).strict()

export type AddFakaOffersInput = z.infer<typeof addFakaOffersSchema>

// P4a F2：管理端导入可指定规格；缺省落到默认 Offer，默认非即时库存时
// 回退到唯一的即时库存规格（多个则要求显式指定）。
export const importInventorySchema = z.intersection(
  inventoryImportPayloadSchema,
  z.object({ offerId: z.number().int().positive().optional() })
)

// T-CAT-BE-004（D-CAT-13/15）：admin preview 与 merchant 共用领域分析器；
// 新 Offer-first 路径把 offerId 放进 URL，body 不再携带。
export const previewInventorySchema = importInventorySchema
export const previewOfferInventorySchema = inventoryImportPayloadSchema
export const importOfferInventorySchema = inventoryImportPayloadSchema

// 平台自营非即时 limited 规格的名额调整；与商家端同一约束。
export const adjustOfferCapacitySchema = z.object({
  delta: z.number().int('调整数量必须是整数').min(-1_000_000).max(1_000_000)
    .refine(value => value !== 0, '调整数量不能为 0'),
  reason: z.string().trim().min(1, '请填写调整原因').max(500),
}).strict()

// P5：吊销交付文件。
export const revokeDeliveryFileSchema = z.object({
  reason: z.string().trim().max(500).optional(),
}).strict()

export const listUsersQuerySchema = z.object({
  accountStatus: z.enum(['active','banned']).optional(),
  role: z.enum(['user','merchant','admin']).optional(),
  merchantStatus: z.enum(['pending','active','rejected','suspended']).optional(),
  emailVerified: z.enum(['true','false']).transform(v=>v==='true').optional(),
  registeredFrom: offsetDateTimeSchema.optional(), registeredTo: offsetDateTimeSchema.optional(),
  lastLoginFrom: offsetDateTimeSchema.optional(), lastLoginTo: offsetDateTimeSchema.optional(),
  sort: z.enum(['createdAt','lastLoginAt','orderCount','netSpentPoints']).optional(), direction: z.enum(['asc','desc']).optional(),
  q: z.string().trim().min(1).max(100).optional(),
  page: z.coerce.number().int().positive('page 必须是正整数').optional(),
  pageSize: z.coerce.number().int().positive('pageSize 必须是正整数')
    .max(MAX_CONFIGURABLE_PAGE_SIZE, 'pageSize 超出最大分页限制')
    .optional(),
}).strict()

export type ListUsersQuery = z.infer<typeof listUsersQuerySchema>

import {
  isValidCalendarDate,
  parseAndValidateStrictDate,
  parseAndValidateStrictRefundDate,
} from '../../lib/queryDate.js'

export { isValidCalendarDate, parseAndValidateStrictDate, parseAndValidateStrictRefundDate }

export const POINT_LOG_TYPES = [
  'in',
  'out',
  'hold',
  'release',
  'refund',
  'expire',
  'sandbox_in',
  'settlement_in',
] as const

export type PointLogType = (typeof POINT_LOG_TYPES)[number]

export const pointLogDateSchema = z.string().trim().superRefine((val, ctx) => {
  const result = parseAndValidateStrictRefundDate(val)
  if (!result.valid) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: result.error || '无效日期格式' })
  }
})

export const listPointLogsQuerySchema = z
  .object({
    page: z.coerce.number().int().positive('page 必须是正整数').default(1),
    pageSize: z.coerce.number().int().min(1).max(100, 'pageSize 超出最大限制 (100)').default(20),
    userId: z.coerce.number().int().positive('userId 必须是正整数').optional(),
    email: normalizedEmailSchema.optional(),
    type: z.enum(POINT_LOG_TYPES).optional(),
    bucket: z.enum(['general', 'checkin', 'mixed']).optional(),
    from: pointLogDateSchema.optional(),
    to: pointLogDateSchema.optional(),
  })
  .strict()
  .refine(
    (data) => {
      if (data.from && data.to) {
        const fromResult = parseAndValidateStrictRefundDate(data.from)
        const toResult = parseAndValidateStrictRefundDate(data.to)
        if (fromResult.valid && toResult.valid && fromResult.date && toResult.date) {
          return fromResult.date.getTime() <= toResult.date.getTime()
        }
      }
      return true
    },
    { message: 'from 不能晚于 to', path: ['to'] },
  )

export type ListPointLogsQuery = z.infer<typeof listPointLogsQuerySchema>

export const calendarDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '必须是 YYYY-MM-DD 格式')
  .refine(isValidCalendarDate, '必须是有效的公历日期')

export const listOrdersQuerySchema = z
  .object({
    fulfillmentReview: z.enum(['true', 'false']).transform(value => value === 'true').optional(),
    status: z.enum(ORDER_STATUSES).optional(),
    q: z.string().trim().min(1).max(100).optional(),
    page: z.coerce.number().int().positive('page 必须是正整数').optional(),
    pageSize: z.coerce.number().int().positive('pageSize 必须是正整数')
      .max(MAX_CONFIGURABLE_PAGE_SIZE, 'pageSize 超出最大分页限制')
      .optional(),
    fromDate: calendarDateSchema.optional(),
    toDate: calendarDateSchema.optional(),
  })
  .strict()
  .refine(
    (data) => {
      if (data.fromDate && data.toDate) {
        return data.fromDate <= data.toDate
      }
      return true
    },
    {
      message: 'fromDate 不能晚于 toDate',
      path: ['toDate'],
    },
  )

export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>

export const fulfillmentReviewSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('retry') }).strict(),
  z.object({ action: z.literal('confirm_cancelled'), evidence: z.string().trim().min(20).max(1000) }).strict(),
  z.object({
    action: z.literal('confirm_delivered'),
    evidence: z.string().trim().min(20).max(1000).regex(/^[^\u0000]+$/),
    deliveryContent: z.string().trim().min(1).max(5000).regex(/^[^\u0000]+$/).optional(),
    structuredContent: z.object({
      values: z.record(z.string().regex(HTTP_INPUT_KEY_PATTERN), z.string().min(1).max(2000).regex(/^[^\r\n\u0000]+$/)),
    }).strict().optional(),
  }).strict(),
]).superRefine((input, ctx) => {
  if (input.action === 'confirm_delivered' && Boolean(input.deliveryContent) === Boolean(input.structuredContent)) {
    ctx.addIssue({ code: 'custom', message: '须提供一种交付正文' })
  }
})
export type FulfillmentReviewInput = z.infer<typeof fulfillmentReviewSchema>

export const auditDateSchema = z.string().trim().superRefine((val, ctx) => {
  const result = parseAndValidateStrictDate(val)
  if (!result.valid) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: result.error || '无效日期格式' })
  }
})

export const listAdminAuditQuerySchema = z
  .object({
    page: z.coerce.number().int().positive().default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    adminId: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    action: z.string().trim().min(1).max(128).optional(),
    targetType: z.string().trim().min(1).max(64).optional(),
    fromDate: auditDateSchema.optional(),
    toDate: auditDateSchema.optional(),
  })
  .strict()
  .refine(
    (data) => {
      if (data.fromDate && data.toDate) {
        const fromResult = parseAndValidateStrictDate(data.fromDate)
        const toResult = parseAndValidateStrictDate(data.toDate)
        if (fromResult.valid && toResult.valid && fromResult.date && toResult.date) {
          const fromTime = fromResult.date.getTime()
          const toEndTime = toResult.isDateOnly
            ? toResult.date.getTime() + 24 * 60 * 60 * 1000 - 1
            : toResult.date.getTime()
          return fromTime <= toEndTime
        }
      }
      return true
    },
    {
      message: 'fromDate 不能晚于 toDate',
      path: ['toDate'],
    },
  )

export type ListAdminAuditQuery = z.infer<typeof listAdminAuditQuerySchema>

export const listMerchantsQuerySchema = z.object({
  status: z.enum(['pending', 'active', 'suspended', 'rejected']).optional(),
  q: z.string().optional(),
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
})

export const reviewMerchantSchema = z.object({
  reason: z
    .string({ error: issue => issue.input === undefined ? '拒绝理由不能为空' : undefined })
    .trim()
    .min(2, '拒绝理由至少 2 个字符')
    .max(500, '拒绝理由最多 500 个字符'),
})

export const updateCommissionSchema = z.object({
  commissionRate: z.number().min(0).max(1),
})

export const merchantAgentPilotSchema = z.object({ enabled: z.boolean() }).strict()

export const listSettlementsQuerySchema = z.object({
  status: z.enum(['pending', 'settled', 'holding', 'voided']).optional(),
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
})

export const batchSettleSchema = z.object({
  settlementIds: z.array(z.number().int().positive()).min(1, '至少选择一条结算记录').max(100, '单批最多结算 100 笔'),
  // Optional for older clients; only an explicit key makes a retry replay the batch.
  requestKey: z.string().trim().min(8).max(100).optional(),
})

export const previewSettlementsSchema = z.object({
  settlementIds: z.array(z.number().int().positive()).min(1, '至少选择一条结算记录').max(100, '单批最多结算 100 笔'),
})

export const listSettlementBatchesQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
})

export const listRecoveryCasesQuerySchema = z.object({
  merchantId: z.coerce.number().int().positive().optional(),
  status: z.enum(['open', 'closed']).optional(),
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
})

export const createAfterSalesSchema = z.object({
  reason: z.string().trim().min(1).max(500),
  evidence: z.string().trim().max(1000).optional(),
}).strict()

export const decideAfterSalesSchema = z.object({
  note: z.string().trim().max(500).optional(),
}).strict()

export const rejectAfterSalesSchema = z.object({
  note: z.string().trim().min(1).max(500),
}).strict()

export const merchantRecoveryActionSchema = z.object({
  kind: z.enum(['wallet_clawback', 'offline_received', 'waived']),
  amount: z.number().int().positive().max(2_000_000_000),
  requestKey: z.string().trim().min(8).max(100),
  evidence: z.string().trim().max(1000).optional(),
  note: z.string().trim().max(500).optional(),
}).strict()

export const listFakaTasksQuerySchema = z.object({
  status: z
    .enum(['pending', 'succeeded', 'failed', 'cancelled', 'needs_reconcile'])
    .optional(),
  revokeStatus: z
    .enum(['pending', 'succeeded', 'failed', 'skipped'])
    .optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
})
export type ListFakaTasksQuery = z.infer<typeof listFakaTasksQuerySchema>

export const resolveOrderSchema = z.object({
  // continue：人工服务单回到履约中并重算履约期限
  result: z.enum(['refund', 'close', 'continue']),
  note: z.string().trim().max(1000).optional(),
}).strict()

export type ResolveOrderInput = z.infer<typeof resolveOrderSchema>

// ---- P5.5 T1：交付文件治理 ----

export const listDeliveryFilesQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().min(1)
    .max(businessRegistry.pagination.maxPageSize, 'pageSize 超出最大分页限制')
    .default(businessRegistry.pagination.defaultPageSize),
  merchantId: z.coerce.number().int().positive().optional(),
  status: z.enum(['active', 'revoked', 'deleted']).optional(),
  // 模糊匹配（不区分大小写）；上限对齐上传时的文件名长度约束。
  fileName: z.string().trim().min(1).max(200).optional(),
}).strict()

export type ListDeliveryFilesQuery = z.infer<typeof listDeliveryFilesQuerySchema>

export const listFileGrantsQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().min(1)
    .max(businessRegistry.pagination.maxPageSize, 'pageSize 超出最大分页限制')
    .default(businessRegistry.pagination.defaultPageSize),
}).strict()

export type ListFileGrantsQuery = z.infer<typeof listFileGrantsQuerySchema>

// ---- P5.5 T2：全平台热销规格报表 ----

export const offerReportQuerySchema = z.object({
  range: z.enum(['7d', '30d', '90d']).default('30d'),
}).strict()

export type OfferReportQuery = z.infer<typeof offerReportQuerySchema>

// ---- SPEC-OPS-REGMAIL-001：邮件投递测试 ----

// strict：多余字段一律拒绝，避免调用方以为能通过 body 定制主题/正文——
// 测试邮件内容是固定的（MAIL-04）。
export const mailDeliveryTestSchema = z.object({
  email: normalizedEmailSchema,
}).strict()

export type MailDeliveryTestInput = z.infer<typeof mailDeliveryTestSchema>
