import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Wallet } from 'lucide-react'
import { listRechargeOrders, type RechargeOrder } from '../../api/recharge'
import { getApiErrorMessage } from '../../api/error'
import { getAuthSessionScopeKey } from '../../auth/sessionContext'
import { useAuthStore } from '../../stores/authStore'
import { useAppStore } from '../../stores/appStore'
import EmptyState from '../../components/ui/EmptyState'
import ErrorState from '../../components/ui/ErrorState'
import { TableSkeleton } from '../../components/ui/Skeleton'
import { formatCurrencyAmount, formatPoints } from '../../domain/recharge/money'
import { buildPayableRecognitionNotice } from './payableCopy'
import { orderStatusLabel, paymentChannelLabel } from '../../domain/recharge/status'
import { formatDateTime } from '../../utils/datetime'

function HistoryRow({ order, onOpen }: { order: RechargeOrder; onOpen: () => void }) {
  const payableNotice = buildPayableRecognitionNotice(order)
  return (
    <button
      type="button"
      onClick={onOpen}
      className="w-full text-left rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] p-4 hover:border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] transition-colors"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <span className="text-sm font-bold text-[var(--color-text)]">{orderStatusLabel(order.status)}</span>
        <span className="text-xs text-[var(--color-text-muted)]">{formatDateTime(order.createdAt)}</span>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="whitespace-nowrap">
          {formatCurrencyAmount(order.payableAmountMinor, order.currency)}
        </span>
        <span className="font-bold text-[var(--color-cta)] whitespace-nowrap">{formatPoints(order.totalPoints)} 积分</span>
      </div>
      {payableNotice && (
        <div className="mt-1 space-y-0.5" data-testid={`recharge-history-payable-${order.orderId}`}>
          <p className="text-xs font-bold text-[var(--color-warning-accent)]">{payableNotice.headline}</p>
          <p className="text-xs text-[var(--color-text-muted)]">{payableNotice.detail}</p>
        </div>
      )}
      <p className="text-xs text-[var(--color-text-muted)] mt-1">
        {paymentChannelLabel(order.provider, order.paymentMethod, 'user')}
      </p>
    </button>
  )
}

export default function RechargeHistory() {
  const navigate = useNavigate()
  const showToast = useAppStore((s) => s.showToast)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const [items, setItems] = useState<RechargeOrder[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const requestRef = useRef(0)

  const load = useCallback(async () => {
    const requestId = ++requestRef.current
    const requestSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    setLoading(true)
    setError(null)
    try {
      const data = await listRechargeOrders({ page: 1, pageSize: 50 })
      if (requestId !== requestRef.current || getAuthSessionScopeKey(useAuthStore.getState()) !== requestSessionKey) return
      setItems(data.items)
      setError(null)
    } catch (err) {
      if (requestId !== requestRef.current || getAuthSessionScopeKey(useAuthStore.getState()) !== requestSessionKey) return
      const message = getApiErrorMessage(err, '加载充值记录失败')
      setError(message)
      showToast(message, 'error')
    } finally {
      if (requestId === requestRef.current && getAuthSessionScopeKey(useAuthStore.getState()) === requestSessionKey) {
        setLoading(false)
      }
    }
  }, [showToast])

  useEffect(() => {
    setItems([])
    void load()
    return () => {
      requestRef.current += 1
    }
  }, [load, currentSessionKey])

  return (
    <div className="card space-y-4" data-testid="recharge-history">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-heading text-xl font-bold text-[var(--color-text)]">充值记录</h2>
        <button type="button" className="text-sm font-bold text-[var(--color-primary)]" onClick={() => navigate('/recharge')}>
          去充值
        </button>
      </div>
      {loading ? (
        <TableSkeleton rows={5} />
      ) : error ? (
        <ErrorState title="加载充值记录失败" description={error} onRetry={() => void load()} testId="recharge-history-error" />
      ) : items.length === 0 ? (
        <EmptyState compact icon={Wallet} spotIcon="empty-wallet" title="还没有充值记录" description="现金充值记录与商品订单分开保存。" />
      ) : (
        <div className="space-y-3">
          {items.map((order) => (
            <HistoryRow key={order.orderId} order={order} onOpen={() => navigate(`/recharge?order=${encodeURIComponent(order.orderId)}`)} />
          ))}
        </div>
      )}
    </div>
  )
}
