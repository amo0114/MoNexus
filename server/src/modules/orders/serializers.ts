import { maskEmail } from '../../lib/email.js'
import { canConfirmExternalDelivery } from '../fulfillment/reviewEligibility.js'
import { normalizeOrderStatus } from './statusPolicy.js'

type OrderWithDelivery = {
  delivery?: ({ content?: unknown } & Record<string, unknown>) | null
  product?: ({ deliveryMode?: string | null } & Record<string, unknown>) | null
  deliveryModeSnapshot?: string | null
  externalFulfillmentProvider?: string | null
  productNameSnapshot?: string | null
  productTypeSnapshot?: string | null
  productIconSnapshot?: string | null
  productImageUrlSnapshot?: string | null
  status?: string
  createdAt?: unknown
  statusEvents?: Array<{
    fromStatus?: string | null
    toStatus?: string
  } & Record<string, unknown>>
}

function normalizeStatusEvent<T extends {
  fromStatus?: string | null
  toStatus?: string
} & Record<string, unknown>>(event: T) {
  return {
    ...event,
    fromStatus: event.fromStatus ? normalizeOrderStatus(event.fromStatus) : event.fromStatus,
    toStatus: event.toStatus ? normalizeOrderStatus(event.toStatus) : event.toStatus,
  }
}

function normalizeFulfillmentFields<T extends OrderWithDelivery>(order: T) {
  return {
    ...order,
    ...(typeof order.status === 'string' ? { status: normalizeOrderStatus(order.status) } : {}),
    ...(Array.isArray(order.statusEvents)
      ? {
          statusEvents: order.statusEvents.map(normalizeStatusEvent),
        }
      : {}),
  }
}

function withProductDisplaySnapshot<T extends OrderWithDelivery>(order: T) {
  const {
    productNameSnapshot,
    productTypeSnapshot,
    productIconSnapshot,
    productImageUrlSnapshot,
    ...rest
  } = order

  if (!order.product) return rest

  // New orders retain the commercial display contract at checkout. Old rows
  // predate the migration and deliberately fall back field-by-field to the
  // currently linked Product instead of failing to render.
  return {
    ...rest,
    product: {
      ...order.product,
      ...(productNameSnapshot != null ? { name: productNameSnapshot } : {}),
      ...(productTypeSnapshot != null ? { type: productTypeSnapshot } : {}),
      ...(productIconSnapshot != null ? { icon: productIconSnapshot } : {}),
      ...(productImageUrlSnapshot != null ? { imageUrl: productImageUrlSnapshot } : {}),
    },
  }
}

function synthesizeTimeline(order: OrderWithDelivery) {
  if (Array.isArray(order.statusEvents) && order.statusEvents.length > 0) {
    return order.statusEvents.map(normalizeStatusEvent)
  }

  if (typeof order.status !== 'string') return []

  const status = normalizeOrderStatus(order.status)
  // P6b：合成事件与真实事件同一契约（六字段，无 id / 无操作人用户 id）。
  return [{
    actorRole: 'system',
    fromStatus: null,
    toStatus: status,
    action: order.status === 'completed' ? 'order.legacy.completed' : `order.legacy.${status}`,
    publicNote: null,
    createdAt: order.createdAt ?? null,
  }]
}

function withUserOrderContract<T extends OrderWithDelivery>(order: T, includeTimeline: boolean) {
  const normalized = withProductDisplaySnapshot(normalizeFulfillmentFields(order))
  // 复审补丁：买家契约只有 timeline——原始 statusEvents 必须剥离，否则
  // 到期遮蔽只盖 timeline 一份，交付附言仍从 statusEvents 泄漏（回归测试
  // 实测抓出）。商家/管理员序列化不走本函数，不受影响。
  const { statusEvents: _rawEvents, externalFulfillmentProvider: _provider, ...buyerSafe } = normalized as typeof normalized & {
    statusEvents?: unknown
  }
  return {
    ...buyerSafe,
    // A product can be reconfigured after purchase. Expose the order's
    // immutable fulfillment mode so the UI describes the delivery contract
    // that was actually purchased, not today's product configuration.
    ...((normalized.deliveryModeSnapshot ?? normalized.product?.deliveryMode)
      ? { deliveryMode: normalized.deliveryModeSnapshot ?? normalized.product?.deliveryMode }
      : {}),
    ...(includeTimeline ? { timeline: synthesizeTimeline(order) } : {}),
  }
}

