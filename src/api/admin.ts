import api from './client'
import {
  AdminAnnouncement,
  AdminAnnouncementListQuery,
  CreateAnnouncementRequest,
  UpdateAnnouncementRequest,
} from '../types/admin'
import type { GuestReviewState, ProductVisibility } from '../types/catalog'
import type { ProductVideoSummary } from '../types/product'

export interface PaginatedResult<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}

export interface AdminUserItem {
  id: number
  email: string
  role: string
  status: string
  inviteCode: string | null
  createdAt: string
  pointAccount: { balance: number; generalBalance?: number; checkinBalance?: number } | null
}

export interface AdminUserListQuery {
  q?: string
  page?: number
  pageSize?: number
}

export interface AdminOrderItem {
  id: number
  /** Business order number (governance-v1); null/absent during migration → show #id. */
  orderNo?: string | null
  status: string
  price: number
  createdAt: string
  // 平台自营单为 null；商家单为商家 id。详情履约入口以该字段判定归属。
  merchantId?: number | null
  // P6c：预约日期（本地零点时刻的 ISO 串）
  bookingDate?: string | null
  // P6a：续费单指向的原订单号
  renewalOfOrderId?: number | null
  user?: { id: number; email: string } | null
  merchant?: { id: number; name: string } | null
  product?: { name: string } | null
  // P6a：expired 以服务端裁决为准，前端不自行比对时钟
  delivery?: { status: string; expiresAt?: string | null; expired?: boolean } | null
  deliveryModeSnapshot?: string | null
  /** 买家拒绝补救方案或商家逾期未回应：等待平台裁决。 */
  disputeEscalatedAt?: string | null
  remedyNote?: string | null
  cancelRequestedAt?: string | null
  // P7b：自动开通任务的安全投影（脱敏诊断码）；null = 非自动开通单。
  provisionTask?: import('../types/merchant').ProvisionTaskSummary | null
  // Xboard/Faka 任务投影；有值则禁止平台人工替代履约。
  fakaBridgeTask?: { id?: number } | null
  /** Server-side external executor marker; task inputs and leases stay private. */
  externalFulfillment?: boolean
  /** Whitelisted task state for triage (no payloads, SKUs or credentials). */
  fulfillmentDiagnostics?: {
    kind: 'xboard' | 'plugin'
    taskId: number | null
    status: string
    attempts: number | null
    cancelRequested: boolean
    revokeStatus: string | null
    revokedAt: string | null
    leaseActive: boolean
    providerId?: string
  } | null
  /** Actions the fulfillment-review endpoint would accept right now. */
  fulfillmentReviewActions?: Array<'recheck_cancel' | 'confirm_cancelled' | 'confirm_delivered'>
}

export type AfterSalesSourceComposition = Partial<Record<'recharge' | 'reward' | 'merchant_settlement' | 'admin_adjustment' | 'legacy_unknown', number>>

export interface AdminAfterSalesCase {
  id: number
  orderId: number
  kind: 'full_refund'
  status: 'open' | 'executed' | 'rejected'
  reason: string
  evidence: string | null
  decisionNote: string | null
  createdAt: string
  decidedAt: string | null
  refundOperationId: number | null
  refundAmount: number
  paymentComposition: AfterSalesSourceComposition | null
  settlement: { id: number; status: string; settlementAmount: number; commissionAmount: number; batchId: number | null } | null
  estimatedShortfall: number | null
  adjustment: {
    id: number
    settlementDelta: number
    commissionDelta: number
    clawbackPoints: number
    recoveryCase: { id: number; amountDue: number; status: string } | null
  } | null
  blocker: string | null
  allowedActions: Array<'execute' | 'reject'>
}

export async function listAdminOrderAfterSales(orderId: number): Promise<AdminAfterSalesCase[]> {
  const { data } = await api.get<AdminAfterSalesCase[]>(`/admin/orders/${orderId}/after-sales`)
  return data
}

export async function createAdminOrderAfterSales(orderId: number, body: { reason: string; evidence?: string }): Promise<AdminAfterSalesCase> {
  const { data } = await api.post<AdminAfterSalesCase>(`/admin/orders/${orderId}/after-sales`, body)
  return data
}

