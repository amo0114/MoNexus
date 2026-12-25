import { Link } from 'react-router-dom'
import {
  ArrowUpRight,
  Clock,
  FileText,
  Headset,
  ShoppingBag,
  Store,
} from 'lucide-react'
import SideSheet from '../ui/SideSheet'
import {
  RECEPTION_STATUS_LABELS,
  RECEPTION_STATUS_TONE,
  STATUS_LABELS,
  STATUS_TONE,
  categoryLabel,
  formatTime,
} from './supportLabels'
import type { RequesterTicket } from '../../types/support'

/**
 * Platform involvement in a merchant conversation: available after the shop's first
 * reply, or once its 24-hour response window has passed. One-way, order untouched.
 */
export function TicketEscalationBar({
  ticket,
  busy,
  onEscalate,
  compact = false,
}: {
  ticket: RequesterTicket
  busy: boolean
  onEscalate: () => void
  compact?: boolean
}) {
  if (ticket.escalatedAt) {
    return (
      <p
        className={`${compact ? 'text-xs leading-relaxed' : 'mt-2 text-sm'} text-[var(--color-text-muted)]`}
        data-testid="support-escalated"
      >
        平台已介入本会话，平台客服会在这里回复。
      </p>
    )
  }
  const availableAt = ticket.firstRespondedAt ? null : new Date(ticket.firstResponseDueAt)
  const waiting = availableAt !== null && availableAt.getTime() > Date.now()
  return (
    <div
      className={
        compact
          ? 'flex flex-col gap-2.5 text-xs text-[var(--color-text-muted)]'
          : 'mt-2 flex flex-wrap items-center justify-between gap-2 text-sm text-[var(--color-text-muted)]'
      }
    >
      <span className="leading-relaxed">
        {waiting
          ? `店铺尚未回复，${formatTime(ticket.firstResponseDueAt)} 后可申请平台介入。`
          : '与店铺沟通无果时，可以申请平台介入（不影响订单状态）。'}
      </span>
      <button
        type="button"
        className={`btn-secondary btn-sm ${compact ? 'w-full justify-center' : ''}`}
        disabled={busy || waiting}
        onClick={onEscalate}
        data-testid="support-escalate"
      >
        申请平台介入
      </button>
    </div>
  )
}

export interface SupportTicketContextProps {
  ticket: RequesterTicket
  busy: boolean
  onConfirmResolved: () => void
  onEscalate: () => void
  onRequestWithdraw: () => void
}

