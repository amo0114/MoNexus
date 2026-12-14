import api from './client'
import { UserOrderListItem, UserOrderDetail } from '../types/order'
import type { FulfillmentInput } from '../types/order'
import type { PurchaseFormField } from '../types/merchant'
import type { LegalRequirement } from './legal'

export interface HttpFulfillmentDisclosure {
  providerId: string
  label: string
  revisionId: string
  forwardedFields: Array<{ key: string; label: string }>
}

export interface CheckoutPreview {
  productId: number
  productName: string
  /** 本次报价对应的规格(P4a);单 SKU 为默认 Offer。 */
  offerId: number
  offerName: string
  price: number
  deliveryMode: string
  chargeType: 'debit' | 'hold'
  balanceBefore: number
  balanceAfter: number
  sufficient: boolean
  /** Dual-bucket checkout breakdown (additive; absent on older backends). */
  useCheckinPoints?: boolean
  checkinCapBps?: number
  maxCheckinDeductible?: number
  checkinPointsUsed?: number
  generalPointsUsed?: number
  generalBalanceBefore?: number
  checkinBalanceBefore?: number
  generalBalanceAfter?: number
  checkinBalanceAfter?: number
  generalShortfall?: number
  expiringSoonCheckinPoints?: number
  nextCheckinExpiresAt?: string | null
  purchasable: boolean
  unpurchasableReason?: string
  purchaseForm: PurchaseFormField[]
  purchaseFormVersion: string
  /** P4b：Offer 结算版本(价格/履约方式/固定内容/交付模板摘要);下单携带。 */
  checkoutVersion: string
  // 高风险二次验证：true 时弹窗渲染登录密码输入框（服务端下单时重新裁决）
  requiresVerification: boolean
  /** P7b：本规格是否走自动开通。true 时结算弹窗明示表单答案将外发到商家 webhook。与 Faka 路径互斥。 */
  autoProvision: boolean
  /** Fulfillment provider id (selects the purchase extension); null = none. */
  fulfillmentProvider?: string | null
  httpFulfillment?: HttpFulfillmentDisclosure
  /** SPEC-LEGAL-001：下单必须确认的协议版本（法律页面关闭 = null，隐藏勾选区）。 */
  legalRequirement?: LegalRequirement | null
  /** 商品内容版本；下单必须携带 expectedProductContentVersion。 */
  productContentVersion: number
  /** 当前生效的保障授予 id；无保障为 null。下单必须携带 expectedAssuranceGrantId。 */
  assuranceGrantId: number | null
  /** Provider-specific preview fields (see src/extensions/*). */
  [providerField: string]: unknown
}

export async function getCheckoutPreview(
  productId: number,
  offerId?: number,
  /** Provider-specific query from the purchase extension (e.g. selected account). */
  extensionQuery: Record<string, string> = {},
): Promise<CheckoutPreview> {
  // Keep the existing Xboard query/return-link contract; all other provider
  // fields use one bounded envelope instead of overriding core query fields.
  const { xboardAccountLinkId, useCheckinPoints, ...extensionInput } = extensionQuery
  const { data } = await api.get('/checkout/preview', {
    params: {
      productId,
      ...(offerId != null ? { offerId } : {}),
      ...(xboardAccountLinkId ? { xboardAccountLinkId } : {}),
      ...(useCheckinPoints !== undefined ? { useCheckinPoints } : {}),
      ...(Object.keys(extensionInput).length ? { extensionInput: JSON.stringify(extensionInput) } : {}),
    },
  })
  return data
}

export interface CreateOrderResult {
  orderId: number
  productName: string
  price: number
  status: string
  deliveryMode: string
  deliveryContent?: string
  deliveryContentType?: string
  /** P4b：结构化交付快照;成功弹窗据此字段化展示。 */
  deliveryStructuredContent?: import('../types/merchant').StructuredDeliveryContent
  /** P5：文件交付元数据;下载走 issueOrderFileDownloadUrl,响应里没有直链。 */
  deliveryFile?: { fileName: string; size: number }
  balanceAfter: number
  generalBalanceAfter?: number
  checkinBalanceAfter?: number
  checkinCapBpsSnapshot?: number
  checkinPointsUsed?: number
  generalPointsUsed?: number
  merchantId: number | null
  merchantName: string | null
  idempotentReplay?: boolean
  /** FakaBridge 等外部开通：下单成功但发货异步进行中。 */
  provisionPending?: boolean
}