export async function executeAdminAfterSales(caseId: number, note?: string): Promise<AdminAfterSalesCase> {
  const { data } = await api.post<AdminAfterSalesCase>(`/admin/after-sales/${caseId}/execute`, note ? { note } : {})
  return data
}

export async function rejectAdminAfterSales(caseId: number, note: string): Promise<AdminAfterSalesCase> {
  const { data } = await api.post<AdminAfterSalesCase>(`/admin/after-sales/${caseId}/reject`, { note })
  return data
}

export interface AdminOrderListQuery {
  fulfillmentReview?: boolean
  status?: string
  q?: string
  page?: number
  pageSize?: number
  fromDate?: string
  toDate?: string
}

export interface AdminOrderDetail extends AdminOrderItem {
  updatedAt?: string
  holdingPoints?: number
  fulfillmentDeadline?: string | null
  deliveryModeSnapshot?: string | null
  delivery?: {
    id?: number
    content?: string | null
    status: string
    expiresAt?: string | null
    expired?: boolean
    deliveredAt?: string | null
  } | null
  product?: {
    id: number
    name: string
    icon?: string | null
    type?: string | null
    imageUrl?: string | null
    price?: number
    deliveryMode?: string | null
    fakaBridge?: boolean
  } | null
  deliveryFieldsSnapshot?: Array<{
    key: string
    label: string
    sensitive?: boolean
    placeholder?: string
  }> | null
  purchaseFormSnapshot?: Array<{
    id: string
    label: string
    type: string
    required?: boolean
  }> | null
  purchaseFormAnswers?: Record<string, unknown> | null
}

export async function getAdminUsers(
  params?: AdminUserListQuery,
): Promise<PaginatedResult<AdminUserItem>> {
  const { data } = await api.get<PaginatedResult<AdminUserItem>>('/admin/users', { params })
  return data
}

export async function getAdminOrders(
  params?: AdminOrderListQuery,
): Promise<PaginatedResult<AdminOrderItem>> {
  const { data } = await api.get<PaginatedResult<AdminOrderItem>>('/admin/orders', { params })
  return data
}

export async function getAdminOrderDetail(id: number): Promise<AdminOrderDetail> {
  const { data } = await api.get<AdminOrderDetail>(`/admin/orders/${id}`)
  return data
}

export async function resolveAdminOrder(
  id: number,
  payload: { result: 'refund' | 'close' | 'continue'; note?: string },
): Promise<unknown> {
  const { data } = await api.post(`/admin/orders/${id}/resolve`, payload)
  return data
}

export type AdminDeliveryReview = { action: 'confirm_delivered'; evidence: string } & (
  { deliveryContent: string; structuredContent?: never } |
  { structuredContent: { values: Record<string, string> }; deliveryContent?: never }
)
type AdminCancellationReview = { action: 'retry' } | { action: 'confirm_cancelled'; evidence: string }
type AdminFulfillmentReviewResult = { orderId: number; outcome: 'refunded' | 'cancel_pending' | 'delivered' }

export function reviewAdminOrderFulfillment(id: number, payload: AdminCancellationReview): Promise<AdminFulfillmentReviewResult>
export function reviewAdminOrderFulfillment(id: number, payload: AdminDeliveryReview, key: string): Promise<AdminFulfillmentReviewResult>
export async function reviewAdminOrderFulfillment(id: number,
  payload: AdminCancellationReview | AdminDeliveryReview, key?: string) {
  const { data } = await api.post<AdminFulfillmentReviewResult>(`/admin/orders/${id}/fulfillment-review`, payload,
    key ? { headers: { 'Idempotency-Key': key } } : undefined)
  return data
}

export async function startAdminPlatformFulfillment(
  id: number,
): Promise<{ id: number; status: string }> {
  const { data } = await api.post<{ id: number; status: string }>(
    `/admin/orders/${id}/start-fulfillment`,
  )
  return data
}

export async function postAdminPlatformProgress(
  id: number,
  payload: { publicNote: string },
): Promise<{ id: number; status: string }> {
  const { data } = await api.post<{ id: number; status: string }>(
    `/admin/orders/${id}/progress`,
    payload,
  )
  return data
}

export async function deliverAdminPlatformOrder(
  id: number,
  payload: {
    content?: string
    structuredValues?: Record<string, string>
    attachmentFileId?: number
    publicNote?: string
  },
): Promise<{ id: number; status: string }> {
  const { data } = await api.post<{ id: number; status: string }>(
    `/admin/orders/${id}/deliver`,
    payload,
  )
  return data
}

