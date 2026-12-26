import { useLayoutEffect, useState, type MouseEvent } from 'react'
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import RechargeCheckout from './recharge/RechargeCheckout'
import RechargeHistory from './recharge/RechargeHistory'
import RechargeResult from './recharge/RechargeResult'
import { peekPendingOrder, readRechargeReturnTo, takePendingOrder } from './recharge/session'
import {
  hasRechargeApprovalReturnParams,
  registerActiveRechargeIntent,
  resolveRechargeNavigationState,
  resolveRechargePendingOrderId,
} from '../domain/recharge/returnState'
import { parseSafeProductReturnTo } from '../utils/returnTo'
import {
  DEFAULT_TICKET_RETURN,
  prepareSupportReturnStateForPush,
} from '../utils/supportReturnNavigation'
import { getAuthSessionScopeKey } from '../auth/sessionContext'
import { useAuthStore } from '../stores/authStore'

export default function RechargePage() {
  const session = useAuthStore(getAuthSessionScopeKey)
  return <RechargePageSession key={session ?? 'guest'} />
}

function RechargePageSession() {
  const [params] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const [sessionOrderId, setSessionOrderId] = useState(() => resolveRechargePendingOrderId(params))
  const {
    rawOrder,
    orderParam,
    history,
    switchSourceId,
    orderId,
    explicitCancel,
    resumePayment,
  } = resolveRechargeNavigationState({
    search: location.search,
    locationState: location.state,
    currentSessionKey,
    sessionOrderId,
  })
  const previousOrderId = orderId ?? switchSourceId
  const returnTo = parseSafeProductReturnTo(params.get('returnTo')) ?? (previousOrderId ? readRechargeReturnTo(previousOrderId) : null)

  // Persist the live cancel/resume intent for this mounted RechargePage location so any support
  // navigation (page link or top-bar AnnouncementCenter) still preserves same-key retries even
  // after RechargeResult's first lookup consumes the sessionStorage pending marker.
  useLayoutEffect(() => {
    if (!orderId || !currentSessionKey || (!explicitCancel && !resumePayment)) return
    return registerActiveRechargeIntent({
      locationKey: location.key,
      sessionKey: currentSessionKey,
      orderId,
      mode: explicitCancel ? 'cancel' : 'resume',
    })
  }, [location.key, currentSessionKey, orderId, explicitCancel, resumePayment])

  if (!orderId && !history && !switchSourceId && (rawOrder !== null || hasRechargeApprovalReturnParams(params))) {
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
    const returnState = prepareSupportReturnStateForPush({
      location: { pathname: location.pathname, search: location.search },
      locationKey: location.key,
      currentSessionKey,
      allowHistoryBack: true,
      defaultSupportLabel: DEFAULT_TICKET_RETURN.returnLabel,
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
