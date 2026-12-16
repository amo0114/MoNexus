import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AlertTriangle, Loader2, RotateCcw, Wallet } from 'lucide-react'
import { completeRechargeOrder, getRechargeConfig, getRechargeOrder, type RechargeOrder } from '../../api/recharge'
import { confirmAdminSandboxOrder } from '../../api/adminRecharge'
import { fetchMeWithRoleHealing } from '../../api/auth'
import { getApiErrorCode, getApiErrorMessage } from '../../api/error'
import { useAuthStore } from '../../stores/authStore'
import { getAuthSessionContext } from '../../auth/sessionContext'
import { useAppStore } from '../../stores/appStore'
import EmptyState from '../../components/ui/EmptyState'
import ErrorState from '../../components/ui/ErrorState'
import UiSpotIcon from '../../components/ui/UiSpotIcon'
import { formatCurrencyAmount, formatPoints } from '../../domain/recharge/money'
import { canPayAmount, paymentPaths } from '../../domain/recharge/paymentRouting'
import { buildPayableRecognitionNotice } from './payableCopy'
import {
  isConfirmingOrderStatus,
  isTerminalOrderStatus,
  canStartAnotherRecharge,
  orderStatusLabel,
  paymentChannelLabel,
} from '../../domain/recharge/status'
import { RETURN_MAX_AGE, completeIdempotencyKey, peekPendingOrder, rechargeResumeTarget, takePendingOrder } from './session'
import BrandedPaymentQr from './BrandedPaymentQr'
import { parseSafeProductReturnTo } from '../../utils/returnTo'
import { formatDateTime } from '../../utils/datetime'
import { createRechargeIslandFeedback } from './islandFeedback'
import { captureFeedbackOwner } from '../../lib/completionFeedback'
import { goToRedirect } from '../../domain/recharge/paymentActions'

function displayStatus(orderStatus: string, resumePayment: boolean): string {
  if (resumePayment && (orderStatus === 'created' || orderStatus === 'pending_payment')) {
    return 'paid'
  }
  return orderStatus
}

const POLL_MS = 2000
const POLL_MAX_MS = 15_000
const POLL_WINDOW_MS = 5 * 60 * 1000
const COMPLETABLE = new Set(['pending_payment', 'paid', 'closure_pending'])

function nextPollDelay(pollCount: number): number {
  return Math.min(POLL_MAX_MS, POLL_MS * (2 ** Math.floor(pollCount / 5)))
}