export async function rejectAdminPlatformOrder(
  id: number,
  payload: { reason: string },
): Promise<{ id: number; status: string }> {
  const { data } = await api.post<{ id: number; status: string }>(
    `/admin/orders/${id}/reject`,
    payload,
  )
  return data
}

/** Accepted platform order that cannot be fulfilled: full refund. */
export async function reportAdminPlatformUnfulfillable(
  id: number,
  payload: { reason: string },
): Promise<{ id: number; status: string }> {
  const { data } = await api.post<{ id: number; status: string }>(
    `/admin/orders/${id}/unfulfillable`,
    payload,
  )
  return data
}

export async function adjustUserPoints(
  userId: number,
  payload: { type: 'add' | 'deduct'; amount: number; reason: string; bucket?: 'general' | 'checkin'; noExpiry?: boolean },
  idempotencyKey: string,
): Promise<void> {
  await api.post(`/admin/users/${userId}/adjust`, payload, {
    headers: { 'Idempotency-Key': idempotencyKey },
  })
}

export async function banUser(userId: number, reason: string): Promise<void> {
  await api.put(`/admin/users/${userId}/ban`, { reason })
}

export async function unbanUser(userId: number): Promise<void> {
  await api.put(`/admin/users/${userId}/unban`)
}

/** FakaBridge Xboard capacity (admin MFA only). */
export interface AdminFakaCapacity {
  sku: string
  planId: number | null
  capacityLimit: number | null
  activeUsers: number | null
  remaining: number | null
  sellable: boolean
  source: 'xboard' | 'unavailable'
  reason?: string
}

export type AdminPlatformProductCreateRequest = {
  name: string
  categoryId: number
  description?: string
  richDescription?: string
  icon?: string
  imageUrl?: string
  images?: string[]
  price: number
  originalPrice?: number
  deliveryMode: 'instant_inventory' | 'instant_fixed' | 'manual_service'
  stockMode: 'limited' | 'unlimited'
  fixedContent?: string
  fixedContentType?: 'text' | 'url'
}

export type AdminPlatformProduct = {
  id: number
  merchantId: null
  name: string
  categoryId: number
  type: string
  status: 'draft'
  publishedAt: null
}

/** Admin-authored platform products are always server-owned drafts (merchantId=null). */
export async function createAdminPlatformProduct(
  payload: AdminPlatformProductCreateRequest,
): Promise<AdminPlatformProduct> {
  const { data } = await api.post<AdminPlatformProduct>('/admin/products', payload)
  return data
}

export type AdminInventoryPreview = {
  totalRows: number
  validRows: number
  emptyRows: number
  duplicateRows: number
  existingDuplicateRows: number
  canImport: boolean
  rowErrors?: Array<{ row: number; message: string }>
}

export async function previewAdminOfferInventory(
  productId: number,
  offerId: number,
  payload: { text: string },
): Promise<AdminInventoryPreview> {
  const { data } = await api.post<AdminInventoryPreview>(
    `/admin/products/${productId}/offers/${offerId}/inventory/preview`,
    payload,
  )
  return data
}

export async function importAdminOfferInventory(
  productId: number,
  offerId: number,
  payload: { items: string[] },
): Promise<{ imported: number }> {
  const { data } = await api.post<{ imported: number }>(
    `/admin/products/${productId}/offers/${offerId}/inventory`,
    payload,
  )
  return data
}

/** Platform-owned limited fixed/manual Offers only; merchant products stay merchant-managed. */
export async function adjustAdminOfferCapacity(
  productId: number,
  offerId: number,
  payload: { delta: number; reason: string },
): Promise<{ stock: number }> {
  const { data } = await api.post<{ stock: number }>(
    `/admin/products/${productId}/offers/${offerId}/capacity/adjust`,
    payload,
  )
  return data
}

export async function deleteAdminProduct(
  productId: number,
): Promise<{ mode: 'archived'; productId: number; status?: string; archivedAt?: string }> {
  const { data } = await api.delete(`/admin/products/${productId}`)
  return data
}