/** P6a：到期判定单点——expiresAt 非空且不晚于当前时刻即过期。 */
function isSubscriptionExpired(expiresAt: unknown): boolean {
  if (expiresAt == null) return false
  const time = new Date(expiresAt as string | Date).getTime()
  return Number.isFinite(time) && time <= Date.now()
}

/**
 * P6a：查询选了 expiresAt 的交付对象补上 expired 布尔——前端徽标不必
 * 自行比对时钟（客户端时钟不可信）。未选 expiresAt 的旧查询原样透传。
 */
function withDeliveryExpiry<T extends OrderWithDelivery>(order: T) {
  if (!order.delivery || !('expiresAt' in order.delivery)) return order
  return {
    ...order,
    delivery: {
      ...order.delivery,
      expired: isSubscriptionExpired(order.delivery.expiresAt),
    },
  }
}

/**
 * P6a：买家视角的到期遮蔽。内容已交付即已泄露——遮蔽是提示性而非安全
 * 边界（如实承诺，见设计 §2）；文件元数据保留展示，下载在发放端点单独
 * 拦截。商家/管理员是履约凭据视角，禁止走本函数。
 */
function maskExpiredDeliveryForBuyer<T extends OrderWithDelivery & { timeline?: Array<Record<string, unknown>> }>(order: T) {
  if (!order.delivery || !isSubscriptionExpired(order.delivery.expiresAt)) return order
  return {
    ...order,
    delivery: {
      ...order.delivery,
      content: null,
      structuredContent: null,
      // 交付附言常被商家用来放账号/说明——与 content 同级遮蔽（复审 P2-1）。
      publicNote: null,
      contentMasked: true,
    },
    // 交付事件的 publicNote 与交付附言同源同值（fulfillment 同时写两处），
    // 只遮一处等于没遮：到期后交付类事件的附言一并置空，进度类事件保留。
    ...(Array.isArray(order.timeline)
      ? {
          timeline: order.timeline.map(event =>
            (event as { toStatus?: string }).toStatus === 'delivered'
              ? { ...event, publicNote: null }
              : event
          ),
        }
      : {}),
  }
}

function omitDeliveryContent<T extends OrderWithDelivery>(order: T) {
  if (!order.delivery) return order

  // P4b：structuredContent 的值与 content 同一敏感级别，列表一并剥离。
  const { content: _content, structuredContent: _structured, ...delivery } = order.delivery
  return {
    ...order,
    delivery,
  }
}

/**
 * 购买前表单答案与 DeliveryRecord.content 同一敏感级别：只允许出现在
 * 买家/商家/管理员的订单详情里。列表接口一律剥离（定义快照一并剥离，
 * 列表不需要渲染表单）。
 */
function omitPurchaseForm<T extends Record<string, unknown>>(order: T) {
  const { purchaseFormSnapshot: _s, purchaseFormAnswers: _a, ...rest } = order
  return rest
}

function omitProductContentSnapshot<T extends Record<string, unknown>>(order: T) {
  const { productContentSnapshot: _snapshot, ...rest } = order
  return rest
}

/**
 * P7b：自动开通任务的两套投影——绝不整表透传（`leaseToken`/`webhookConfigId`
 * 是内部租约与配置指针，泄露即破坏至少一次语义的安全边界）。
 * - 商家/管理员：任务态徽标 + 脱敏诊断码（`lastError` 建表即只存诊断码，非
 *   远端响应体）+ 尝试次数/下次重试时刻，供人工介入判断。
 * - 买家:只需"自动开通中"提示态——pending 折叠为一个布尔,不出诊断码/次数。
 */
type ProvisionTaskShape = {
  status?: string | null
  attempts?: number | null
  lastError?: string | null
  lastHttpStatus?: number | null
  nextAttemptAt?: unknown
  merchantNotifiedAt?: unknown
  updatedAt?: unknown
} & Record<string, unknown>