export async function createOrder(
  productId: number,
  options: {
    expectedPrice: number
    idempotencyKey: string
    offerId?: number
    /** Provider-specific request fields from the purchase extension; the server validates them. */
    orderInput?: FulfillmentInput
    formAnswers?: Record<string, string>
    expectedPurchaseFormVersion?: string
    /** P4b：预览返回的 Offer 结算版本;配置变化 → 409 CHECKOUT_CHANGED。 */
    expectedCheckoutVersion?: string
    expectedHttpFulfillmentRevisionId?: string
    /** 预览返回的商品内容版本；须与 expectedAssuranceGrantId 同时携带。 */
    expectedProductContentVersion: number
    /** 预览返回的保障授予 id；无保障为 null。须与 expectedProductContentVersion 同时携带。 */
    expectedAssuranceGrantId: number | null
    verificationPassword?: string
    /** P6a：续费下单时关联的原订单;服务端校验合法性并顺延到期时间。 */
    renewalOfOrderId?: number
    /** SPEC-LEGAL-001：协议确认 { document: version }，来自预览的 legalRequirement。 */
    agreementVersions?: Record<string, string>
    /** Dual-bucket checkout options & anti-silent-overcharge guards from preview. */
    useCheckinPoints?: boolean
    expectedCheckinCapBps?: number
    expectedGeneralPointsUsed?: number
  }
): Promise<CreateOrderResult> {
  const { xboardAccountLinkId, expectedXboardTargetVersion, ...extensionInput } = options.orderInput ?? {}
  const { data } = await api.post(
    '/orders',
    {
      productId,
      ...(xboardAccountLinkId != null ? { xboardAccountLinkId } : {}),
      ...(expectedXboardTargetVersion != null ? { expectedXboardTargetVersion } : {}),
      ...(Object.keys(extensionInput).length ? { extensionInput } : {}),
      ...(options.offerId != null ? { offerId: options.offerId } : {}),
      expectedPrice: options.expectedPrice,
      ...(options.expectedPurchaseFormVersion
        ? { expectedPurchaseFormVersion: options.expectedPurchaseFormVersion }
        : {}),
      ...(options.expectedCheckoutVersion
        ? { expectedCheckoutVersion: options.expectedCheckoutVersion }
        : {}),
      ...(options.expectedHttpFulfillmentRevisionId !== undefined
        ? { expectedHttpFulfillmentRevisionId: options.expectedHttpFulfillmentRevisionId }
        : {}),
      expectedProductContentVersion: options.expectedProductContentVersion,
      expectedAssuranceGrantId: options.expectedAssuranceGrantId,
      ...(options.formAnswers && Object.keys(options.formAnswers).length > 0
        ? { formAnswers: options.formAnswers }
        : {}),
      ...(options.verificationPassword ? { verificationPassword: options.verificationPassword } : {}),
      ...(options.renewalOfOrderId != null ? { renewalOfOrderId: options.renewalOfOrderId } : {}),
      ...(options.agreementVersions ? { agreementVersions: options.agreementVersions } : {}),
      ...(options.useCheckinPoints !== undefined ? { useCheckinPoints: options.useCheckinPoints } : {}),
      ...(options.expectedCheckinCapBps !== undefined
        ? { expectedCheckinCapBps: options.expectedCheckinCapBps }
        : {}),
      ...(options.expectedGeneralPointsUsed !== undefined
        ? { expectedGeneralPointsUsed: options.expectedGeneralPointsUsed }
        : {}),
    },
    { headers: { 'Idempotency-Key': options.idempotencyKey } }
  )
  return data
}

export async function getOrders(params?: { page?: number; pageSize?: number; status?: string }): Promise<UserOrderListItem[]> {
  const { data } = await api.get<UserOrderListItem[]>('/orders', { params })
  return data
}

/** PR-3：买家「进行中」订单权威计数（顶栏/底栏红点角标），与列表分页解耦。 */
export async function getOrderAttentionCount(): Promise<number> {
  const { data } = await api.get<{ count: number }>('/orders/attention-count')
  return data.count
}

export async function getOrderDetail(id: number): Promise<UserOrderDetail> {
  const { data } = await api.get<UserOrderDetail>(`/orders/${id}`)
  return data
}

/** P5：受控文件下载发放。每次点击都重新请求;签名 URL 不落地任何状态。 */
export interface FileDownloadGrant {
  url: string
  expiresAt: string
  fileName: string
  size: number
}

export async function issueOrderFileDownloadUrl(orderId: number): Promise<FileDownloadGrant> {
  const { data } = await api.post(`/orders/${orderId}/files/download-url`)
  return data
}

/** P6a：续费预检返回(同买家/订阅单/offer 仍在售时 200)。 */
export interface RenewPrecheck {
  productId: number
  offerId: number
  offerName: string
  price: number
  validityDays: number | null
  currentExpiresAt: string | null
}

/**
 * P6a：续费预检。400 code RENEW_NOT_SUBSCRIPTION（非订阅单）/
 * RENEW_OFFER_UNAVAILABLE（规格已下架）。通过后前端走标准结算并携带
 * renewalOfOrderId 下新单。
 */
export async function renewOrder(id: number): Promise<RenewPrecheck> {
  const { data } = await api.post(`/orders/${id}/renew`)
  return data
}

export async function disputeOrder(id: number): Promise<void> {
  await api.post(`/orders/${id}/dispute`)
}

export async function closeOrder(id: number): Promise<void> {
  await api.post(`/orders/${id}/close`)
}

export async function fileOverdueComplaint(id: number): Promise<void> {
  await api.post(`/orders/${id}/overdue-complaint`)
}

export async function answerRemedy(id: number, accept: boolean): Promise<void> {
  await api.post(`/orders/${id}/remedy/${accept ? 'accept' : 'reject'}`)
}

/** 'pending' = 取消已受理但需核对远端（HTTP 202），积分暂不退还。 */
export async function cancelOrder(id: number): Promise<'cancelled' | 'pending'> {
  const res = await api.post(`/orders/${id}/cancel`)
  return res.status === 202 ? 'pending' : 'cancelled'
}

export interface OrderPage {
  items: UserOrderListItem[]
  total: number
  counts: {
    all: number
    active: number
    delivered: number
    done: number
    pendingReview?: number
  }
  page: number
  pageSize: number
}

export async function getOrdersPage(params: { page: number; pageSize: number; tab: import('../utils/orderAttention').OrderListTab; q: string }): Promise<OrderPage> {
  const { data } = await api.get<OrderPage>('/orders/page', { params })
  return data
}