export type AdminProductUpdateRequest = {
  name?: string
  description?: string
  richDescription?: string
  categoryId?: number
  imageUrl?: string | null
  images?: string[]
  purchaseForm?: unknown
  price?: number
  originalPrice?: number | null
}

export async function updateAdminProduct(
  productId: number,
  payload: AdminProductUpdateRequest,
): Promise<{ id: number; name: string; status: string }> {
  const { data } = await api.put(`/admin/products/${productId}`, payload)
  return data
}

export async function archiveAdminProduct(
  productId: number,
  payload?: { reason?: string },
): Promise<{ mode: 'archived'; productId: number; status: string; archivedAt: string; idempotent?: boolean }> {
  const { data } = await api.post(`/admin/products/${productId}/archive`, payload ?? {})
  return data
}

export async function restoreAdminProduct(
  productId: number,
): Promise<{ productId: number; status: string; archivedAt: null; idempotent?: boolean }> {
  const { data } = await api.post(`/admin/products/${productId}/restore`)
  return data
}

export type AdminOfferPatchRequest = {
  name?: string
  price?: number
  originalPrice?: number | null
  validityDays?: number | null
  sortOrder?: number
}

export async function patchAdminOffer(
  productId: number,
  offerId: number,
  payload: AdminOfferPatchRequest,
) {
  const { data } = await api.patch(`/admin/products/${productId}/offers/${offerId}`, payload)
  return data
}

export async function archiveAdminOffer(productId: number, offerId: number) {
  const { data } = await api.post(`/admin/products/${productId}/offers/${offerId}/archive`)
  return data
}

export async function restoreAdminOffer(productId: number, offerId: number) {
  const { data } = await api.post(`/admin/products/${productId}/offers/${offerId}/restore`)
  return data
}

export async function makeDefaultAdminOffer(productId: number, offerId: number) {
  const { data } = await api.post(`/admin/products/${productId}/offers/${offerId}/make-default`)
  return data
}

export type AdminFakaSyncPreview = {
  productId: number
  productName: string
  archived: boolean
  productStatus: string
  sourceHash: string
  currentSourceHash: string
  sourceChanged: boolean
  plan: {
    showSell: boolean
    capacity: { limit: number | null; activeUsers: number; remaining: number | null; sellable: boolean }
    name: string
    plainDescription: string
    localDescription: string | null
  }
  added: Array<{ period: string; sku: string; remotePriceHint: number; suggestedName: string; suggestedValidityDays: number | null }>
  removed: Array<{ offerId: number; name: string; sku: string | null; period: string | null; status: string; price: number }>
  skuChanged: Array<{ offerId: number; period: string; from: string | null; to: string }>
  kept: Array<{ offerId: number; period: string; name: string; status: string; localPricePoints: number; remotePriceHint: number; sku: string | null }>
  suggestedActions: Array<'add_missing' | 'archive_removed' | 'keep_local' | 'restore_product' | 'update_sku' | 'apply_price'>
  ownership: { xboard: string[]; monexus: string[] }
}

export type AdminFakaSyncAction = {
  type: 'add_missing' | 'archive_removed' | 'keep_local' | 'restore_product' | 'update_sku' | 'apply_price'
  period?: string
  offerId?: number
  sku?: string
  pricePoints?: number
  offerName?: string
  validityDays?: number | null
}

export async function previewAdminFakaSync(productId: number): Promise<AdminFakaSyncPreview> {
  const { data } = await api.post<AdminFakaSyncPreview>(`/admin/products/${productId}/faka-sync/preview`)
  return data
}

export async function confirmAdminFakaSync(
  productId: number,
  payload: { sourceHash: string; actions?: AdminFakaSyncAction[] },
  idempotencyKey: string,
): Promise<{ productId: number; replayed: boolean; sourceHash: string }> {
  const { data } = await api.post(`/admin/products/${productId}/faka-sync`, payload, {
    headers: { 'Idempotency-Key': idempotencyKey },
  })
  return data
}

export type AdminProductStatus = 'draft' | 'active' | 'inactive'

export interface AdminProductOffer {
  id: number
  name: string
  deliveryMode?: string
  status?: string
  isDefault?: boolean
  deliveryFields?: unknown[] | null
  externalIntegration?: string | null
  externalSku?: string | null
  externalInputKeys?: string[]
  stockMode?: string
  stock?: number | null
  price?: number
  originalPrice?: number | null
  validityDays?: number | null
  sortOrder?: number
  checkoutVersion?: string
  fakaCapacity?: AdminFakaCapacity | null
}

