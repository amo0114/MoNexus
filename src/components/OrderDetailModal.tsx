import { useState, useRef, useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useIsMobileViewport } from '../hooks/useMediaQuery'
import { useOrderRenewal } from '../hooks/useOrderRenewal'
import PointCoin from './ui/PointCoin'
import {
  Copy,
  Check,
  EyeOff,
  MessageSquarePlus,
  Package,
  Store,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react'
import { UserOrderDetail } from '../types/order'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import { getAuthSessionScopeKey } from '../auth/sessionContext'
import { captureFeedbackOwner, showCompletionActivity } from '../lib/completionFeedback'
import { disputeOrder, closeOrder, cancelOrder, fileOverdueComplaint, answerRemedy } from '../api/orders'
import { OwnReview } from '../api/reviews'
import RegistryPill from './ui/RegistryPill'
import DeliveryContent from './DeliveryContent'
import SafeImage from './ui/SafeImage'
import StarRating from './ui/StarRating'
import ReviewDialog from './ReviewDialog'
import FollowUpDialog from './reviews/FollowUpDialog'
import { moderationReasonLabel, REVIEW_TAG_MAP, type ReviewTagCode } from '../domain/reviews'
import PurchaseModal from './PurchaseModal'
import SuccessModal from './SuccessModal'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from './ui/Dialog'
import { copyToClipboard } from '../utils/clipboard'
import { formatOrderRef } from '../utils/governance'
import { formatCapBpsPercent } from '../lib/pointBuckets'
import { formatDate } from '../utils/datetime'
import { getOpenConversation } from '../api/support'
import {
  DEFAULT_TICKET_RETURN,
  prepareSupportReturnStateForPush,
  readBrowserHistoryIdx,
} from '../utils/supportReturnNavigation'
import CollapsibleSection from './orders/CollapsibleSection'
import OrderProgressSteps from './orders/OrderProgressSteps'
import OrderStageCard from './orders/OrderStageCard'
import { BUYER_STEPS, deriveOrderStage, describeEvent, formatOrderDate, pointsStateLabel } from './orders/orderStage'

interface OrderDetailModalProps {
  order: UserOrderDetail
  /** Owning auth session scope key. Defaults to the logged-in session at mount. */
  ownerSessionKey?: string | null
  initialReviewModal?: 'review' | 'followUp' | null
  onClose: () => void
  /** Called after a successful dispute/close/review mutation so the parent can reload lists. */
  onUpdated?: () => void
}

type OrderAction = 'dispute' | 'close' | 'cancel' | 'complain' | 'accept_remedy' | 'reject_remedy'

type OrderActionCopy = { title: string; description: string; confirmLabel: string; successTitle: string }

const ACTION_COPY: Record<OrderAction, OrderActionCopy> = {
  dispute: {
    title: '发起争议',
    description: '确认要发起争议吗？这会暂停该订单的结算，平台与商家将介入处理。',
    confirmLabel: '确认发起争议',
    successTitle: '争议已提交',
  },
  close: {
    title: '确认收货',
    description: '确认后订单完成，积分结算给商家，之后不可再发起争议。',
    confirmLabel: '确认收货',
    successTitle: '已确认收货',
  },
  cancel: {
    title: '取消订单',
    description: '确认后会核对订单是否已开始处理；未生效或已撤销后退还冻结积分，结果未知时需继续等待核对。',
    confirmLabel: '确认取消订单',
    successTitle: '订单已取消，积分已退还',
  },
  complain: {
    title: '投诉履约超时',
    description: '商家已超过履约期限仍未交付。投诉后订单进入争议，商家须在 48 小时内给出补救方案；逾期未回应将自动全额退款。',
    confirmLabel: '确认投诉',
    successTitle: '投诉已提交，等待商家回应',
  },
  accept_remedy: {
    title: '接受补救方案',
    description: '接受后争议结束，订单回到履约流程，积分继续冻结至完成。',
    confirmLabel: '确认接受',
    successTitle: '已接受补救方案',
  },
  reject_remedy: {
    title: '拒绝补救方案',
    description: '拒绝后争议将提交平台裁决，平台会根据双方情况决定退款或继续履约。',
    confirmLabel: '确认拒绝',
    successTitle: '已提交平台裁决',
  },
}

/**
 * P6b：人工服务订单在 delivered 时复用 close/dispute 语义作显式验收，
 * 仅措辞不同（决策 ③）——close = 验收通过，dispute = 验收异议。
 */
const ACCEPTANCE_ACTION_COPY: Record<OrderAction, OrderActionCopy> = {
  dispute: {
    title: '验收异议',
    description: '确认对履约结果提出异议吗？这会暂停该订单的结算，平台与商家将介入处理。',
    confirmLabel: '确认提出异议',
    successTitle: '验收异议已提交',
  },
  close: {
    title: '验收通过',
    description: '确认验收通过？确认后订单关闭并结算给商家。',
    confirmLabel: '确认验收通过',
    successTitle: '验收已通过',
  },
  cancel: {
    title: '取消订单',
    description: '确认后会核对订单是否已开始处理；未生效或已撤销后退还冻结积分，结果未知时需继续等待核对。',
    confirmLabel: '确认取消订单',
    successTitle: '订单已取消，积分已退还',
  },
  complain: {
    title: '投诉履约超时',
    description: '商家已超过履约期限仍未交付。投诉后订单进入争议，商家须在 48 小时内给出补救方案；逾期未回应将自动全额退款。',
    confirmLabel: '确认投诉',
    successTitle: '投诉已提交，等待商家回应',
  },
  accept_remedy: {
    title: '接受补救方案',
    description: '接受后争议结束，订单回到履约流程，积分继续冻结至完成。',
    confirmLabel: '确认接受',
    successTitle: '已接受补救方案',
  },
  reject_remedy: {
    title: '拒绝补救方案',
    description: '拒绝后争议将提交平台裁决，平台会根据双方情况决定退款或继续履约。',
    confirmLabel: '确认拒绝',
    successTitle: '已提交平台裁决',
  },
}

/** Buyer-facing source wording: only recharge vs reward is meaningful to a buyer. */
function paymentSourceText(composition: UserOrderDetail['paymentComposition']): string | null {
  if (!composition) return null
  const recharge = composition.recharge ?? 0
  const reward = composition.reward ?? 0
  const other = Object.entries(composition)
    .filter(([origin]) => origin !== 'recharge' && origin !== 'reward')
    .reduce((sum, [, points]) => sum + (points ?? 0), 0)
  const parts = [
    recharge ? `充值积分 ${recharge}` : null,
    reward ? `奖励积分 ${reward}` : null,
    other ? `其他积分 ${other}` : null,
  ].filter(Boolean)
  return parts.length > 1 || (parts.length === 1 && !other) ? parts.join('，') : null
}

type ReviewDialogState =
  | { mode: 'create'; initial?: undefined }
  | {
      mode: 'edit'
      initial: {
        rating: number
        comment: string | null
        isAnonymous?: boolean
        tagCodes?: ReviewTagCode[]
      }
    }

export default function OrderDetailModal({ order: initialOrder, ownerSessionKey, initialReviewModal = null, onClose, onUpdated }: OrderDetailModalProps) {
  const navigate = useNavigate()
  const location = useLocation()
  const isMobileViewport = useIsMobileViewport()
  const showToast = useAppStore((s) => s.showToast)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const capturedOwnerSessionKeyRef = useRef<string | null>(
    ownerSessionKey !== undefined ? ownerSessionKey : currentSessionKey,
  )
  const effectiveOwnerSessionKey =
    ownerSessionKey !== undefined ? ownerSessionKey : capturedOwnerSessionKeyRef.current
  const sessionRevokedRef = useRef(false)
  if (effectiveOwnerSessionKey === null || currentSessionKey !== effectiveOwnerSessionKey) {
    sessionRevokedRef.current = true
  }
  const sessionAuthorized =
    !sessionRevokedRef.current
    && effectiveOwnerSessionKey !== null
    && currentSessionKey === effectiveOwnerSessionKey

  const modalMountedRef = useRef(true)
  const contactNavSeqRef = useRef(0)
  const latestLocationKeyRef = useRef(location.key)
  const activeOrderIdRef = useRef(initialOrder.id)
  if (latestLocationKeyRef.current !== location.key || activeOrderIdRef.current !== initialOrder.id) {
    contactNavSeqRef.current += 1
    latestLocationKeyRef.current = location.key
    activeOrderIdRef.current = initialOrder.id
  }
  useEffect(() => {
    modalMountedRef.current = true
    return () => {
      modalMountedRef.current = false
      contactNavSeqRef.current += 1
    }
  }, [])
  useEffect(() => {
    if (!sessionAuthorized) {
      contactNavSeqRef.current += 1
    }
  }, [sessionAuthorized])

  // An order has at most one open conversation per buyer: reopen it rather than start another.
  // P1-04: capture session, route key, history idx & request generation at click time so
  // late responses after modal close, route leave, account switch, or re-click never navigate.
  async function contactMerchant(orderId: number) {
    if (!sessionAuthorized) return
    const reqSeq = ++contactNavSeqRef.current
    const originSessionKey = effectiveOwnerSessionKey
    const originLocationKey = location.key
    const originPathname = location.pathname
    const originSearch = location.search
    const originIdx = readBrowserHistoryIdx()
    const existing = await getOpenConversation(orderId).catch(() => null)
    if (
      !modalMountedRef.current
      || reqSeq !== contactNavSeqRef.current
      || activeOrderIdRef.current !== orderId
      || latestLocationKeyRef.current !== originLocationKey
      || getAuthSessionScopeKey(useAuthStore.getState()) !== originSessionKey
      || readBrowserHistoryIdx() !== originIdx
    ) {
      return
    }
    const returnState = prepareSupportReturnStateForPush({
      location: { pathname: originPathname, search: originSearch },
      currentSessionKey: originSessionKey,
      allowHistoryBack: true,
      defaultSupportLabel: DEFAULT_TICKET_RETURN.returnLabel,
      capturedOriginIdx: originIdx,
    })
    navigate(
      existing ? `/support/${existing}` : `/support/new?to=merchant&orderId=${orderId}`,
      returnState ? { state: returnState } : undefined,
    )
  }

  function contactPlatform(orderId: number) {
    if (!sessionAuthorized) return
    contactNavSeqRef.current += 1
    const returnState = prepareSupportReturnStateForPush({
      location: { pathname: location.pathname, search: location.search },
      currentSessionKey: effectiveOwnerSessionKey,
      allowHistoryBack: true,
      defaultSupportLabel: DEFAULT_TICKET_RETURN.returnLabel,
    })
    navigate(
      `/support/new?category=order&orderId=${orderId}`,
      returnState ? { state: returnState } : undefined,
    )
  }

  // The parent replaces this authoritative REST projection after realtime or
  // fallback invalidation. Keeping the first prop in useState freezes an open
  // modal forever even while the list has already converged.
  const order = initialOrder
  const [loadingAction, setLoadingAction] = useState<OrderAction | null>(null)
  const actionPending = useRef(false)
  const [confirmAction, setConfirmAction] = useState<OrderAction | null>(null)
  const [review, setReview] = useState<OwnReview | null>(initialOrder.review ?? null)
  // Lock create/edit intent & initial values at the moment the dialog opens so a background
  // order refresh never silently turns an in-progress new review into an edit (PUT).
  const [reviewDialogState, setReviewDialogState] = useState<ReviewDialogState | null>(
    () => (initialReviewModal === 'review' && Boolean(initialOrder.canReview) && !initialOrder.review
      ? { mode: 'create' }
      : null),
  )
  const [followUpOpen, setFollowUpOpen] = useState(
    () => initialReviewModal === 'followUp' && initialOrder.review?.canFollowUp === true,
  )

  useEffect(() => {
    setReview(initialOrder.review ?? null)
  }, [initialOrder.review])
  const {
    renewInfo, renewLoading, renewSubmitting, renewSuccess,
    startRenew, handleRenewConfirm, closeRenewCheckout, closeRenewSuccess,
  } = useOrderRenewal({ orderId: order.id, productName: order.product.name, isMobileViewport, onClose, onUpdated })

  const [copiedContent, setCopiedContent] = useState(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [copiedOrderId, setCopiedOrderId] = useState(false)
  const orderIdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      if (orderIdTimerRef.current) clearTimeout(orderIdTimerRef.current)
    }
  }, [])

  const isSameSession = () =>
    effectiveOwnerSessionKey !== null
    && getAuthSessionScopeKey(useAuthStore.getState()) === effectiveOwnerSessionKey

  async function copyContent() {
    if (!isSameSession()) return
    const textToCopy = order.delivery?.content?.trim()
    if (!textToCopy) return
    const success = await copyToClipboard(textToCopy)
    if (!isSameSession()) return
    if (success) {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      setCopiedContent(true)
      copyTimerRef.current = setTimeout(() => setCopiedContent(false), 2000)
      showToast('发货信息已复制')
    } else {
      showToast('复制失败，请长按或手动选中文本复制', 'error')
    }
  }

  async function copyOrderId() {
    if (!order.id || !isSameSession()) return
    const success = await copyToClipboard(String(order.id))
    if (!isSameSession()) return
    if (success) {
      if (orderIdTimerRef.current) clearTimeout(orderIdTimerRef.current)
      setCopiedOrderId(true)
      orderIdTimerRef.current = setTimeout(() => setCopiedOrderId(false), 2000)
      showToast('订单号已复制')
    }
  }

  async function executeAction(action: OrderAction) {
    if (actionPending.current || !isSameSession()) return
    actionPending.current = true
    const isCurrent = captureFeedbackOwner()
    setConfirmAction(null)
    setLoadingAction(action)
    try {
      if (action === 'dispute') await disputeOrder(order.id)
      if (action === 'close') await closeOrder(order.id)
      const cancelPending = action === 'cancel' && (await cancelOrder(order.id)) === 'pending'
      if (action === 'complain') await fileOverdueComplaint(order.id)
      if (action === 'accept_remedy' || action === 'reject_remedy') await answerRemedy(order.id, action === 'accept_remedy')
      if (!isCurrent() || !isSameSession()) return
      onUpdated?.()
      // PR-3 复审：dispute 仍是关注态、close 移出关注态——realtime 关闭时
      // 本地动作也要立即收敛权威计数。
      void useAppStore.getState().refreshOrderAttention()
      onClose()
      showCompletionActivity({
        title: cancelPending ? '取消处理中，等待核对履约结果' : actionCopy[action].successTitle,
        message: '操作成功',
        subtitle: `订单 ${formatOrderRef(order.orderNo, order.id)} · ${order.product.name}`,
        groupKey: `buyer:order:${order.id}`,
        actionLabel: '查看订单',
        onAction: () => navigate(`/orders?focus=${order.id}`),
      })
    } catch (e: any) {
      if (isCurrent() && isSameSession()) showToast(e.response?.data?.error?.message || '操作失败', 'error')
    } finally {
      actionPending.current = false
      setLoadingAction(null)
    }
  }

  // 争议中不再提供「结束订单」：那会撤销争议并把积分结算给商家，名字与后果不符（Owner 2026-11-29 设计决定）。
  const canDispute = order.status === 'delivered'
  const canClose = order.status === 'delivered'
  const canCancel = order.status === 'pending' && !order.cancelRequestedAt
  const confirmDialogId = confirmAction === 'close' ? 'close-order-dialog' : confirmAction === 'cancel' ? 'cancel-order-dialog' : `${confirmAction ?? 'dispute'}-dialog`
  const canComplain = order.status === 'processing' && order.deliveryMode === 'manual_service'
    && (Boolean(order.delivery) || (Boolean(order.fulfillmentDeadline) && new Date(order.fulfillmentDeadline!).getTime() < Date.now()))
  const canAnswerRemedy = order.status === 'disputed' && Boolean(order.remedyProposedAt) && !order.disputeEscalatedAt
  // P6b：人工服务订单 delivered 阶段以「验收」措辞呈现关闭/争议（disputed 阶段保持原措辞）。
  const isAcceptance = order.deliveryMode === 'manual_service' && order.status === 'delivered'
  const actionCopy = { ...(isAcceptance ? ACCEPTANCE_ACTION_COPY : ACTION_COPY),
    ...(order.status === 'processing' && order.delivery ? { complain: {
      title: '申请平台裁决', description: '本单已有交付记录。对补救履约有异议时，可重新提交争议，由平台裁决退款或继续履约。',
      confirmLabel: '提交平台裁决', successTitle: '已提交平台裁决',
    } } : {}),
  }
  // P6b：履约进度（merchant.progress 同态事件）单独倒序展示，避免与状态时间线混排重复。
  const progressEvents = (order.timeline ?? []).filter((e) => e.action === 'merchant.progress')
  const statusTimeline = (order.timeline ?? []).filter((e) => e.action !== 'merchant.progress')
  const canReview = !!order.canReview && !review
  const canEditReview = Boolean(
    review
    && review.status === 'visible'
    && (review.canEdit !== undefined
      ? review.canEdit
      : !review.editedAt && new Date(review.editableUntil) > new Date()),
  )
  const canFollowUpReview = Boolean(review && review.status === 'visible' && review.canFollowUp === true)
  const isRefunded = order.status === 'refunded'
  // P6a：订阅到期投影。expired 以服务端裁决为准，前端不自行推算。
  const subscriptionExpiresAt = order.delivery?.expiresAt ?? null
  const subscriptionExpired = order.delivery?.expired === true
  const contentMasked = order.delivery?.contentMasked === true
  const isSubscription = Boolean(
    order.product?.type?.includes('订阅') ||
    order.product?.name?.includes('订阅')
  )
  const deliverySlice = {
    content: contentMasked ? null : order.delivery?.content,
    contentType: order.delivery?.contentType,
    structuredContent: contentMasked ? null : order.delivery?.structuredContent,
    file: order.delivery?.file ?? null,
    expiresAt: subscriptionExpiresAt,
    expired: subscriptionExpired,
    contentMasked,
    orderId: order.id,
    orderStatus: order.status,
    isSubscription,
    provisionPending: Boolean(order.provisionPending),
    progress: progressEvents,
    bookingDate: order.bookingDate ?? null,
    ownerSessionKey: effectiveOwnerSessionKey,
    emptyLabel: contentMasked
      ? null
      : order.deliveryMode === 'manual_service'
        ? '履约中 / 待商家发货'
        : '暂无发货内容，请联系平台处理',
  }
  const showHolding =
    typeof order.holdingPoints === 'number' &&
    order.holdingPoints > 0 &&
    (order.status === 'pending' || order.status === 'processing' || order.status === 'disputed' || order.status === 'delivered')
  // 交付区只在确有内容（或进度、开通中、预约）时出现，不再用空占位占据首屏。
  const hasDeliverySection = Boolean(order.delivery || order.provisionPending || progressEvents.length > 0 || order.bookingDate)
  const stage = deriveOrderStage(order)
  const paymentSources = paymentSourceText(order.paymentComposition)

  if (!sessionAuthorized) {
    return null
  }

  type StageAction = { key: string; label: string; primary?: boolean; danger?: boolean; testId: string; onClick: () => void; pending?: boolean }
  const stageActions: StageAction[] = []
  if (canCancel) stageActions.push({ key: 'cancel', label: '取消订单', danger: true, testId: 'order-cancel-button', onClick: () => setConfirmAction('cancel'), pending: loadingAction === 'cancel' })
  if (canComplain) stageActions.push({ key: 'complain', label: actionCopy.complain.title, testId: 'order-complain-button', onClick: () => setConfirmAction('complain'), pending: loadingAction === 'complain' })
  if (canDispute) stageActions.push({ key: 'dispute', label: isAcceptance ? '验收异议' : '发起争议', testId: 'order-dispute-button', onClick: () => setConfirmAction('dispute'), pending: loadingAction === 'dispute' })
  if (canClose) stageActions.push({ key: 'close', label: isAcceptance ? '验收通过' : '确认收货', primary: true, testId: 'order-close-button', onClick: () => setConfirmAction('close'), pending: loadingAction === 'close' })
  if (canAnswerRemedy) {
    stageActions.push({ key: 'reject_remedy', label: '拒绝，交给平台裁决', testId: 'order-reject-remedy', onClick: () => setConfirmAction('reject_remedy'), pending: loadingAction === 'reject_remedy' })
    stageActions.push({ key: 'accept_remedy', label: '接受方案', primary: true, testId: 'order-accept-remedy', onClick: () => setConfirmAction('accept_remedy'), pending: loadingAction === 'accept_remedy' })
  }
  if (canReview) stageActions.push({ key: 'review', label: '评价商品', testId: 'review-create-button', onClick: () => setReviewDialogState({ mode: 'create' }) })

  const actionButtonClass = (a: StageAction) => `min-h-[44px] px-4 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
    a.primary
      ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)] border border-[var(--color-primary)] hover:bg-[var(--color-primary-hover)]'
      : a.danger
        ? 'bg-[var(--color-surface)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)]'
        : 'bg-[var(--color-surface)] text-[var(--color-text)] border border-[var(--color-border)] hover:border-[var(--color-primary-border-subtle)]'
  }`

  return (
    <Dialog open={!(isMobileViewport && renewInfo)} onOpenChange={(o) => { if (!o && !renewSubmitting) onClose() }}>
      <DialogContent
        hideClose
        // 初始焦点落在弹窗本身，而不是第一个按钮（否则一打开关闭按钮就带焦点框）。
        onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement).focus() }}
        className="w-full max-w-lg sm:max-w-xl md:max-w-2xl flex flex-col max-h-[92dvh] sm:max-h-[88dvh] overflow-hidden p-0 rounded-3xl"
      >

        {/* 头部：商品是主角，状态与积分一眼可见 */}
        <div className="flex items-center gap-3 sm:gap-4 px-4 sm:px-5 pt-4 sm:pt-5 pb-4 border-b border-[var(--color-border)] shrink-0">
          {order.product.imageUrl ? (
            <SafeImage
              src={order.product.imageUrl}
              alt={order.product.name}
              className="w-14 h-14 sm:w-[72px] sm:h-[72px] rounded-2xl object-cover shrink-0 border border-[var(--color-border)] bg-[var(--color-surface)]"
              loading="lazy"
            />
          ) : (
            <div className="w-14 h-14 sm:w-[72px] sm:h-[72px] rounded-2xl bg-[var(--color-image-placeholder)] border border-[var(--color-border)] flex items-center justify-center shrink-0">
              <Package className="w-6 h-6 text-[var(--color-text-muted)]" />
            </div>
          )}
          <div className="flex-1 min-w-0 flex flex-col gap-1.5">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span data-testid="order-detail-status" data-order-status={order.status} className="inline-flex items-center">
                <RegistryPill value={order.status} category="orderStatuses" />
              </span>
              {subscriptionExpired && (
                <span
                  className="text-xs font-bold text-[var(--color-danger-text)] bg-[var(--color-danger-bg)] px-2 py-0.5 rounded border border-[var(--color-danger-border)]"
                  data-testid="order-expired-badge"
                >
                  已过期
                </span>
              )}
              {order.provisionPending && (
                <span
                  className="text-xs font-bold text-[var(--color-primary)] bg-[var(--color-primary-tint)] px-2 py-0.5 rounded border border-[var(--color-primary-border-subtle)]"
                  data-testid="order-provision-pending-badge"
                >
                  自动开通中
                </span>
              )}
            </div>
            <DialogTitle className="text-base sm:text-lg font-bold text-[var(--color-text)] leading-snug line-clamp-2">
              {order.product.name}
            </DialogTitle>
            <div className="text-xs text-[var(--color-text-muted)] flex items-center gap-1.5 flex-wrap">
              {order.offerNameSnapshot && order.offerNameSnapshot !== '默认规格' && (
                <span className="font-semibold text-[var(--color-text)]" data-testid="order-offer-name">{order.offerNameSnapshot}</span>
              )}
              <span className="inline-flex items-center gap-1"><Store className="w-3 h-3" />{order.merchant?.name || '平台自营'}</span>
              {order.createdAt && <span className="hidden sm:inline">· {formatOrderDate(order.createdAt)} 下单</span>}
              {typeof order.price === 'number' && (
                <span className="sm:hidden">· <span className="font-bold text-[var(--color-points)]">{order.price}</span> 积分 · {pointsStateLabel(order)}</span>
              )}
            </div>
            <DialogDescription className="sr-only">订单详细信息与发货内容</DialogDescription>
          </div>
          {typeof order.price === 'number' && (
            <div className="hidden sm:block text-right shrink-0">
              <div className="text-lg sm:text-xl font-bold tabular-nums text-[var(--color-points)]">{order.price}</div>
              <div className="text-xs text-[var(--color-text-muted)]">积分 · {pointsStateLabel(order)}</div>
            </div>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            data-testid="order-detail-close"
            className="self-start -mr-2 -mt-1 w-11 h-11 rounded-xl flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-primary-tint)] cursor-pointer shrink-0 focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto hide-scrollbar px-4 sm:px-5 pt-4 pb-5 space-y-4">
          {stage.steps && <OrderProgressSteps labels={BUYER_STEPS} states={stage.steps} />}

          {/* 唯一的强调块：现在什么状态、还剩多久、下一步做什么 */}
          <OrderStageCard tone={stage.tone} title={stage.title} deadline={stage.deadline} windowStart={stage.windowStart} testId="order-stage-card">
            {canAnswerRemedy && (
              <div className="flex gap-2.5 items-start">
                <div aria-hidden="true" className="w-8 h-8 rounded-full bg-[var(--color-primary)] text-[var(--color-on-primary)] flex items-center justify-center text-xs font-bold shrink-0">
                  {(order.merchant?.name || '商').slice(0, 1)}
                </div>
                <div className="flex-1 min-w-0 rounded-2xl rounded-tl-sm bg-[var(--color-background)] px-3.5 py-2.5">
                  <p className="text-sm leading-relaxed text-[var(--color-text)] whitespace-pre-wrap" data-testid="order-remedy-note">商家补救方案：{order.remedyNote}</p>
                  <p className="mt-0.5 text-xs text-[var(--color-text-muted)]">{order.merchant?.name || '商家'} · {formatOrderDate(order.remedyProposedAt)}</p>
                </div>
              </div>
            )}
            <p
              className="text-[13px] leading-relaxed text-[var(--color-text-muted)]"
              data-testid={order.status === 'pending' ? 'order-accept-deadline' : order.status === 'delivered' && order.acceptanceBy ? 'order-acceptance-deadline' : order.status === 'disputed' ? 'order-dispute-progress' : undefined}
            >
              {stage.description}
            </p>

            {confirmAction ? (
              <div className="border-t border-[var(--color-border)] pt-3 flex flex-col gap-2.5" data-testid={confirmDialogId} role="group" aria-label={actionCopy[confirmAction].title}>
                <p className="text-sm font-bold text-[var(--color-text)]">{actionCopy[confirmAction].title}</p>
                <p className="text-[13px] leading-relaxed text-[var(--color-text-muted)]">{actionCopy[confirmAction].description}</p>
                <div className="grid grid-cols-2 gap-2.5">
                  <button type="button" onClick={() => setConfirmAction(null)} className={actionButtonClass({ key: 'back', label: '', testId: '', onClick: () => {} })}>
                    再想想
                  </button>
                  <button
                    type="button"
                    onClick={() => executeAction(confirmAction)}
                    data-testid={`${confirmDialogId}-confirm`}
                    className={actionButtonClass({ key: confirmAction, label: '', testId: '', onClick: () => {}, primary: confirmAction !== 'cancel' && confirmAction !== 'reject_remedy', danger: confirmAction === 'cancel' || confirmAction === 'reject_remedy' })}
                  >
                    {actionCopy[confirmAction].confirmLabel}
                  </button>
                </div>
              </div>
            ) : stageActions.length > 0 && (
              <div className="flex flex-wrap gap-2.5">
                {stageActions.map((a) => (
                  <button
                    key={a.key}
                    type="button"
                    onClick={a.onClick}
                    disabled={loadingAction !== null}
                    data-testid={a.testId}
                    className={`${actionButtonClass(a)} flex-1 basis-[128px] whitespace-nowrap`}
                  >
                    {a.pending ? <Loader2 className="w-4 h-4 animate-spin" /> : a.label}
                  </button>
                ))}
              </div>
            )}
          </OrderStageCard>

          {(showHolding || isRefunded) && (
            <div className="flex items-start gap-2 px-1 text-xs leading-relaxed text-[var(--color-text-muted)]" data-testid="order-holding-points">
              <PointCoin className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              {isRefunded ? (
                <span>订单已退款结束。冻结积分已按规则退还（账户余额以个人中心积分流水为准）。</span>
              ) : (
                <span>
                  本单冻结积分 <span className="font-bold text-[var(--color-points)]">{order.holdingPoints}</span>
                  ，完成后结算给商家；拒单或仲裁退款时原路退回。
                </span>
              )}
            </div>
          )}

          {review && (
            <div className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-background)] p-3.5 space-y-2.5" data-testid="own-review">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <h3 className="font-heading text-sm font-bold text-[var(--color-text)]">我的评价</h3>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {review.isAnonymous && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-0.5 text-[11px] text-[var(--color-text-muted)]">
                      <EyeOff className="w-3 h-3" aria-hidden="true" />
                      匿名
                    </span>
                  )}
                  {review.refunded && (
                    <span className="rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-0.5 text-[11px] text-[var(--color-text-muted)]">
                      该订单已退款
                    </span>
                  )}
                </div>
              </div>

              {review.status === 'removed' ? (
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <StarRating value={review.rating} />
                    <span className="text-xs font-medium text-[var(--color-danger-text)]">评价已被移除</span>
                  </div>
                  <p className="text-xs text-[var(--color-text-muted)]" data-testid="own-review-moderation-reason">
                    原因：{moderationReasonLabel(review.moderationReasonCode)}
                  </p>
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <StarRating value={review.rating} />
                    <span className="text-[11px] text-[var(--color-text-muted)]">
                      {formatDate(review.createdAt)}
                      {review.editedAt ? '（已修改）' : ''}
                    </span>
                  </div>

                  {review.tagCodes && review.tagCodes.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {review.tagCodes.map((code) => {
                        const meta = REVIEW_TAG_MAP[code]
                        const negative = meta?.polarity === 'negative'
                        return (
                          <span
                            key={code}
                            className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                              negative
                                ? 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)]'
                                : 'border-[var(--color-primary-border-subtle)] bg-[var(--color-primary-tint)] text-[var(--color-primary)]'
                            }`}
                          >
                            {meta?.label ?? code}
                          </span>
                        )
                      })}
                    </div>
                  )}

                  {review.comment && (
                    <p className="text-sm text-[var(--color-text)] whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere]">
                      {review.comment}
                    </p>
                  )}

                  {review.followUp && (
                    <div
                      className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3 space-y-1"
                      data-testid="own-review-followup"
                    >
                      <div className="flex items-center justify-between text-[11px] text-[var(--color-text-muted)]">
                        <span className="inline-flex items-center gap-1 font-semibold text-[var(--color-primary)]">
                          <MessageSquarePlus className="w-3.5 h-3.5" aria-hidden="true" />
                          我的追评
                        </span>
                        <span>{formatDate(review.followUp.createdAt)}</span>
                      </div>
                      {review.followUp.status === 'removed' ? (
                        <p className="text-xs text-[var(--color-danger-text)]">
                          追评已被隐藏（原因：{moderationReasonLabel(review.followUp.moderationReasonCode)}）
                        </p>
                      ) : (
                        <p className="text-xs sm:text-sm text-[var(--color-text)] whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere]">
                          {review.followUp.text}
                        </p>
                      )}
                    </div>
                  )}

                  {review.merchantReply && (
                    <div
                      className="rounded-xl border border-[var(--color-primary-border-subtle)] bg-[color-mix(in_srgb,var(--color-primary)_6%,var(--color-surface))] p-3 space-y-1"
                      data-testid="own-review-merchant-reply"
                    >
                      <div className="flex items-center justify-between text-[11px] text-[var(--color-text-muted)]">
                        <span className="inline-flex items-center gap-1 font-semibold text-[var(--color-text)]">
                          <Store className="w-3.5 h-3.5 text-[var(--color-primary)]" aria-hidden="true" />
                          商家回复
                        </span>
                        <span>
                          {formatDate(review.merchantReply.createdAt)}
                          {review.merchantReply.editedAt ? '（已编辑）' : ''}
                        </span>
                      </div>
                      <p className="text-xs sm:text-sm text-[var(--color-text)] whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere]">
                        {review.merchantReply.text}
                      </p>
                    </div>
                  )}

                  {(canEditReview || canFollowUpReview) && (
                    <div className="flex flex-wrap items-center gap-3 pt-1">
                      {canEditReview && (
                        <button
                          type="button"
                          onClick={() =>
                            setReviewDialogState({
                              mode: 'edit',
                              initial: {
                                rating: review.rating,
                                comment: review.comment,
                                isAnonymous: review.isAnonymous,
                                tagCodes: review.tagCodes,
                              },
                            })
                          }
                          className="min-h-[36px] text-xs font-medium text-[var(--color-primary)] hover:underline cursor-pointer"
                          data-testid="review-edit-button"
                        >
                          修改评价（可修改至 {formatDate(review.editableUntil)}）
                        </button>
                      )}
                      {canFollowUpReview && (
                        <button
                          type="button"
                          onClick={() => setFollowUpOpen(true)}
                          className="min-h-[36px] inline-flex items-center gap-1 rounded-lg border border-[var(--color-primary-border-subtle)] bg-[var(--color-primary-tint)] px-3 text-xs font-semibold text-[var(--color-primary)] hover:bg-[var(--color-primary-tint-strong)] cursor-pointer"
                          data-testid="review-followup-button"
                        >
                          <MessageSquarePlus className="w-3.5 h-3.5" aria-hidden="true" />
                          写追评{review.followUpUntil ? `（截止 ${formatDate(review.followUpUntil)}）` : ''}
                        </button>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          <div className="border-t border-[var(--color-border)]">
            {hasDeliverySection && (
              <CollapsibleSection
                defaultOpen
                title={order.delivery?.structuredContent?.values?.action ? '开通结果' : order.delivery ? '交付内容' : '履约进度'}
                hint={order.delivery ? '仅你可见' : undefined}
                actions={
                  <>
                    {subscriptionExpiresAt && (
                      order.hasActiveRenewal ? (
                        <span className="text-xs text-[var(--color-text-muted)] font-medium" data-testid="order-renewed-hint">已续费</span>
                      ) : (
                        <button
                          type="button"
                          onClick={startRenew}
                          disabled={renewLoading}
                          data-testid="order-renew-button"
                          className="min-h-[36px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1 bg-[var(--color-primary)] text-[var(--color-on-primary)] cursor-pointer disabled:opacity-60"
                        >
                          {renewLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
                          续费
                        </button>
                      )
                    )}
                    {Boolean(order.delivery?.content?.trim()) && !contentMasked && (
                      <button
                        type="button"
                        onClick={copyContent}
                        data-testid="order-detail-copy"
                        className="min-h-[36px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1 border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-primary)] cursor-pointer"
                      >
                        {copiedContent ? <><Check className="w-3.5 h-3.5 text-[var(--color-points)]" />已复制</> : <><Copy className="w-3.5 h-3.5" />复制内容</>}
                      </button>
                    )}
                  </>
                }
              >
                <DeliveryContent {...deliverySlice} />
                {order.delivery?.publicNote && (
                  <div className="text-xs text-[var(--color-text-muted)] pt-2">
                    <span className="font-bold text-[var(--color-text)]">附言：</span>
                    {order.delivery.publicNote}
                  </div>
                )}
              </CollapsibleSection>
            )}

            <CollapsibleSection title="订单信息" defaultOpen={!hasDeliverySection}>
              <dl className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-2.5 text-[13px] leading-relaxed">
                <dt className="text-[var(--color-text-muted)]">订单号</dt>
                <dd>
                  <button type="button" onClick={copyOrderId} title="点击复制订单号" className="font-mono inline-flex items-center gap-1 text-[var(--color-text)] hover:text-[var(--color-primary)] cursor-pointer break-all text-left">
                    {formatOrderRef(order.orderNo, order.id)}
                    {copiedOrderId ? <Check className="w-3 h-3 text-[var(--color-points)] shrink-0" /> : <Copy className="w-3 h-3 opacity-50 shrink-0" />}
                  </button>
                </dd>
                {order.createdAt && <><dt className="text-[var(--color-text-muted)]">下单时间</dt><dd>{formatOrderDate(order.createdAt)}</dd></>}
                {typeof order.price === 'number' && (
                  <>
                    <dt className="text-[var(--color-text-muted)]">实付</dt>
                    <dd>
                      {order.price} 积分
                      {order.checkinPointsUsed != null && order.checkinPointsUsed > 0 && order.generalPointsUsed != null ? (
                        <span className="text-[var(--color-text-muted)]" data-testid="order-bucket-split">
                          （通用积分 {order.generalPointsUsed} + 纽粒抵扣 {order.checkinPointsUsed}
                          {order.checkinCapBpsSnapshot != null ? `，抵扣上限 ${formatCapBpsPercent(order.checkinCapBpsSnapshot)}` : ''}）
                        </span>
                      ) : (
                        paymentSources && <span className="text-[var(--color-text-muted)]" data-testid="order-payment-sources">（{paymentSources}）</span>
                      )}
                    </dd>
                  </>
                )}
                <dt className="text-[var(--color-text-muted)]">商品类型</dt>
                <dd className="flex flex-wrap gap-1.5">
                  <RegistryPill value={order.product.type} category="productTypes" />
                  {order.deliveryMode && <RegistryPill value={order.deliveryMode} category="deliveryModes" />}
                </dd>
              </dl>
            </CollapsibleSection>

            {order.purchaseFormAnswers && Object.keys(order.purchaseFormAnswers).length > 0 && (
              <CollapsibleSection title="购买时填写的信息" testId="order-purchase-form">
                <dl className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-2.5 text-[13px] leading-relaxed">
                  {Object.entries(order.purchaseFormAnswers).map(([key, value]) => (
                    <div key={key} className="contents">
                      <dt className="text-[var(--color-text-muted)]">{order.purchaseFormSnapshot?.find((f) => f.key === key)?.label ?? key}</dt>
                      <dd className="break-all font-mono">{value}</dd>
                    </div>
                  ))}
                </dl>
              </CollapsibleSection>
            )}

            <CollapsibleSection title="完整动态" hint={`${statusTimeline.length} 条`}>
              <ol className="space-y-2.5">
                {[...statusTimeline].reverse().map((event, idx) => (
                  <li key={event.id ?? idx} className="grid grid-cols-[108px_minmax(0,1fr)] gap-3 text-[13px] leading-relaxed">
                    <span className="text-[var(--color-text-muted)]">{event.createdAt ? formatOrderDate(event.createdAt) : ''}</span>
                    <span className="text-[var(--color-text)]">
                      {describeEvent(event)}
                      {event.publicNote && <span className="block text-[var(--color-text-muted)]">{event.publicNote}</span>}
                    </span>
                  </li>
                ))}
              </ol>
            </CollapsibleSection>

            <p className="text-center text-xs text-[var(--color-text-muted)] pt-1">
              订单遇到问题？
              {order.merchant && (
                <>
                  <button
                    type="button"
                    className="text-[var(--color-primary)] font-semibold hover:underline cursor-pointer"
                    data-testid="order-contact-merchant"
                    onClick={() => void contactMerchant(order.id)}
                  >
                    联系商家
                  </button>
                  {' 或 '}
                </>
              )}
              <button
                type="button"
                className="text-[var(--color-primary)] font-semibold hover:underline cursor-pointer"
                data-testid="order-contact-platform"
                onClick={() => contactPlatform(order.id)}
              >
                联系平台
              </button>
            </p>
          </div>
        </div>
      </DialogContent>

      {renewInfo && (
        <PurchaseModal
          productId={renewInfo.productId}
          offerId={renewInfo.offerId}
          validityDays={renewInfo.validityDays}
          currentExpiresAt={renewInfo.currentExpiresAt}
          renewMode
          submitting={renewSubmitting}
          hideWhileSubmitting={isMobileViewport}
          onClose={closeRenewCheckout}
          onConfirm={handleRenewConfirm}
        />
      )}

      {renewSuccess && (
        <SuccessModal
          key={`${renewSuccess.sessionKey}:${renewSuccess.orderId}`}
          ownerSessionKey={renewSuccess.sessionKey}
          orderId={renewSuccess.orderId}
          deliveryContent={renewSuccess.deliveryContent}
          deliveryContentType={renewSuccess.deliveryContentType}
          structuredContent={renewSuccess.structuredContent}
          provisionPending={renewSuccess.provisionPending}
          headline="续费成功"
          onClose={closeRenewSuccess}
          onViewOrders={closeRenewSuccess}
        />
      )}

      {reviewDialogState && (
        <ReviewDialog
          open
          orderId={order.id}
          mode={reviewDialogState.mode}
          initial={reviewDialogState.initial}
          externalReviewPublished={reviewDialogState.mode === 'create' && review !== null}
          onClose={() => setReviewDialogState(null)}
          onSaved={(saved) => {
            setReview(saved)
            setReviewDialogState(null)
            onUpdated?.()
          }}
        />
      )}

      {followUpOpen && (
        <FollowUpDialog
          open={followUpOpen}
          orderId={order.id}
          onClose={() => setFollowUpOpen(false)}
          onSaved={(saved) => {
            setReview(saved)
            setFollowUpOpen(false)
            onUpdated?.()
          }}
        />
      )}
    </Dialog>
  )
}
