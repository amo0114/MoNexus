import type { MerchantOrder } from '../../types/merchant'
import type { UserOrderDetail } from '../../types/order'

export type StageTone = 'info' | 'warning' | 'success' | 'neutral'
export type StepState = 'done' | 'current' | 'issue' | 'todo'

export interface OrderStage {
  tone: StageTone
  title: string
  /** Plain-text explanation: what happens next and what a deadline means. */
  description: string
  /** The deadline the countdown runs to (ISO); null = nothing time-boxed. */
  deadline: string | null
  /** Start of the deadline window, for the elapsed bar; null = no bar. */
  windowStart: string | null
  /** One state per BUYER_STEPS entry; null = the order left the normal flow (refunds). */
  steps: StepState[] | null
}

export const BUYER_STEPS = ['下单', '商家接单', '交付', '验收完成'] as const

export function formatOrderDate(iso?: string | null) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const HOUR = 3_600_000

export function remainingText(deadline: string | null, now = Date.now()): string | null {
  if (!deadline) return null
  const left = new Date(deadline).getTime() - now
  if (Number.isNaN(left)) return null
  if (left <= 0) return '已到期'
  if (left >= 48 * HOUR) return `剩余 ${Math.floor(left / (24 * HOUR))} 天`
  if (left >= HOUR) return `剩余 ${Math.floor(left / HOUR)} 小时`
  return `剩余 ${Math.max(1, Math.floor(left / 60_000))} 分钟`
}

/** Share of the window still left (0–1), or null when the window is unknown. */
export function remainingRatio(start: string | null, deadline: string | null, now = Date.now()): number | null {
  if (!start || !deadline) return null
  const from = new Date(start).getTime()
  const to = new Date(deadline).getTime()
  if (!(to > from)) return null
  return Math.min(1, Math.max(0, (to - now) / (to - from)))
}

function lastEventAt(order: UserOrderDetail, toStatus: string): string | null {
  const events = (order.timeline ?? []).filter((e) => e.toStatus === toStatus && e.createdAt)
  return events.length ? events[events.length - 1]!.createdAt : null
}

const REFUND_REASON: Record<string, string> = {
  buyer_cancelled: '你取消了订单。',
  accept_timeout: '商家超时未接单，订单已自动取消。',
  seller_unfulfillable: '商家无法履约，订单已取消。',
  merchant_no_response: '商家逾期未回应投诉，订单已取消。',
  provider_failed: '自动开通未成功，订单已取消。',
  cancel_requested: '已按你的取消申请完成核对。',
}