export interface AdminProductListItem {
  id: number
  name: string
  status: string
  merchantId: number | null
  type?: string
  categoryId?: number
  price?: number
  originalPrice?: number | null
  description?: string | null
  richDescription?: string | null
  purchaseForm?: unknown
  deliveryMode?: string
  stockMode?: string
  stock?: number | null
  imageUrl?: string | null
  images?: string[]
  archivedAt?: string | null
  archiveReason?: string | null
  fakaBridge?: boolean
  fakaCapacity?: AdminFakaCapacity | null
  offers: AdminProductOffer[]
  _count?: { inventory?: number }
  visibility?: ProductVisibility
  guestReview?: AdminGuestReview
}

export interface AdminGuestReview {
  state: GuestReviewState
  publicContentRevision: number
  eligibilityVersion: number
  reasonCode: string | null
}

export type GuestEligibilityAction = 'approve' | 'reject' | 'revoke'

export interface GuestEligibilityView {
  productId: number
  publicContentRevision: number
  decision: 'pending' | 'approved' | 'denied' | null
  reviewedRevision: number | null
  version: number
  reasonCode: string | null
  guestVisible: boolean
  promoVideo: ProductVideoSummary | null
}

export interface AdminProductReadiness {
  ready: boolean
  productId: number
  issues: Array<{
    code: string
    field: string
    offerId: number | null
  }>
}

export interface AdminProductStatusResult {
  id: number
  status: AdminProductStatus
  publishedAt: string | null
}

export interface AdminProductsPaged {
  items: AdminProductListItem[]
  total: number
  page: number
  pageSize: number
}

export interface ListAdminProductsParams {
  page?: number
  pageSize?: number
  archived?: 'exclude' | 'only' | 'all'
  status?: 'draft' | 'active' | 'inactive'
  q?: string
  guestReview?: 'pending'
}

export function isValidAdminFakaCapacity(cap: unknown): cap is AdminFakaCapacity {
  if (!cap || typeof cap !== 'object' || Array.isArray(cap)) return false
  const candidate = cap as Record<string, unknown>
  return (
    typeof candidate.sku === 'string' &&
    (candidate.planId === null || (typeof candidate.planId === 'number' && Number.isSafeInteger(candidate.planId))) &&
    (candidate.capacityLimit === null ||
      (typeof candidate.capacityLimit === 'number' &&
        Number.isSafeInteger(candidate.capacityLimit) &&
        candidate.capacityLimit >= 0)) &&
    (candidate.activeUsers === null ||
      (typeof candidate.activeUsers === 'number' &&
        Number.isSafeInteger(candidate.activeUsers) &&
        candidate.activeUsers >= 0)) &&
    (candidate.remaining === null ||
      (typeof candidate.remaining === 'number' && Number.isSafeInteger(candidate.remaining))) &&
    typeof candidate.sellable === 'boolean' &&
    (candidate.source === 'xboard' || candidate.source === 'unavailable') &&
    (candidate.reason === undefined || typeof candidate.reason === 'string')
  )
}

