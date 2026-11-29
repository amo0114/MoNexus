import { ArrowLeft, Package } from 'lucide-react'
import type { MerchantOrder } from '../../../types/merchant'
import { formatOrderRef } from '../../../utils/governance'
import { formatBookingDay } from '../../../utils/formatLocalDate'
import ProvisionBadge from '../../ProvisionBadge'
import RegistryPill from '../../ui/RegistryPill'
import SafeImage from '../../ui/SafeImage'
import CollapsibleSection from '../../orders/CollapsibleSection'
import OrderProgressSteps from '../../orders/OrderProgressSteps'
import OrderStageCard from '../../orders/OrderStageCard'
import { MERCHANT_STEPS, deriveMerchantStage, describeEvent, formatOrderDate } from '../../orders/orderStage'
import type { MerchantOrderAction } from './MerchantOrdersPanel'

const BUTTON = 'min-h-[44px] px-4 rounded-xl text-sm font-semibold inline-flex items-center justify-center cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed'
const PRIMARY = `${BUTTON} bg-[var(--color-primary)] text-[var(--color-on-primary)] border border-[var(--color-primary)] hover:bg-[var(--color-primary-hover)]`
const SECONDARY = `${BUTTON} bg-[var(--color-surface)] text-[var(--color-text)] border border-[var(--color-border)] hover:border-[var(--color-primary-border-subtle)]`
const DANGER = `${BUTTON} bg-[var(--color-surface)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)]`

/**
 * One order opened from a notification or the list: where it stands, what the
 * seller must do next and by when. Actions reuse the list's dialogs and test ids.
 */