function withProvisionStatusForStaff<T extends Record<string, unknown>>(order: T) {
  const { provisionTask, ...rest } = order as T & { provisionTask?: ProvisionTaskShape | null }
  if (!provisionTask) return rest
  return {
    ...rest,
    provisionTask: {
      status: provisionTask.status ?? null,
      attempts: provisionTask.attempts ?? 0,
      lastError: provisionTask.lastError ?? null,
      lastHttpStatus: provisionTask.lastHttpStatus ?? null,
      nextAttemptAt: provisionTask.nextAttemptAt ?? null,
      merchantNotifiedAt: provisionTask.merchantNotifiedAt ?? null,
      updatedAt: provisionTask.updatedAt ?? null,
    },
  }
}

function withProvisionStatusForBuyer<T extends Record<string, unknown>>(order: T) {
  const { provisionTask, ...rest } = order as T & { provisionTask?: ProvisionTaskShape | null }
  // pending 才透出提示态;成功=已交付走既有交付渲染,降级=普通人工 processing。
  return { ...rest, provisionPending: provisionTask?.status === 'pending' }
}

/**
 * Staff executor projection: Faka keeps its legacy id projection; generic jobs
 * and current Offer bindings become a boolean, without task inputs or leases.
 */
type FakaBridgeTaskShape = { id?: unknown } & Record<string, unknown>
type TaskDiagnosticsShape = {
  id?: number
  status?: string
  attempts?: number
  cancelRequested?: boolean
  revokeStatus?: string | null
  revokedAt?: Date | null
  leaseUntil?: Date | null
  providerId?: string
}

/**
 * Whitelisted task state for staff triage. Payloads, SKUs, emails, lease
 * tokens and supplier credentials never leave the task row.
 */
function taskDiagnostics(kind: 'xboard' | 'plugin', task: TaskDiagnosticsShape | null | undefined) {
  if (!task || task.status === undefined) return null
  return {
    kind,
    taskId: task.id ?? null,
    status: task.status,
    attempts: task.attempts ?? null,
    cancelRequested: task.cancelRequested ?? false,
    revokeStatus: task.revokeStatus ?? null,
    revokedAt: task.revokedAt ?? null,
    leaseActive: task.leaseUntil != null && task.leaseUntil > new Date(),
    ...(task.providerId ? { providerId: task.providerId } : {}),
  }
}

/**
 * Mirrors admin/fulfillmentReview.ts guards so the page shows only actions the
 * backend can accept. "recheck_cancel" re-assesses cancellation; it never
 * re-runs delivery.
 */
export function fulfillmentReviewActions(order: {
  status?: unknown
  delivery?: unknown
  deliveryFieldsSnapshot?: unknown
  optionalFakaTaskPresent?: boolean
  cancelRequestedAt?: unknown
  externalFulfillmentProvider?: string | null
  fakaBridgeTask?: TaskDiagnosticsShape | null
  fulfillmentJob?: TaskDiagnosticsShape | null
  provisionTask?: { status?: string; leaseUntil?: Date | null } | null
}): Array<'recheck_cancel' | 'confirm_cancelled' | 'confirm_delivered'> {
  if (!['pending', 'processing'].includes(String(order.status)) || order.delivery) return []
  if (!order.cancelRequestedAt && !order.externalFulfillmentProvider && !order.fakaBridgeTask && !order.fulfillmentJob && !order.provisionTask) return []
  const tasks = [order.fakaBridgeTask, order.fulfillmentJob, order.provisionTask]
  const canConfirm = Boolean(order.cancelRequestedAt) && !order.fakaBridgeTask
    && (!order.externalFulfillmentProvider || order.externalFulfillmentProvider === order.fulfillmentJob?.providerId)
    && order.fulfillmentJob?.status !== 'succeeded' && order.provisionTask?.status !== 'succeeded'
    && !tasks.some(task => task?.leaseUntil != null && task.leaseUntil > new Date())
  return [
    'recheck_cancel',
    ...(canConfirm ? ['confirm_cancelled' as const] : []),
    ...(canConfirmExternalDelivery({ ...order, fakaBridgeTask: order.fakaBridgeTask || order.optionalFakaTaskPresent })
      ? ['confirm_delivered' as const] : []),
  ]
}
type ProductWithCatalogLink = {
  externalCatalogLink?: unknown
} & Record<string, unknown>