export function isValidAdminProductOffer(offer: unknown): offer is AdminProductOffer {
  if (!offer || typeof offer !== 'object' || Array.isArray(offer)) return false
  const candidate = offer as Record<string, unknown>
  if (
    typeof candidate.id !== 'number' ||
    !Number.isSafeInteger(candidate.id) ||
    candidate.id <= 0 ||
    typeof candidate.name !== 'string' ||
    candidate.name.length === 0
  ) {
    return false
  }
  if ('deliveryMode' in candidate && candidate.deliveryMode !== undefined && typeof candidate.deliveryMode !== 'string') {
    return false
  }
  if ('status' in candidate && candidate.status !== undefined && typeof candidate.status !== 'string') {
    return false
  }
  if ('isDefault' in candidate && candidate.isDefault !== undefined && typeof candidate.isDefault !== 'boolean') {
    return false
  }
  if (
    'deliveryFields' in candidate &&
    candidate.deliveryFields !== undefined &&
    candidate.deliveryFields !== null &&
    !Array.isArray(candidate.deliveryFields)
  ) {
    return false
  }
  if (
    'externalIntegration' in candidate &&
    candidate.externalIntegration !== undefined &&
    candidate.externalIntegration !== null &&
    typeof candidate.externalIntegration !== 'string'
  ) {
    return false
  }
  if (
    'externalSku' in candidate &&
    candidate.externalSku !== undefined &&
    candidate.externalSku !== null &&
    typeof candidate.externalSku !== 'string'
  ) {
    return false
  }
  if ('stockMode' in candidate && candidate.stockMode !== undefined && typeof candidate.stockMode !== 'string') {
    return false
  }
  if (
    'stock' in candidate &&
    candidate.stock !== undefined &&
    candidate.stock !== null &&
    (typeof candidate.stock !== 'number' || !Number.isSafeInteger(candidate.stock) || candidate.stock < 0)
  ) {
    return false
  }
  if ('price' in candidate && candidate.price !== undefined && (typeof candidate.price !== 'number' || !Number.isFinite(candidate.price))) {
    return false
  }
  if (
    'originalPrice' in candidate &&
    candidate.originalPrice !== undefined &&
    candidate.originalPrice !== null &&
    (typeof candidate.originalPrice !== 'number' || !Number.isFinite(candidate.originalPrice))
  ) {
    return false
  }
  if (
    'validityDays' in candidate &&
    candidate.validityDays !== undefined &&
    candidate.validityDays !== null &&
    (typeof candidate.validityDays !== 'number' || !Number.isSafeInteger(candidate.validityDays) || candidate.validityDays < 0)
  ) {
    return false
  }
  if (
    'sortOrder' in candidate &&
    candidate.sortOrder !== undefined &&
    (typeof candidate.sortOrder !== 'number' || !Number.isSafeInteger(candidate.sortOrder))
  ) {
    return false
  }
  if (
    'fakaCapacity' in candidate &&
    candidate.fakaCapacity !== undefined &&
    candidate.fakaCapacity !== null &&
    !isValidAdminFakaCapacity(candidate.fakaCapacity)
  ) {
    return false
  }
  return true
}

export function isValidAdminProductListItem(item: unknown): item is AdminProductListItem {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false
  const candidate = item as Record<string, unknown>
  if (
    typeof candidate.id !== 'number' ||
    !Number.isSafeInteger(candidate.id) ||
    candidate.id <= 0 ||
    typeof candidate.name !== 'string' ||
    candidate.name.length === 0 ||
    typeof candidate.status !== 'string'
  ) {
    return false
  }
  if (
    !('merchantId' in candidate) ||
    (candidate.merchantId !== null &&
      (typeof candidate.merchantId !== 'number' ||
        !Number.isSafeInteger(candidate.merchantId) ||
        candidate.merchantId <= 0))
  ) {
    return false
  }
  if (!Array.isArray(candidate.offers) || !candidate.offers.every(isValidAdminProductOffer)) {
    return false
  }
  if ('_count' in candidate && candidate._count !== undefined && candidate._count !== null) {
    if (typeof candidate._count !== 'object' || Array.isArray(candidate._count)) return false
    const countCandidate = candidate._count as Record<string, unknown>
    if (
      'inventory' in countCandidate &&
      countCandidate.inventory !== undefined &&
      (typeof countCandidate.inventory !== 'number' ||
        !Number.isSafeInteger(countCandidate.inventory) ||
        countCandidate.inventory < 0)
    ) {
      return false
    }
  }
  if ('fakaBridge' in candidate && candidate.fakaBridge !== undefined && typeof candidate.fakaBridge !== 'boolean') {
    return false
  }
  if (
    'fakaCapacity' in candidate &&
    candidate.fakaCapacity !== undefined &&
    candidate.fakaCapacity !== null &&
    !isValidAdminFakaCapacity(candidate.fakaCapacity)
  ) {
    return false
  }
  if (
    'archivedAt' in candidate &&
    candidate.archivedAt !== undefined &&
    candidate.archivedAt !== null &&
    typeof candidate.archivedAt !== 'string'
  ) {
    return false
  }
  if (
    'archiveReason' in candidate &&
    candidate.archiveReason !== undefined &&
    candidate.archiveReason !== null &&
    typeof candidate.archiveReason !== 'string'
  ) {
    return false
  }
  return true
}

