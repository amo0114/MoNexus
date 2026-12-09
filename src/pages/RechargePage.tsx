import { useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import RechargeCheckout from './recharge/RechargeCheckout'
import RechargeHistory from './recharge/RechargeHistory'
import RechargeResult from './recharge/RechargeResult'
import { isRechargeOrderId, peekPendingOrder, readRechargeReturnTo, takePendingOrder } from './recharge/session'
import { parseSafeProductReturnTo } from '../utils/returnTo'

function hasApprovalReturnParams(params: URLSearchParams): boolean {
  return params.has('token')
    || params.has('PayerID')
    || params.has('paymentId')
    || params.has('redirect_status')
    || params.has('success')
}

export default function RechargePage() {
  const [params] = useSearchParams()
  const location = useLocation()
  const rawOrder = params.get('order')
  const orderParam = isRechargeOrderId(rawOrder) ? rawOrder : null
  const history = params.get('history') === '1'
  const rawSwitch = params.get('switchFrom')
  const switchSourceId = isRechargeOrderId(rawSwitch) ? rawSwitch : null
  const [sessionOrderId, setSessionOrderId] = useState(() => {
    const pending = peekPendingOrder()
    if (!isRechargeOrderId(pending)) return null
    if (orderParam && pending !== orderParam) return null
    if (!orderParam && history) return null
    return pending
  })
  const orderId = orderParam ?? (switchSourceId ? null : sessionOrderId)
  const previousOrderId = orderId ?? switchSourceId
  const returnTo = parseSafeProductReturnTo(params.get('returnTo')) ?? (previousOrderId ? readRechargeReturnTo(previousOrderId) : null)
  const stateResumeOrderId = typeof (location.state as { resumeRechargeOrderId?: unknown } | null)?.resumeRechargeOrderId === 'string'
    ? (location.state as { resumeRechargeOrderId: string }).resumeRechargeOrderId
    : null
  const resumePayment =
    Boolean(sessionOrderId && orderId === sessionOrderId)
    || hasApprovalReturnParams(params)
    || Boolean(orderId && stateResumeOrderId === orderId)

  function handleExitOrder() {
    if (orderId && peekPendingOrder() === orderId) {
      takePendingOrder()
    }
    setSessionOrderId(null)
  }

  return (
    <div className="fade-in max-w-3xl mx-auto space-y-5" data-testid="recharge-page">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-heading text-2xl font-bold text-[var(--color-text)]">积分充值</h1>
          <p className="text-sm text-[var(--color-text-muted)] mt-1">
            到账以本页订单状态为准，不会根据跳转参数显示成功。
            <Link to="/support/new?category=recharge" className="text-[var(--color-primary)] font-semibold hover:underline" data-testid="recharge-contact-platform">充值遇到问题</Link>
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
