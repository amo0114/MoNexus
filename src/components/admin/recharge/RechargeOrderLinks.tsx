import type { AdminRechargeOrderLinks } from '../../../api/adminRecharge'
import { orderStatusLabel, paymentChannelLabel } from '../../../domain/recharge/status'
import { formatDateTime } from '../../../utils/datetime'

export default function RechargeOrderLinks({ order, onOpenOrder }: {
  order: AdminRechargeOrderLinks
  onOpenOrder?: (orderId: string) => void
}) {
  if (!order.switchFrom && !order.switchTo) return null
  const related = [['来源订单', order.switchFrom], ['后继订单', order.switchTo]] as const
  return (
    <div className="space-y-2" aria-label="关联充值">
      {related.map(([label, item]) => item && (
        <div className="rounded border border-[var(--color-border)] p-2 text-xs" key={label}>
          <div className="font-semibold">{label}</div>
          {onOpenOrder ? (
            <button type="button" onClick={() => onOpenOrder(item.id)}
              className="break-all text-left text-[var(--color-primary)] underline">
              {item.id}
            </button>
          ) : <div className="select-all break-all font-mono">{item.id}</div>}
          <div>{paymentChannelLabel(item.provider, item.paymentMethod, 'admin')} · {orderStatusLabel(item.status)}</div>
          <div>{item.paidAt ? `支付 ${formatDateTime(item.paidAt)}` : '未记录支付'}</div>
          <div>{item.creditedAt ? `入账 ${formatDateTime(item.creditedAt)}` : item.creditId ? '已记录积分入账' : '未记录入账'}</div>
        </div>
      ))}
    </div>
  )
}