export function parseAdminProductsResponse(data: unknown): AdminProductsPaged {
  const isValidEnvelope =
    Boolean(data) &&
    typeof data === 'object' &&
    !Array.isArray(data) &&
    Array.isArray((data as any).items) &&
    typeof (data as any).total === 'number' &&
    Number.isSafeInteger((data as any).total) &&
    (data as any).total >= 0 &&
    typeof (data as any).page === 'number' &&
    Number.isSafeInteger((data as any).page) &&
    (data as any).page >= 1 &&
    typeof (data as any).pageSize === 'number' &&
    Number.isSafeInteger((data as any).pageSize) &&
    (data as any).pageSize >= 1 &&
    (data as any).pageSize <= 100 &&
    (data as any).items.every(isValidAdminProductListItem)

  if (!isValidEnvelope) {
    throw new Error('商品列表接口契约异常：预期分页对象格式 { items, total, page, pageSize }')
  }

  return data as AdminProductsPaged
}

export async function getAdminProducts(
  params?: ListAdminProductsParams,
): Promise<AdminProductsPaged> {
  const { data } = params
    ? await api.get<AdminProductsPaged>('/admin/products', { params })
    : await api.get<AdminProductsPaged>('/admin/products')
  return parseAdminProductsResponse(data)
}

export async function getAdminGuestEligibility(productId: number): Promise<GuestEligibilityView> {
  const { data } = await api.get<GuestEligibilityView>(`/admin/products/${productId}/guest-eligibility`)
  return data
}

/**
 * §4.5：两个 expected 值都必带；任一过期服务端返回 409，调用方刷新后重试。
 */
export async function applyAdminGuestEligibility(
  productId: number,
  input: {
    action: GuestEligibilityAction
    expectedPublicContentRevision: number
    expectedEligibilityVersion: number
    reasonCode?: 'rejected'
  },
): Promise<GuestEligibilityView> {
  const { data } = await api.post<GuestEligibilityView>(
    `/admin/products/${productId}/guest-eligibility`,
    input,
  )
  return data
}

export async function getAdminProductReadiness(
  productId: number,
): Promise<AdminProductReadiness> {
  const { data } = await api.get<AdminProductReadiness>(
    `/admin/products/${productId}/readiness`,
  )
  return data
}

export async function publishAdminProduct(
  productId: number,
): Promise<AdminProductStatusResult> {
  const { data } = await api.post<AdminProductStatusResult>(
    `/admin/products/${productId}/publish`,
  )
  return data
}

export async function unpublishAdminProduct(
  productId: number,
): Promise<AdminProductStatusResult> {
  const { data } = await api.post<AdminProductStatusResult>(
    `/admin/products/${productId}/unpublish`,
  )
  return data
}

export async function setAdminFakaCapacity(
  productId: number,
  payload: { offerId?: number; capacityLimit: number | null },
): Promise<AdminFakaCapacity> {
  const { data } = await api.put<AdminFakaCapacity>(
    `/admin/products/${productId}/faka-capacity`,
    payload,
  )
  return data
}

export interface AdminFakaCatalogPlan {
  plan_id: number
  name: string
  show: boolean
  sell: boolean
  capacity_limit: number | null
  active_users: number
  remaining: number | null
  periods: Array<{ period: string; price: number; sku_alias: string }>
  named_skus: Array<{ sku: string; period: string }>
}

export async function getAdminFakaCatalog(): Promise<{ plans: AdminFakaCatalogPlan[] }> {
  const { data } = await api.get<{ plans: AdminFakaCatalogPlan[] }>('/admin/faka/catalog')
  return data
}

export type AdminFakaImportOffer = {
  period: string
  sku?: string
  offerName?: string
  pricePoints: number
  validityDays?: number | null
}

export type AdminFakaCoverChoice =
  | { mode: 'uploaded'; objectKey: string }
  | { mode: 'category_default' }

export type AdminFakaImportRequest = {
  planId: number
  productName?: string
  categoryId: number
  cover: AdminFakaCoverChoice
  offers: AdminFakaImportOffer[]
}