function withExternalFulfillmentForStaff<T extends Record<string, unknown>>(order: T) {
  const raw = order as T & {
    fakaBridgeTask?: FakaBridgeTaskShape | null
    fulfillmentJob?: ({ id: number } & TaskDiagnosticsShape) | null
    offer?: { externalIntegration: string | null } | null
    product?: ProductWithCatalogLink | null
    optionalFakaTaskPresent?: boolean
  }
  const { fakaBridgeTask, fulfillmentJob, offer, product, externalFulfillmentProvider, optionalFakaTaskPresent, ...rest } = raw

  let nextProduct = product
  if (product) {
    const { externalCatalogLink, ...productRest } = product
    nextProduct = { ...productRest, fakaBridge: Boolean(externalCatalogLink) }
  }

  const projectedTask =
    fakaBridgeTask == null
      ? fakaBridgeTask
      : { id: typeof fakaBridgeTask.id === 'number' ? fakaBridgeTask.id : undefined }

  return {
    ...rest,
    externalFulfillment: Boolean(offer?.externalIntegration || fulfillmentJob || externalFulfillmentProvider || fakaBridgeTask),
    fulfillmentDiagnostics: taskDiagnostics('xboard', fakaBridgeTask as TaskDiagnosticsShape | null)
      ?? taskDiagnostics('plugin', fulfillmentJob as TaskDiagnosticsShape | null),
    fulfillmentReviewActions: fulfillmentReviewActions({
      ...(raw as Record<string, unknown>),
      optionalFakaTaskPresent,
      fakaBridgeTask: fakaBridgeTask as TaskDiagnosticsShape | null,
      fulfillmentJob: fulfillmentJob as TaskDiagnosticsShape | null,
    } as Parameters<typeof fulfillmentReviewActions>[0]),
    ...(product !== undefined ? { product: nextProduct } : {}),
    ...(fakaBridgeTask !== undefined ? { fakaBridgeTask: projectedTask } : {}),
  }
}

export function serializeUserOrderList<T extends OrderWithDelivery>(order: T) {
  // P6a：列表行透出 expiresAt/expired 供「已过期」徽标；内容照旧剥离。
  return omitProductContentSnapshot(
    omitPurchaseForm(omitDeliveryContent(withDeliveryExpiry(withUserOrderContract(order, false)))),
  )
}

export function serializeUserOrderDetail<T extends OrderWithDelivery>(order: T) {
  // P6a：买家详情到期遮蔽（仅买家视角；商家/管理员序列化不做遮蔽）。
  // P7b：pending 任务折叠为 provisionPending 布尔（原始任务行不透传给买家）。
  return withProvisionStatusForBuyer(maskExpiredDeliveryForBuyer(withDeliveryExpiry(withUserOrderContract(order, true))))
}

export function serializeMerchantOrder<T extends OrderWithDelivery>(order: T) {
  // 列表与详情共用：默认剥离表单，详情在调用侧显式回填（履约依据）。
  // P7b：任务行安全投影（徽标 + 脱敏诊断码；leaseToken 等内部字段不透传）。
  return withMaskedBuyerEmail(withProvisionStatusForStaff(omitPurchaseForm(omitDeliveryContent(withProductDisplaySnapshot(normalizeFulfillmentFields(order))))))
}

/**
 * Merchants identify buyers by order, not address (Owner 2026-11-29). Contact
 * details a fulfilment needs come from the purchase form; server-side search by
 * email still matches the full address.
 */
function withMaskedBuyerEmail<T extends object>(order: T): T {
  const user = (order as { user?: { email?: unknown } | null }).user
  if (!user || typeof user.email !== 'string') return order
  return { ...order, user: { ...user, email: maskEmail(user.email) } }
}

export function serializeAdminOrderList<T extends OrderWithDelivery>(order: T) {
  // P6：仲裁上下文透出 expiresAt/expired（到期裁决在服务端）；内容照旧剥离。
  // P7b：列表徽标走同一安全投影（复审 P2：service select + 序列化两侧对齐）。
  return withProvisionStatusForStaff(omitPurchaseForm(omitDeliveryContent(withDeliveryExpiry(withProductDisplaySnapshot(normalizeFulfillmentFields(order))))))
}

export function serializeAdminOrderDetail<T extends OrderWithDelivery>(order: T) {
  // P7b：仲裁上下文透出任务态（同商家的安全投影，禁止整表透传）。
  // External executors are identified without exposing task payloads or credentials.
  return withProvisionStatusForStaff(
    withExternalFulfillmentForStaff(withDeliveryExpiry(withProductDisplaySnapshot(normalizeFulfillmentFields(order)))),
  )
}