function SupportTicketContextCards({
  ticket,
  busy,
  onConfirmResolved,
  onEscalate,
  onRequestWithdraw,
  onNavigateLink,
}: SupportTicketContextProps & { onNavigateLink?: () => void }) {
  const isMerchantChannel = ticket.channel === 'merchant'
  const closed = ticket.status === 'closed'

  return (
    <div className="flex flex-col gap-3.5">
      {/* Ticket metadata card */}
      <section className="card !p-4 flex flex-col gap-3" data-testid="support-ticket-info-card">
        <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--color-border)]">
          <div className="flex items-center gap-1.5 text-sm font-bold text-[var(--color-text)] min-w-0">
            <FileText className="w-4 h-4 shrink-0 text-[var(--color-primary)]" aria-hidden="true" />
            <span className="truncate">工单信息</span>
          </div>
          <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold shrink-0 ${STATUS_TONE[ticket.status]}`}>
            {STATUS_LABELS[ticket.status]}
          </span>
        </div>

        <dl className="space-y-2.5 text-xs">
          <div className="flex items-start justify-between gap-2">
            <dt className="text-[var(--color-text-muted)] shrink-0">工单编号</dt>
            <dd className="font-mono text-[var(--color-text)] text-right break-all">{ticket.ticketNo}</dd>
          </div>
          <div className="flex items-start justify-between gap-2">
            <dt className="text-[var(--color-text-muted)] shrink-0">问题类型</dt>
            <dd className="text-[var(--color-text)] text-right">
              {categoryLabel(ticket.category)}
              {ticket.requesterRole === 'merchant' ? ' · 以商家身份' : ''}
            </dd>
          </div>
          {isMerchantChannel && ticket.merchantName && (
            <div className="flex items-start justify-between gap-2">
              <dt className="text-[var(--color-text-muted)] shrink-0 inline-flex items-center gap-1">
                <Store className="w-3.5 h-3.5" aria-hidden="true" />
                店铺
              </dt>
              <dd className="font-medium text-[var(--color-text)] text-right break-words">{ticket.merchantName}</dd>
            </div>
          )}
          {isMerchantChannel && ticket.receptionStatus && (
            <div className="flex items-center justify-between gap-2">
              <dt className="text-[var(--color-text-muted)] shrink-0">接待状态</dt>
              <dd>
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${RECEPTION_STATUS_TONE[ticket.receptionStatus]}`}>
                  {RECEPTION_STATUS_LABELS[ticket.receptionStatus]}
                </span>
              </dd>
            </div>
          )}
          {isMerchantChannel && ticket.serviceHoursText && (
            <div className="flex items-start justify-between gap-2">
              <dt className="text-[var(--color-text-muted)] shrink-0 inline-flex items-center gap-1">
                <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                营业时间
              </dt>
              <dd className="text-[var(--color-text)] text-right break-words">{ticket.serviceHoursText}</dd>
            </div>
          )}
          <div className="flex items-start justify-between gap-2">
            <dt className="text-[var(--color-text-muted)] shrink-0">提交时间</dt>
            <dd className="text-[var(--color-text)] text-right tabular-nums">{formatTime(ticket.createdAt)}</dd>
          </div>
        </dl>
      </section>

      {/* Linked order card */}
      {ticket.order && (
        <section className="card !p-4 flex flex-col gap-3" data-testid="support-ticket-order-card">
          <div className="flex items-center gap-1.5 text-sm font-bold text-[var(--color-text)]">
            <ShoppingBag className="w-4 h-4 shrink-0 text-[var(--color-primary)]" aria-hidden="true" />
            <span>关联订单</span>
          </div>
          <div className="text-xs text-[var(--color-text-muted)] space-y-1">
            <div className="font-mono font-semibold text-[var(--color-text)] break-all">
              {ticket.order.orderNo ?? `#${ticket.order.id}`}
            </div>
            <p className="leading-relaxed">查看完整订单详情、交付凭据与商品信息。</p>
          </div>
          <Link
            to="/orders"
            onClick={onNavigateLink}
            className="btn-secondary w-full !py-2 !px-3 !text-xs min-h-[36px] inline-flex items-center justify-center gap-1"
          >
            <span>前往我的订单</span>
            <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
          </Link>
        </section>
      )}

      {/* Resolution / escalation / withdraw actions */}
      {(ticket.status === 'resolved' || (isMerchantChannel && !closed) || !closed) && (
        <section className="card !p-4 flex flex-col gap-3" data-testid="support-ticket-actions-card">
          <div className="flex items-center gap-1.5 text-sm font-bold text-[var(--color-text)] pb-2 border-b border-[var(--color-border)]">
            <Headset className="w-4 h-4 shrink-0 text-[var(--color-primary)]" aria-hidden="true" />
            <span>工单操作</span>
          </div>

          {ticket.status === 'resolved' && (
            <div className="rounded-xl bg-[var(--color-success-bg)] px-3 py-2.5 text-xs text-[var(--color-success-text)] flex flex-col gap-2">
              <span className="leading-relaxed">
                {ticket.channel === 'merchant' && !ticket.escalatedAt ? '店铺' : '平台'}已标记为已解决
                {ticket.autoCloseAt ? `，${formatTime(ticket.autoCloseAt)} 后无回复将自动关闭` : ''}。仍有问题可继续回复。
              </span>
              <button
                type="button"
                className="btn-primary btn-sm w-full justify-center"
                disabled={busy}
                onClick={onConfirmResolved}
              >
                问题已解决
              </button>
            </div>
          )}

          {isMerchantChannel && !closed && (
            <TicketEscalationBar
              ticket={ticket}
              busy={busy}
              onEscalate={onEscalate}
              compact
            />
          )}

          {!closed && (
            <div className="pt-1 border-t border-[var(--color-border)] flex justify-end">
              <button
                type="button"
                className="text-xs text-[var(--color-text-muted)] hover:text-[var(--color-danger)] cursor-pointer disabled:opacity-50"
                disabled={busy}
                onClick={onRequestWithdraw}
              >
                撤回工单
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  )
}

/** Fixed 3rd-column context rail for `/support/:ticketNo` at `>=1280px`. */
export function SupportTicketContextRail(props: SupportTicketContextProps) {
  return (
    <aside
      className="w-[280px] 2xl:w-[288px] shrink-0 min-h-0 overflow-y-auto overscroll-contain pr-0.5"
      aria-label="工单与订单信息"
      data-testid="support-ticket-right-rail"
    >
      <SupportTicketContextCards {...props} />
    </aside>
  )
}

/** Collapsible right context drawer for `/support/:ticketNo` at `1024–1279px`. */
export function SupportTicketContextDrawer({
  open,
  onOpenChange,
  onRequestWithdraw,
  ...props
}: SupportTicketContextProps & {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <SideSheet
      open={open}
      onOpenChange={onOpenChange}
      title="工单详情"
      description={props.ticket.ticketNo}
      size="md"
      testId="workspace-context-drawer"
    >
      <SupportTicketContextCards
        {...props}
        onNavigateLink={() => onOpenChange(false)}
        onRequestWithdraw={() => {
          onOpenChange(false)
          onRequestWithdraw()
        }}
      />
    </SideSheet>
  )
}