/** What the buyer is looking at right now, derived only from server-owned order fields. */
export function deriveOrderStage(order: UserOrderDetail): OrderStage {
  const manual = order.deliveryMode === 'manual_service'
  switch (order.status) {
    case 'pending':
      if (order.cancelRequestedAt) {
        return {
          tone: 'neutral', title: '取消处理中', deadline: null, windowStart: null, steps: ['done', 'current', 'todo', 'todo'],
          description: '取消处理中：正在核对外部履约结果；确认未生效或已撤销后退还积分，如已开通则按实际结果处理。',
        }
      }
      return {
        tone: 'info',
        title: order.provisionPending ? '正在自动开通' : '等待商家接单',
        deadline: order.acceptBy ?? null,
        windowStart: order.acceptBy ? order.createdAt ?? null : null,
        steps: ['done', 'current', 'todo', 'todo'],
        description: order.acceptBy
          ? `订单需在 ${formatOrderDate(order.acceptBy)} 前开始处理，超时将自动取消并退还积分；开始处理前你也可以随时取消。`
          : '订单已提交，正在等待处理。',
      }
    case 'processing': {
      const overdue = Boolean(order.fulfillmentDeadline) && new Date(order.fulfillmentDeadline!).getTime() < Date.now()
      return {
        tone: overdue ? 'warning' : 'info',
        title: order.provisionPending ? '正在自动开通' : overdue ? '商家已超过履约期限' : '商家正在处理',
        deadline: order.fulfillmentDeadline ?? null,
        windowStart: order.fulfillmentDeadline ? lastEventAt(order, 'processing') : null,
        steps: ['done', 'done', 'current', 'todo'],
        description: order.provisionPending
          ? '系统正在为你自动开通，完成后会通知你。'
          : order.fulfillmentDeadline
            ? overdue
              ? `商家承诺在 ${formatOrderDate(order.fulfillmentDeadline)} 前交付，目前已逾期，你可以投诉超时。`
              : `商家承诺在 ${formatOrderDate(order.fulfillmentDeadline)} 前交付，最新进度见下方交付内容。`
            : '商家正在处理，最新进度见下方交付内容。',
      }
    }
    case 'delivered':
    case 'completed':
      return {
        tone: manual ? 'warning' : 'info',
        title: manual ? '商家已交付，请核对后验收' : '已交付，请确认收货',
        deadline: order.acceptanceBy ?? null,
        windowStart: order.acceptanceBy ? order.delivery?.deliveredAt ?? lastEventAt(order, 'delivered') : null,
        steps: ['done', 'done', 'done', 'current'],
        description: order.acceptanceBy
          ? `请在 ${formatOrderDate(order.acceptanceBy)} 前确认收货或提出异议，逾期将自动完成订单并结算给商家。`
          : '核对交付内容无误后确认收货，积分会结算给商家。',
      }
    case 'disputed':
      if (order.disputeEscalatedAt) {
        return {
          tone: 'neutral', title: '平台正在裁决', deadline: null, windowStart: null, steps: ['done', 'done', 'issue', 'todo'],
          description: '已提交平台裁决，平台会根据双方情况决定退款或继续履约，结果会通知你。期间积分保持冻结。',
        }
      }
      if (order.remedyProposedAt) {
        return {
          tone: 'warning', title: '商家提出了补救方案，请确认',
          deadline: order.remedyRespondBy ?? null, windowStart: order.remedyProposedAt,
          steps: ['done', 'done', 'issue', 'todo'],
          description: `请在 ${formatOrderDate(order.remedyRespondBy)} 前接受或拒绝，逾期视为接受。接受后订单继续履约；拒绝则交给平台裁决。`,
        }
      }
      return {
        tone: 'warning', title: '争议处理中，等待商家回应',
        deadline: order.disputeRespondBy ?? null, windowStart: order.disputeRespondBy ? lastEventAt(order, 'disputed') : null,
        steps: ['done', 'done', 'issue', 'todo'],
        description: order.disputeRespondBy
          ? `等待商家在 ${formatOrderDate(order.disputeRespondBy)} 前给出补救方案；未交付的订单逾期未回应将自动全额退款，已交付的订单将提交平台裁决。`
          : '争议处理中，结果会通知你。期间积分保持冻结。',
      }
    case 'closed':
      return {
        tone: 'success', title: '订单已完成', deadline: null, windowStart: null, steps: ['done', 'done', 'done', 'done'],
        description: '订单已完成，积分已结算给商家。',
      }
    case 'refunded':
      return {
        tone: 'neutral', title: '订单已退款', deadline: null, windowStart: null, steps: null,
        description: `${(order.resolutionReason && REFUND_REASON[order.resolutionReason]) || ''}冻结积分已按规则退还（账户余额以个人中心积分流水为准）。`,
      }
    default:
      return { tone: 'neutral', title: '订单详情', deadline: null, windowStart: null, steps: null, description: '' }
  }
}

export function pointsStateLabel(order: UserOrderDetail): string {
  if (order.status === 'refunded') return '已退回'
  if (order.status === 'closed') return '已结算'
  return typeof order.holdingPoints === 'number' && order.holdingPoints > 0 ? '冻结中' : '已支付'
}

const ROLE_LABEL = {
  buyer: { merchant: '商家', user: '你', admin: '平台', system: '系统' },
  merchant: { merchant: '你', user: '买家', admin: '平台', system: '系统' },
} as const
const STATUS_ACTION: Record<string, string> = {
  pending: '下单', processing: '开始处理', delivered: '已交付', disputed: '提出争议',
  refunded: '订单退款', closed: '订单完成', completed: '已交付',
}