export type AdminFakaImportPreview = {
  sourceHash: string
  capacity: {
    limit: number | null
    activeUsers: number
    remaining: number | null
    sellable: boolean
  }
  productName: string
  plainDescription: string
  richDescription: string | null
  cover: { imageUrl: string; images: string[] } | null
  offers: Array<{
    period: string
    sku: string
    offerName: string
    pricePoints: number
    validityDays: number | null
  }>
  issues: Array<{ code: string; field: string; message: string; action?: string }>
  canConfirm: boolean
  existingProductId?: number | null
  archived?: boolean
  suggestedActions?: string[]
}

export async function previewAdminFakaPlan(
  payload: AdminFakaImportRequest,
): Promise<AdminFakaImportPreview> {
  const { data } = await api.post<AdminFakaImportPreview>('/admin/faka/import/preview', payload)
  return data
}

/** Confirm repeats the preview request and binds it to sourceHash + Idempotency-Key. */
export async function importAdminFakaPlan(
  payload: AdminFakaImportRequest & { sourceHash: string },
  idempotencyKey: string,
): Promise<{
  productId: number
  offerCount?: number
  offers?: Array<{ period: string; sku: string; offerName: string; pricePoints: number }>
  replayed: boolean
}> {
  const { data } = await api.post('/admin/faka/import', payload, {
    headers: { 'Idempotency-Key': idempotencyKey },
  })
  return data
}

/** 给已有 Faka 商品追加周期规格 */
export async function addAdminFakaOffers(
  productId: number,
  payload: { offers: AdminFakaImportOffer[] },
): Promise<{ productId: number; added: AdminFakaImportOffer[] }> {
  const { data } = await api.post(`/admin/products/${productId}/faka-offers`, payload)
  return data
}

export interface AdminFakaTask {
  id: number
  orderId: number
  status: string
  attempts: number
  maxAttempts: number
  lastError: string | null
  xboardTradeNo: string | null
  requestOrderNo: string
  emailSnapshot: string
  skuSnapshot: string
  periodSnapshot: string
  revokeStatus: string | null
  revokeAttempts: number
  revokedAt: string | null
  lastRevokeError: string | null
  reconcileNote: string | null
  createdAt: string
  completedAt: string | null
  nextAttemptAt: string
  order: {
    id: number
    status: string
    price: number
    productNameSnapshot: string | null
    user: { id: number; email: string }
  }
  /** Actions the backend accepts for this task (lease freshness re-checked on use). */
  allowedActions?: Array<'sync_expiry' | 'retry' | 'revoke'>
}

export async function getAdminFakaTaskStats(): Promise<{
  byStatus: Record<string, number>
  byRevoke: Record<string, number>
  configured: boolean
}> {
  const { data } = await api.get('/admin/faka/tasks/stats')
  return data
}

export async function listAdminFakaTasks(params?: {
  status?: string
  revokeStatus?: string
  page?: number
  pageSize?: number
}): Promise<{ items: AdminFakaTask[]; total: number; page: number; pageSize: number }> {
  const { data } = await api.get('/admin/faka/tasks', { params })
  return data
}

export async function retryAdminFakaTask(taskId: number): Promise<{ ok: boolean; taskId: number }> {
  const { data } = await api.post(`/admin/faka/tasks/${taskId}/retry`)
  return data
}

export async function revokeAdminFakaTask(
  taskId: number,
): Promise<{ ok: boolean; taskId: number; outcome: string }> {
  const { data } = await api.post(`/admin/faka/tasks/${taskId}/revoke`)
  return data
}

export async function getAnnouncements(
  params?: AdminAnnouncementListQuery,
): Promise<PaginatedResult<AdminAnnouncement>> {
  const { data } = await api.get<PaginatedResult<AdminAnnouncement>>(
    '/admin/announcements',
    { params },
  )
  return data
}

export async function createAnnouncement(
  payload: CreateAnnouncementRequest,
): Promise<AdminAnnouncement> {
  const { data } = await api.post<AdminAnnouncement>('/admin/announcements', payload)
  return data
}

export async function updateAnnouncement(
  id: number,
  payload: UpdateAnnouncementRequest,
): Promise<AdminAnnouncement> {
  const { data } = await api.put<AdminAnnouncement>(`/admin/announcements/${id}`, payload)
  return data
}

export async function deleteAnnouncement(id: number): Promise<void> {
  await api.delete(`/admin/announcements/${id}`)
}
