import { useState, type MouseEvent } from 'react'
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import RechargeCheckout from './recharge/RechargeCheckout'
import RechargeHistory from './recharge/RechargeHistory'
import RechargeResult from './recharge/RechargeResult'
import { isRechargeOrderId, peekPendingOrder, readRechargeReturnTo, takePendingOrder } from './recharge/session'
import { parseSafeProductReturnTo } from '../utils/returnTo'
import {
  DEFAULT_TICKET_RETURN,
  prepareSupportReturnStateForPush,
} from '../utils/supportReturnNavigation'
import { getAuthSessionScopeKey } from '../auth/sessionContext'
import { useAuthStore } from '../stores/authStore'

function hasApprovalReturnParams(params: URLSearchParams): boolean {
  return params.has('token')
    || params.has('PayerID')
    || params.has('paymentId')
    || params.has('redirect_status')
    || params.has('success')
}

export default function RechargePage() {
  const session = useAuthStore(getAuthSessionScopeKey)
  return <RechargePageSession key={session ?? 'guest'} />
}

function RechargePageSession() {
  const [params] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const rawOrder = params.get('order')
  const orderParam = isRechargeOrderId(rawOrder) ? rawOrder : null
  const history = params.get('history') === '1'
  const rawSwitch = params.get('switchFrom')
  const switchSourceId = isRechargeOrderId(rawSwitch) ? rawSwitch : null
  const [sessionOrderId, setSessionOrderId] = useState(() => {
    const pending = peekPendingOrder()
    if (!isRechargeOrderId(pending)) return null
    if (rawOrder !== null && pending !== orderParam) return null
    if (!orderParam && history) return null
    return pending
  })
  const orderId = orderParam ?? (switchSourceId ? null : sessionOrderId)
  const previousOrderId = orderId ?? switchSourceId
  const returnTo = parseSafeProductReturnTo(params.get('returnTo')) ?? (previousOrderId ? readRechargeReturnTo(previousOrderId) : null)
  const rawLocState = (location.state as {
    resumeRechargeOrderId?: unknown
    resumeRechargeSessionKey?: unknown
    canceledRechargeOrderId?: unknown
    canceledRechargeSessionKey?: unknown
  } | null) ?? null
  const resumeStateSessionMatches =
    rawLocState?.resumeRechargeSessionKey === undefined
    || rawLocState.resumeRechargeSessionKey === currentSessionKey
  const stateResumeOrderId =
    resumeStateSessionMatches && typeof rawLocState?.resumeRechargeOrderId === 'string'
      ? rawLocState.resumeRechargeOrderId
      : null
  const cancelStateSessionMatches =
    typeof rawLocState?.canceledRechargeSessionKey === 'string'
    && currentSessionKey !== null
    && rawLocState.canceledRechargeSessionKey === currentSessionKey
  const stateCanceledOrderId =
    cancelStateSessionMatches && typeof rawLocState?.canceledRechargeOrderId === 'string'
      ? rawLocState.canceledRechargeOrderId
      : null
  const explicitCancel = params.get('success') === 'false' || params.get('redirect_status') === 'canceled'
    || params.get('redirect_status') === 'cancelled' || params.get('redirect_status') === 'failed'
    || Boolean(orderId && stateCanceledOrderId === orderId)
  const resumePayment = !explicitCancel && (
    Boolean(sessionOrderId && orderId === sessionOrderId)
    || hasApprovalReturnParams(params)
    || Boolean(orderId && stateResumeOrderId === orderId)
  )

  if (!orderId && !history && !switchSourceId && (rawOrder !== null || hasApprovalReturnParams(params))) {
    // Storage can be unavailable after a provider hand-off. Never guess an
    // order or initiate a new checkout when there is no usable reference.
    return <Navigate replace to="/recharge?history=1" />
  }

  // Persist the recovered ID in this history entry before the result consumes
  // the pending marker. A reload must still query the same order.
  if (orderId && !orderParam) {
    const recovered = new URLSearchParams(params)
    recovered.set('order', orderId)
    return <Navigate replace to={{ pathname: location.pathname, search: recovered.toString() }} state={location.state} />
  }

  function handleExitOrder() {
    if (orderId && peekPendingOrder() === orderId) {
      takePendingOrder()
    }
    setSessionOrderId(null)
  }

  function handleContactPlatformClick(event: MouseEvent<HTMLAnchorElement>) {
    if (
      event.defaultPrevented
      || event.button !== 0
      || event.metaKey
      || event.ctrlKey
      || event.shiftKey
      || event.altKey
    ) {
      return
    }
    event.preventDefault()
    // P1-01 / P1-02: Before stripping raw payment approval/cancel query params from the `/recharge`
    // history entry, encode the session-bound & order-bound cancel/resume decision in router state
    // so returning from support neither triggers an unintended capture on an explicitly canceled
    // order nor drops same-idempotency-key completion retry after a transient failure.
    let originHistoryStatePatch: Record<string, unknown> | undefined
    if (orderId && currentSessionKey) {
      if (explicitCancel) {
        if (peekPendingOrder() === orderId) {
          takePendingOrder()
        }
        originHistoryStatePatch = {
          canceledRechargeOrderId: orderId,
          canceledRechargeSessionKey: currentSessionKey,
          resumeRechargeOrderId: undefined,
          resumeRechargeSessionKey: undefined,
        }
      } else if (resumePayment) {
        originHistoryStatePatch = {
          resumeRechargeOrderId: orderId,
          resumeRechargeSessionKey: currentSessionKey,
          canceledRechargeOrderId: undefined,
          canceledRechargeSessionKey: undefined,
        }
      }
    }
    const returnState = prepareSupportReturnStateForPush({
      location: { pathname: location.pathname, search: location.search },
      currentSessionKey,
      allowHistoryBack: true,
      defaultSupportLabel: DEFAULT_TICKET_RETURN.returnLabel,
      originHistoryStatePatch,
    })
    navigate('/support/new?category=recharge', returnState ? { state: returnState } : undefined)
  }

  return (
    <div className="fade-in max-w-3xl mx-auto space-y-5" data-testid="recharge-page">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-heading text-2xl font-bold text-[var(--color-text)]">积分充值</h1>
          <p className="text-sm text-[var(--color-text-muted)] mt-1">
            到账以本页订单状态为准，不会根据跳转参数显示成功。
            <Link
              to="/support/new?category=recharge"
              onClick={handleContactPlatformClick}
              className="text-[var(--color-primary)] font-semibold hover:underline"
              data-testid="recharge-contact-platform"
            >
              充值遇到问题
            </Link>
          </p>
        </div>
        {!orderId && (
          <Link
            to={history
              ? `/recharge${returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : ''}`
              : `/recharge?history=1${returnTo ? `&returnTo=${encodeURIComponent(returnTo)}` : ''}`}
            className="text-sm font-bold text-[var(--color-primary)] hover:underline"
            data-testid="recharge-history-link"
          >
            {history ? '返回充值' : '充值记录'}
          </Link>
        )}
      </div>
      {orderId ? (
        <RechargeResult
          key={orderId}
          orderId={orderId}
          resumePayment={resumePayment}
          returnTo={returnTo}
          onExitOrder={handleExitOrder}
        />
      ) : history ? (
        <RechargeHistory />
      ) : (
        <RechargeCheckout key={switchSourceId ?? 'checkout'} returnTo={returnTo} switchSourceId={switchSourceId} />
      )}
    </div>
  )
}