export default function MerchantOrderDetail({
  order, onOrderAction, pending, onBack,
}: {
  order: MerchantOrder
  onOrderAction: (action: MerchantOrderAction, order: MerchantOrder) => void
  pending: boolean
  onBack: () => void
}) {
  const stage = deriveMerchantStage(order)
  const can = (action: MerchantOrderAction) => order.availableActions?.includes(action) ?? false
  const events = order.statusEvents ?? []
  const answers = order.purchaseFormAnswers ? Object.entries(order.purchaseFormAnswers) : []

  return (
    <div className="fade-in space-y-4" data-testid="merchant-focused-order">
      <div className="flex items-center justify-between gap-3 text-sm">
        <button type="button" onClick={onBack} className="min-h-[40px] inline-flex items-center gap-1.5 font-semibold text-[var(--color-primary)] cursor-pointer">
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />全部订单
        </button>
        <span className="text-[var(--color-text-muted)] tabular-nums">订单 {formatOrderRef(order.orderNo, order.id)}</span>
      </div>

      <div className="rounded-3xl border border-[var(--color-border)] bg-[var(--color-surface)] overflow-hidden">
        <div className="flex items-center gap-3 sm:gap-4 px-4 sm:px-5 pt-4 sm:pt-5 pb-4 border-b border-[var(--color-border)]">
          {order.product?.imageUrl ? (
            <SafeImage src={order.product.imageUrl} alt={order.product.name} className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl object-cover shrink-0 border border-[var(--color-border)]" loading="lazy" />
          ) : (
            <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl bg-[var(--color-image-placeholder)] border border-[var(--color-border)] flex items-center justify-center shrink-0">
              <Package className="w-6 h-6 text-[var(--color-text-muted)]" />
            </div>
          )}
          <div className="flex-1 min-w-0 flex flex-col gap-1.5">
            <div className="flex items-center gap-1.5 flex-wrap">
              <RegistryPill value={order.status} category="orderStatuses" />
              {order.provisionTask && <ProvisionBadge task={order.provisionTask} idSuffix={order.id} />}
            </div>
            <h2 className="font-heading text-base sm:text-lg font-bold text-[var(--color-text)] leading-snug line-clamp-2">{order.product?.name}</h2>
            <div className="text-xs text-[var(--color-text-muted)] flex flex-wrap gap-x-1.5">
              {order.offerNameSnapshot && order.offerNameSnapshot !== '默认规格' && <span className="font-semibold text-[var(--color-text)]">{order.offerNameSnapshot}</span>}
              <span>买家 {order.user?.email ?? '—'}</span>
              <span>· {formatOrderDate(order.createdAt)} 下单</span>
            </div>
          </div>
          <div className="text-right shrink-0">
            <div className="text-lg sm:text-xl font-bold tabular-nums text-[var(--color-points)]">{order.settlementAmount}</div>
            <div className="text-xs text-[var(--color-text-muted)]">{order.status === 'refunded' ? '不产生结算' : '预计结算积分'}</div>
          </div>
        </div>

        <div className="px-4 sm:px-5 pt-4 pb-5 space-y-4">
          {stage.steps && <OrderProgressSteps labels={MERCHANT_STEPS} states={stage.steps} />}

          <OrderStageCard tone={stage.tone} title={stage.title} deadline={stage.deadline} windowStart={stage.windowStart} testId="merchant-order-stage">
            {order.status === 'disputed' && order.remedyNote && (
              <p className="rounded-2xl rounded-tl-sm bg-[var(--color-background)] px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap text-[var(--color-text)]">
                你的补救方案：{order.remedyNote}
              </p>
            )}
            <p className="text-[13px] leading-relaxed text-[var(--color-text-muted)]">{stage.description}</p>
            <div className="flex flex-wrap gap-2.5">
              {can('reject') && (
                <button type="button" onClick={() => onOrderAction('reject', order)} disabled={pending} className={DANGER} data-testid={`merchant-reject-order-${order.id}`}>拒单</button>
              )}
              {can('post_progress') && (
                <button type="button" onClick={() => onOrderAction('post_progress', order)} className={SECONDARY} data-testid={`merchant-post-progress-${order.id}`}>进度更新</button>
              )}
              {can('start_fulfillment') && (
                <button type="button" onClick={() => onOrderAction('start_fulfillment', order)} disabled={pending} className={PRIMARY} data-testid={`merchant-start-order-${order.id}`}>
                  {pending ? '接单中…' : '开始履约'}
                </button>
              )}
              {can('deliver') && (
                <button type="button" onClick={() => onOrderAction('deliver', order)} className={PRIMARY}>发货</button>
              )}
              {can('respond_dispute') && (
                <button type="button" onClick={() => onOrderAction('respond_dispute', order)} className={PRIMARY}>处理争议</button>
              )}
            </div>
            {can('report_unfulfillable') && (
              <button
                type="button"
                onClick={() => onOrderAction('report_unfulfillable', order)}
                className="self-start min-h-[36px] text-[13px] font-semibold text-[var(--color-danger-text)] hover:underline cursor-pointer"
                data-testid={`merchant-unfulfillable-${order.id}`}
              >
                无法履约？退款给买家
              </button>
            )}
          </OrderStageCard>

          <div className="border-t border-[var(--color-border)]">
            {answers.length > 0 && (
              <CollapsibleSection title="买家填写的信息" defaultOpen>
                <dl className="grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-2.5 text-[13px] leading-relaxed">
                  {answers.map(([key, value]) => (
                    <div key={key} className="contents">
                      <dt className="text-[var(--color-text-muted)]">{order.purchaseFormSnapshot?.find((f) => f.key === key)?.label ?? key}</dt>
                      <dd className="break-all font-mono">{value}</dd>
                    </div>
                  ))}
                </dl>
              </CollapsibleSection>
            )}
            <CollapsibleSection title="订单信息" defaultOpen={answers.length === 0}>
              <dl className="grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-2.5 text-[13px] leading-relaxed">
                <dt className="text-[var(--color-text-muted)]">订单号</dt><dd className="font-mono break-all">{formatOrderRef(order.orderNo, order.id)}</dd>
                <dt className="text-[var(--color-text-muted)]">金额</dt>
                <dd>{order.price} 积分（抽成 {(Number(order.commissionRate) * 100).toFixed(0)}%，结算 {order.settlementAmount}）</dd>
                {typeof order.holdingPoints === 'number' && order.holdingPoints > 0 && (
                  <><dt className="text-[var(--color-text-muted)]">买家冻结</dt><dd>{order.holdingPoints} 积分</dd></>
                )}
                {order.bookingDate && <><dt className="text-[var(--color-text-muted)]">预约日期</dt><dd>{formatBookingDay(order.bookingDate)}</dd></>}
                {order.product?.deliveryMode && (
                  <><dt className="text-[var(--color-text-muted)]">履约方式</dt><dd><RegistryPill value={order.product.deliveryMode} category="deliveryModes" /></dd></>
                )}
                {order.delivery?.file && <><dt className="text-[var(--color-text-muted)]">交付附件</dt><dd className="break-all">{order.delivery.file.fileName}</dd></>}
                {order.delivery?.publicNote && <><dt className="text-[var(--color-text-muted)]">交付附言</dt><dd>{order.delivery.publicNote}</dd></>}
              </dl>
            </CollapsibleSection>
            {events.length > 0 && (
              <CollapsibleSection title="完整动态" hint={`${events.length} 条`}>
                <ol className="space-y-2.5">
                  {[...events].reverse().map((event, idx) => (
                    <li key={event.id ?? idx} className="grid grid-cols-[108px_minmax(0,1fr)] gap-3 text-[13px] leading-relaxed">
                      <span className="text-[var(--color-text-muted)]">{formatOrderDate(event.createdAt)}</span>
                      <span>
                        {describeEvent(event, 'merchant')}
                        {event.publicNote && <span className="block text-[var(--color-text-muted)]">{event.publicNote}</span>}
                      </span>
                    </li>
                  ))}
                </ol>
              </CollapsibleSection>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