/** Human wording for a timeline row ("商家 · 已交付") instead of "状态变更为 …". */
export function describeEvent(event: { actorRole: string; toStatus: string }, perspective: 'buyer' | 'merchant' = 'buyer'): string {
  const roles: Record<string, string> = ROLE_LABEL[perspective]
  return `${roles[event.actorRole] ?? '系统'} · ${STATUS_ACTION[event.toStatus] ?? event.toStatus}`
}

export const MERCHANT_STEPS = ['接单', '交付', '买家验收', '结算'] as const

/** The merchant-side counterpart of deriveOrderStage: what the seller has to do next. */
export function deriveMerchantStage(order: MerchantOrder): OrderStage {
  switch (order.status) {
    case 'pending':
      return {
        tone: order.provisionTask ? 'info' : 'warning',
        title: order.provisionTask ? '自动开通处理中' : '新订单，等你接单',
        deadline: order.acceptBy ?? null,
        windowStart: order.acceptBy ? order.createdAt : null,
        steps: ['current', 'todo', 'todo', 'todo'],
        description: order.acceptBy
          ? `需在 ${formatOrderDate(order.acceptBy)} 前开始履约，超时订单自动取消并退款给买家。`
          : '请尽快开始履约。',
      }
    case 'processing':
      return {
        tone: order.slaExceeded ? 'warning' : 'info',
        title: order.slaExceeded ? '已超过履约期限，请尽快发货' : order.fulfillmentDeadline ? `请在 ${formatOrderDate(order.fulfillmentDeadline)} 前发货` : '请尽快发货',
        deadline: order.fulfillmentDeadline ?? null,
        windowStart: null,
        steps: ['done', 'current', 'todo', 'todo'],
        description: order.slaExceeded
          ? '买家可以投诉超时；投诉后你需在 48 小时内给出补救方案。'
          : '发货后买家会收到通知并验收；买家逾期未验收将自动完成并结算。',
      }
    case 'delivered':
    case 'completed':
      return {
        tone: 'neutral', title: '已发货，等待买家验收', deadline: null, windowStart: null,
        steps: ['done', 'done', 'current', 'todo'],
        description: '买家验收通过或到期自动验收后，积分进入你的结算。买家有异议会进入争议，你会收到通知。',
      }
    case 'disputed': {
      const steps: StepState[] = order.delivery ? ['done', 'done', 'issue', 'todo'] : ['done', 'issue', 'todo', 'todo']
      if (order.disputeEscalatedAt) {
        return { tone: 'neutral', title: '平台裁决中', deadline: null, windowStart: null, steps, description: '争议已提交平台裁决，结果会通知你。' }
      }
      if (order.remedyProposedAt) {
        return {
          tone: 'neutral', title: '补救方案已提交，等待买家确认',
          deadline: order.remedyRespondBy ?? null, windowStart: order.remedyProposedAt, steps,
          description: '买家接受则订单回到待发货；拒绝则交给平台裁决；逾期未回应视为接受。',
        }
      }
      return {
        tone: 'warning', title: '买家发起争议，请回应',
        deadline: order.disputeRespondBy ?? null, windowStart: null, steps,
        description: '提出补救方案后由买家决定接受或拒绝。逾期未回应：未交付的订单会自动全额退款给买家，已交付的订单将提交平台裁决。',
      }
    }
    case 'closed':
      return {
        tone: 'success', title: '订单已完成', deadline: null, windowStart: null,
        steps: order.settlement?.status === 'settled' ? ['done', 'done', 'done', 'done'] : ['done', 'done', 'done', 'current'],
        description: order.settlement?.status === 'settled' ? '结算已完成。' : '结算金额会计入结算批次，可在「结算管理」查看。',
      }
    case 'refunded':
      return { tone: 'neutral', title: '订单已退款', deadline: null, windowStart: null, steps: null, description: '积分已退还买家，本单不产生结算。' }
    default:
      return { tone: 'neutral', title: '订单详情', deadline: null, windowStart: null, steps: null, description: '' }
  }
}