function StatusPill({ status }: { status: string }) {
  const tone = status === 'credited'
    ? 'bg-[color-mix(in_srgb,var(--color-cta)_10%,transparent)] text-[var(--color-cta)] border-[color-mix(in_srgb,var(--color-cta)_25%,transparent)]'
    : status === 'failed' || status === 'reconcile_required'
      ? 'bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] text-[var(--color-danger)] border-[color-mix(in_srgb,var(--color-danger)_25%,transparent)]'
      : status === 'paid' || status === 'closure_pending' || status === 'refund_pending'
        ? 'bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] text-[var(--color-warning-accent)] border-[color-mix(in_srgb,var(--color-warning)_25%,transparent)]'
        : 'bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-[var(--color-primary)] border-[color-mix(in_srgb,var(--color-primary)_20%,transparent)]'
  return (
    <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-sm font-bold border ${tone}`} data-testid="recharge-result-status">
      {orderStatusLabel(status)}
    </span>
  )
}

async function refreshCurrentUser() {
  const authContext = getAuthSessionContext(useAuthStore.getState())
  if (!authContext) return false
  try {
    const me = await fetchMeWithRoleHealing()
    return useAuthStore.getState().setUser(me, authContext)
  } catch {
    // Local order is the source of truth; auth refresh is best-effort.
    return false
  }
}

export default function RechargeResult({
  orderId,
  resumePayment = false,
  returnTo,
  onExitOrder,
}: {
  orderId: string
  resumePayment?: boolean
  returnTo?: string | null
  onExitOrder?: () => void
}) {
  const navigate = useNavigate()
  const [returning, setReturning] = useState(false)
  const legacyTarget = parseSafeProductReturnTo(returnTo)
  const [order, setOrder] = useState<RechargeOrder | null>(null)
  const context = order?.resumeContext
  const parsedLegacy = rechargeResumeTarget(legacyTarget)
  const sameTarget = context && parsedLegacy?.productId === context.productId
    && (parsedLegacy.offerId ?? null) === context.offerId
  const recentLegacyTarget = order && Date.parse(order.createdAt) + RETURN_MAX_AGE > Date.now() ? legacyTarget : null
  const productReturnTo = context === undefined ? recentLegacyTarget : context
    ? (sameTarget ? legacyTarget : '/product/' + context.productId + (context.offerId ? '?offerId=' + context.offerId : ''))
    : null
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null)
  const [error, setError] = useState('')
  const [errorKind, setErrorKind] = useState<'not_found' | 'error' | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)
  const [pollingPaused, setPollingPaused] = useState(false)
  const [confirmingSandbox, setConfirmingSandbox] = useState(false)
  const [sandboxConfirmError, setSandboxConfirmError] = useState('')
  const actorRole = useAuthStore((state) => state.user?.role)
  const [stripeAvailable, setStripeAvailable] = useState(false)
  const completeSucceeded = useRef(false)
  const completeInFlight = useRef(false)
  const creditedRefreshed = useRef(false)
  const statusRef = useRef<string | null>(null)

  useEffect(() => {
    let cancelled = false
    const isCurrent = captureFeedbackOwner()
    const feedback = createRechargeIslandFeedback(() => {
      navigate('/profile')
      useAppStore.getState().setPointsHistoryOpen(true)
    })
    let timer: number | undefined
    let pollCount = 0
    let checking = false
    const startedAt = Date.now()
    statusRef.current = null
    completeSucceeded.current = false
    completeInFlight.current = false
    creditedRefreshed.current = false
    setPollingPaused(false)
    setSandboxConfirmError('')

    function scheduleNextPoll() {
      if (cancelled) return
      if (Date.now() - startedAt >= POLL_WINDOW_MS) {
        setPollingPaused(true)
        return
      }
      const delay = nextPollDelay(pollCount)
      pollCount += 1
      timer = window.setTimeout(() => {
        void load()
      }, delay)
    }

    async function load() {
      if (checking || (statusRef.current && isTerminalOrderStatus(statusRef.current))) return
      checking = true
      try {
        let next = await getRechargeOrder(orderId)
        if (cancelled || !isCurrent()) return
        if (peekPendingOrder() === orderId) takePendingOrder()
        const resumingApproval = resumePayment && next.provider !== 'stripe'
        if (
          resumingApproval
          && !next.adminSandbox
          && !completeSucceeded.current
          && !completeInFlight.current
          && COMPLETABLE.has(next.status)
        ) {
          completeInFlight.current = true
          try {
            const completed = await completeRechargeOrder(orderId, completeIdempotencyKey(orderId))
            next = { ...completed, resumeContext: next.resumeContext }
            completeSucceeded.current = true
          } catch (err) {
            if (getApiErrorCode(err) === 'PAYMENT_COMPLETION_NOT_SUPPORTED') {
              completeSucceeded.current = true
            }
            // Transient failures leave completeSucceeded false so the next poll retries
            // with the same Idempotency-Key. URL params are still not payment evidence.
          } finally {
            completeInFlight.current = false
          }
        }
        if (cancelled || !isCurrent()) return
        statusRef.current = next.status
        setOrder(next)
        setLastUpdatedAt(new Date())
        setError('')
        setErrorKind(null)
        feedback.update(next, resumingApproval)
        if (next.status === 'credited' && !creditedRefreshed.current) {
          creditedRefreshed.current = true
          void refreshCurrentUser()
        }
        if (!isTerminalOrderStatus(next.status)) {
          if (next.adminSandbox) setPollingPaused(true)
          else scheduleNextPoll()
        }
      } catch (err) {
        if (!cancelled && isCurrent()) {
          const status = (err as { response?: { status?: number } })?.response?.status
          const code = getApiErrorCode(err)
          const isNotFound = status === 404 || code === 'NOT_FOUND' || code === 'RECHARGE_ORDER_NOT_FOUND'
          if (isNotFound) {
            if (peekPendingOrder() === orderId) takePendingOrder()
            setPollingPaused(true)
          }
          setError(getApiErrorMessage(err, isNotFound ? '订单不存在' : '查询支付结果失败，请稍后重试'))
          setErrorKind(isNotFound ? 'not_found' : 'error')
          if (!isNotFound) scheduleNextPoll()
        }
      } finally {
        checking = false
      }
    }

    function recheckOnReturn() {
      if (document.visibilityState !== 'visible' || checking || (statusRef.current && isTerminalOrderStatus(statusRef.current))) return
      if (timer !== undefined) window.clearTimeout(timer)
      void load()
    }
    window.addEventListener('focus', recheckOnReturn)
    window.addEventListener('online', recheckOnReturn)
    document.addEventListener('visibilitychange', recheckOnReturn)
    void load()
    return () => {
      cancelled = true
      window.removeEventListener('focus', recheckOnReturn)
      window.removeEventListener('online', recheckOnReturn)
      document.removeEventListener('visibilitychange', recheckOnReturn)
      feedback.dispose()
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [orderId, resumePayment, navigate, reloadNonce])

  const mayStartNewOrder = actorRole !== 'admin' || order?.adminSandbox === true
  const switchMethod = mayStartNewOrder && order?.stripeSwitch?.eligible ? order.stripeSwitch.paymentMethod : null
  const switchCurrency = order?.currency
  const switchAmount = order?.amountMinor
  useEffect(() => {
    setStripeAvailable(false)
    if (!switchMethod || !switchCurrency || !switchAmount) return
    let current = true
    getRechargeConfig(switchCurrency).then(config => {
      if (current) setStripeAvailable(paymentPaths(config).some(path => path.provider === 'stripe'
        && path.paymentMethod === switchMethod && canPayAmount(config, path, switchAmount)))
    }).catch(() => { /* A new quote must still pass server-side validation. */ })
    return () => { current = false }
  }, [switchCurrency, switchAmount, switchMethod])

  async function confirmSandboxPayment() {
    if (!order?.adminSandbox || isTerminalOrderStatus(order.status) || confirmingSandbox) return
    setConfirmingSandbox(true)
    setSandboxConfirmError('')
    try {
      await confirmAdminSandboxOrder(order.orderId)
      const next = await getRechargeOrder(order.orderId)
      statusRef.current = next.status
      setOrder(next)
      setError('')
      if (next.status === 'credited') {
        creditedRefreshed.current = true
        void refreshCurrentUser()
      }
    } catch (err) {
      setSandboxConfirmError(getApiErrorMessage(err, '确认沙箱支付失败'))
    } finally {
      setConfirmingSandbox(false)
    }
  }

  function triggerManualReload() {
    // Keep stale payment actions suppressed until load() confirms a fresh snapshot.
    if (!order) {
      setError('')
      setErrorKind(null)
    }
    setPollingPaused(false)
    setReloadNonce((n) => n + 1)
  }

  function exitToCheckout() {
    onExitOrder?.()
    navigate(productReturnTo ? `/recharge?returnTo=${encodeURIComponent(productReturnTo)}` : '/recharge', { replace: true })
  }

  function openHistory() {
    onExitOrder?.()
    navigate('/recharge?history=1')
  }

  if (error && !order) {
    if (errorKind === 'not_found') {
      return (
        <div className="card" data-testid="recharge-result-not-found">
          <EmptyState
            icon={Wallet}
            spotIcon="empty-wallet"
            title="订单不存在"
            description={error}
            action={
              <button
                type="button"
                className="btn-secondary btn-sm min-h-[44px] px-4"
                onClick={openHistory}
              >
                查看充值记录
              </button>
            }
          />
        </div>
      )
    }
    return (
      <div className="card" data-testid="recharge-result-error-card">
        <ErrorState
          title="查询支付结果失败"
          description={error}
          retryText="重新查询"
          onRetry={triggerManualReload}
          testId="recharge-result-error"
        />
        <button type="button" className="btn-secondary min-h-[44px]" onClick={openHistory}>
          查看充值记录
        </button>
      </div>
    )
  }

  if (!order) {
    return (
      <div className="card flex items-center justify-center py-16 text-[var(--color-text-muted)]">
        <Loader2 className="w-5 h-5 animate-spin mr-2" /> 正在确认支付结果…
      </div>
    )
  }

  const action = error ? null : order.action
  const newRechargeAllowed = mayStartNewOrder && !error && canStartAnotherRecharge(order.status)
  const canReturnToProduct = !error && order.status === 'credited' && !order.adminSandbox && Boolean(productReturnTo)
  const resumingApproval = resumePayment && order.provider !== 'stripe'
  const shownStatus = order.adminSandbox ? order.status : displayStatus(order.status, resumingApproval)
  const adminSandboxPending = order.adminSandbox && !isTerminalOrderStatus(order.status)
  const waiting = !order.adminSandbox && !resumingApproval && (order.status === 'created' || order.status === 'pending_payment')
  const confirming = !order.adminSandbox && isConfirmingOrderStatus(shownStatus)
  const payableNotice = buildPayableRecognitionNotice(order)

  return (
    <div className="card space-y-5" data-testid="recharge-result">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-heading text-xl font-bold text-[var(--color-text)]">充值结果</h2>
        <StatusPill status={shownStatus} />
      </div>

      {order.status === 'credited' && (
        <div
          className="flex flex-col items-center text-center pt-1 pb-2 space-y-2"
          data-testid="recharge-credited-hero"
        >
          <UiSpotIcon
            name="recharge-success"
            size={72}
            motion="pop"
            fallbackIcon={Wallet}
            fallbackClassName="rounded-full border-2 bg-[var(--color-success-bg)] border-[var(--color-success-border)] text-[var(--color-success-text)]"
          />
          <p className="font-heading text-lg font-bold text-[var(--color-text)]">
            {order.adminSandbox ? '沙箱充值已入账' : '积分已到账'}
          </p>
          <p className="text-sm text-[var(--color-text-muted)]">
            已为你充入 <span className="font-bold text-[var(--color-cta)]">{formatPoints(order.totalPoints)}</span>
          </p>
        </div>
      )}

      {payableNotice && (
        <div
          className="rounded-lg border-2 border-[var(--color-warning)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] p-4 space-y-1"
          data-testid="recharge-payable-notice"
        >
          <p className="font-heading font-bold text-[var(--color-text)]">{payableNotice.headline}</p>
          <p className="text-sm text-[var(--color-text-muted)]">{payableNotice.detail}</p>
        </div>
      )}

      <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] p-4 space-y-2">
        <div className="flex justify-between gap-3 text-sm">
          <span className="text-[var(--color-text-muted)]">支付金额</span>
          <span className="font-bold whitespace-nowrap">
            {formatCurrencyAmount(order.payableAmountMinor, order.currency)}
          </span>
        </div>
        <div className="flex justify-between gap-3 text-sm">
          <span className="text-[var(--color-text-muted)]">获得积分</span>
          <span className="font-bold text-[var(--color-cta)] whitespace-nowrap">{formatPoints(order.totalPoints)}</span>
        </div>
        <div className="flex justify-between gap-3 text-sm">
          <span className="text-[var(--color-text-muted)]">支付方式</span>
          <span className="font-medium text-right">
            {paymentChannelLabel(order.provider, order.paymentMethod, 'user')}
          </span>
        </div>
      </div>

      {waiting && order.provider === 'stripe' && action?.type === 'redirect' && Date.parse(action.expiresAt ?? order.expiresAt) > Date.now() && (
        <div className="space-y-2">
          <button
            type="button"
            className="btn-primary"
            onClick={() => {
              try {
                goToRedirect(action.url)
              } catch (err) {
                setError(getApiErrorMessage(err, '无法打开 Stripe 付款页面'))
              }
            }}
          >
            继续 Stripe 付款
          </button>
          {error && <p role="alert" className="text-sm text-[var(--color-danger)]">{error}</p>}
        </div>
      )}

      {waiting && action?.type === 'qr_code' && (
        <BrandedPaymentQr
          content={action.content}
          display={action.display}
          payableAmountMinor={order.payableAmountMinor}
          currency={order.currency}
          provider={order.provider}
          paymentMethod={order.paymentMethod}
          actionExpiresAt={action.expiresAt}
          orderExpiresAt={order.expiresAt}
          orderStatus={order.status}
        />
      )}

      {waiting && action?.type === 'client_secret' && (
        <p className="text-sm text-[var(--color-text-muted)]" data-testid="recharge-client-secret">
          请在支付渠道完成验证。到账以本页订单状态为准，不会读取跳转参数。
        </p>
      )}

      {error && (
        <div
          role="alert"
          data-testid="recharge-refresh-error"
          className="rounded-lg border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-3.5 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2 text-sm text-[var(--color-danger-text)] min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-0.5">
              <p className="font-medium">
                {errorKind === 'not_found' ? '刷新失败：订单当前不可访问或已不存在' : `刷新失败：${error}`}
              </p>
              {lastUpdatedAt && (
                <p className="text-xs opacity-85">
                  当前显示为上次确认的状态（更新于 {formatDateTime(lastUpdatedAt)}）
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            className="btn-secondary btn-sm text-xs inline-flex items-center gap-1.5 shrink-0"
            onClick={triggerManualReload}
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            重新查询
          </button>
        </div>
      )}

      {(waiting || confirming) && !pollingPaused && errorKind !== 'not_found' && (
        <p className="text-sm text-[var(--color-text-muted)] flex items-center gap-2" data-testid="recharge-confirming">
          <Loader2 className="w-4 h-4 animate-spin" />
          {confirming ? '正在核实原订单的支付和入账状态…' : '等待支付完成，正在同步订单状态…'}
        </p>
      )}

      {adminSandboxPending && (
        <div className="rounded-lg border border-amber-400/60 bg-amber-50 p-4 dark:bg-amber-950/30" data-testid="recharge-admin-sandbox-pending">
          <p className="text-sm font-bold text-amber-900 dark:text-amber-100">
            这是管理员沙箱订单，不会产生真实扣款。请使用当前已完成 MFA 的管理员会话确认支付成功。
          </p>
          <button
            type="button"
            className="btn-primary mt-3 !bg-amber-700 hover:!bg-amber-800"
            disabled={confirmingSandbox || Boolean(error)}
            onClick={() => void confirmSandboxPayment()}
            data-testid="recharge-admin-sandbox-confirm"
          >
            {confirmingSandbox ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {confirmingSandbox ? '正在确认…' : '管理员 MFA 确认支付成功'}
          </button>
          {sandboxConfirmError && (
            <p className="mt-2 text-sm text-[var(--color-danger)]" data-testid="recharge-admin-sandbox-confirm-error">
              {sandboxConfirmError}
            </p>
          )}
        </div>
      )}
      {pollingPaused && !adminSandboxPending && !isTerminalOrderStatus(order.status) && (
        <p className="text-sm text-[var(--color-text-muted)]" data-testid="recharge-polling-paused">
          自动查询已暂停。重新打开本页可获取最新状态。
        </p>
      )}

      {!error && order.stripeSwitch && ((mayStartNewOrder && order.stripeSwitch.eligible && stripeAvailable) || order.stripeSwitch.successorOrderId) && (
        <button type="button" className="btn-secondary" onClick={() => {
          const params = new URLSearchParams(order.stripeSwitch?.successorOrderId
            ? { order: order.stripeSwitch.successorOrderId }
            : { switchFrom: order.orderId })
          if (productReturnTo) params.set('returnTo', productReturnTo)
          navigate(`/recharge?${params}`)
        }}>
          {order.stripeSwitch.successorOrderId ? '查看 Stripe 付款' : '改用 Stripe'}
        </button>
      )}
      {order.status === 'failed' && (
        <p className="text-sm text-[var(--color-danger)]" data-testid="recharge-failed">支付未成功，积分未入账。</p>
      )}
      {order.status === 'refund_pending' && (
        <p className="text-sm text-[var(--color-warning-accent)]" data-testid="recharge-refund-pending">退款处理中。</p>
      )}
      {order.status === 'refunded' && (
        <p className="text-sm text-[var(--color-text-muted)]" data-testid="recharge-refunded">该笔充值已退款。</p>
      )}
      {order.adminSandbox && order.status === 'credited' && (
        <p className="text-sm font-bold text-[var(--color-cta)]" data-testid="recharge-admin-sandbox-credited">
          沙箱积分已进入独立沙箱余额，不会计入可消费积分。
        </p>
      )}

      {canReturnToProduct && context?.offerUnavailable && (
        <p className="text-sm text-[var(--color-text-muted)]">原套餐已不可用，回到商品后需要重新选择。</p>
      )}
      <div className="flex flex-col sm:flex-row gap-3">
        {newRechargeAllowed ? (
          <button type="button" className="btn-secondary w-full sm:w-auto" onClick={exitToCheckout}>
            {order.status === 'credited' ? '再次充值' : '重新充值'}
          </button>
        ) : (
          <button type="button" className="btn-primary w-full sm:w-auto" onClick={triggerManualReload}>
            查询原订单
          </button>
        )}
        <button type="button" disabled={returning} className={newRechargeAllowed ? 'btn-primary w-full sm:w-auto' : 'btn-secondary w-full sm:w-auto'} onClick={async () => {
          if (!canReturnToProduct || !productReturnTo) {
            if (!newRechargeAllowed) { openHistory(); return }
            navigate('/profile')
            return
          }
          const ownsReturn = captureFeedbackOwner()
          setReturning(true)
          const refreshed = await refreshCurrentUser()
          if (!ownsReturn()) return
          setReturning(false)
          if (refreshed) navigate(productReturnTo)
          else useAppStore.getState().showToast('积分已到账，余额刷新失败，请重试', 'warning')
        }}>
          {canReturnToProduct ? '返回商品继续兑换' : newRechargeAllowed ? '返回个人中心' : '查看充值记录'}
        </button>
      </div>
    </div>
  )
}
