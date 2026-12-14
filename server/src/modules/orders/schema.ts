import { z } from 'zod'
import { extensionInputSchema } from '../../extension-contracts/fulfillmentInput.js'
import { FULFILLMENT_MODES, ORDER_STATUSES, ORDER_STATUS_ACTOR_ROLES, normalizeOrderStatus } from './statusPolicy.js'

export const fulfillmentModeSchema = z.enum(FULFILLMENT_MODES)
export const fulfillmentOrderStatusSchema = z.enum(ORDER_STATUSES)
export const orderStatusActorRoleSchema = z.enum(ORDER_STATUS_ACTOR_ROLES)

export const createOrderSchema = z.object({
  productId: z.number().int().positive(),
  // 购买的规格（P4a）。可选：单 SKU 商品由服务端解析为唯一 active Offer。
  offerId: z.number().int().positive().optional(),
  xboardAccountLinkId: z.guid().optional(),
  expectedXboardTargetVersion: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  // Provider-specific purchase input; the Offer's own provider validates it.
  extensionInput: extensionInputSchema.optional(),
  // 结算确认：客户端从结算预览拿到的价格。与服务端当前价不一致时返回
  // 409 PRICE_CHANGED。可选是为兼容旧客户端，前端更新后始终携带。
  expectedPrice: z.number().int().positive().optional(),
  // P4b：结算预览返回的 Offer 结算版本；配置变化 → 409 CHECKOUT_CHANGED。
  expectedCheckoutVersion: z.string().min(1).max(64).optional(),
  expectedHttpFulfillmentRevisionId: z.guid().optional(),
  // 购买前表单答案：具体校验（必填/选项合法/长度）在事务内按商品当前定义执行。
  formAnswers: z.record(z.string(), z.string().max(500)).optional(),
  // 结算预览返回的表单版本摘要；不一致返回 409 CHECKOUT_CHANGED。
  expectedPurchaseFormVersion: z.string().max(32).optional(),
  // 高风险二次验证：触发阈值时必须携带登录密码。凭证不是订单内容——
  // 不进幂等指纹，禁止出现在任何日志/审计/序列化输出（logger 已 redact）。
  verificationPassword: z.string().min(1).max(128).optional(),
  // P6a：手动续费——被续费的原订单 id。事务内校验同买家/同规格/订阅交付，
  // 失败返回 400 RENEW_INVALID。
  renewalOfOrderId: z.number().int().positive().optional(),
  // SPEC-LEGAL-001：协议确认 { document: version }（来自结算预览的
  // legalRequirement）。强制模式下缺失 → 400 LEGAL_AGREEMENT_REQUIRED，
  // 版本落后 → 409 LEGAL_AGREEMENT_STALE（同 PRICE_CHANGED 的重确认语义）。
  agreementVersions: z.record(
    z.string().trim().min(1).max(64),
    z.string().trim().min(1).max(32),
  ).refine(value => Object.keys(value).length <= 8, '协议确认条目过多').optional(),
  // SPEC-VALUE-POLICY-P1-001：结算预览返回的价值政策 ID。
  // off 容忍并忽略；shadow 可选但提供则必须匹配；enforce 必填。
  expectedValuePolicyId: z.string().trim().min(1).max(64).optional(),
  expectedProductContentVersion: z.number().int().positive().optional(),
  expectedAssuranceGrantId: z.number().int().positive().nullable().optional(),
  // 双余额签到抵扣确认：防止配置下调或跨零点过期导致静默多扣通用积分（409 CHECKOUT_CHANGED）。
  useCheckinPoints: z.boolean().optional(),
  expectedCheckinCapBps: z.number().int().min(0).max(10_000).optional(),
  expectedGeneralPointsUsed: z.number().int().min(0).optional(),
}).superRefine((value, ctx) => {
  if (Boolean(value.xboardAccountLinkId) !== Boolean(value.expectedXboardTargetVersion)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: '请选择并确认套餐账号' })
  }
  const hasVersion = value.expectedProductContentVersion != null
  const hasGrant = Object.prototype.hasOwnProperty.call(value, 'expectedAssuranceGrantId')
  if (hasVersion !== hasGrant) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'expectedProductContentVersion 与 expectedAssuranceGrantId 必须同时提供',
    })
  }
})

// Idempotency-Key 请求头：限定 UUID，避免任意字符串占用唯一索引空间。
export const idempotencyKeySchema = z.guid()

export const transitionOrderStatusSchema = z.object({
  toStatus: fulfillmentOrderStatusSchema,
  actorRole: orderStatusActorRoleSchema,
  publicNote: z.string().trim().max(1000).optional(),
  internalNote: z.string().trim().max(2000).optional(),
  deliveryContent: z.string().trim().max(5000).optional(),
})

const orderStatusFilterSchema = z.union([
  fulfillmentOrderStatusSchema,
  z.literal('completed'),
]).transform(status => normalizeOrderStatus(status))

export const listOrdersQuerySchema = z.object({
  status: orderStatusFilterSchema.optional(),
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
})

export const pagedOrdersQuerySchema = listOrdersQuerySchema.omit({ status: true }).extend({
  tab: z.enum(['all', 'active', 'delivered', 'done', 'pendingReview']).default('all'),
  q: z.string().trim().max(200).default(''),
})
export type PagedOrdersQuery = z.infer<typeof pagedOrdersQuerySchema>
