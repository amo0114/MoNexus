import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { confirmTicket, escalateTicket, getMyTicket, replyToTicket, withdrawTicket } from '../api/support'
import { getApiErrorMessage } from '../api/error'
import { useAppStore } from '../stores/appStore'
import { IntentKey } from '../utils/governance'
import ErrorState from '../components/ui/ErrorState'
import { Skeleton } from '../components/ui/Skeleton'
import ConfirmDialog from '../components/ui/ConfirmDialog'
import ReplyComposer from '../components/support/ReplyComposer'
import TicketThread, { requesterThread } from '../components/support/TicketThread'
import { STATUS_LABELS, STATUS_TONE, categoryLabel, formatTime } from '../components/support/supportLabels'
import type { RequesterTicket } from '../types/support'

export default function SupportTicketPage() {
  const { ticketNo = '' } = useParams()
  const showToast = useAppStore((s) => s.showToast)
  const [ticket, setTicket] = useState<RequesterTicket | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [withdrawOpen, setWithdrawOpen] = useState(false)
  const intent = useRef(new IntentKey())

  const load = useCallback(async () => {
    setError(null)
    try {
      setTicket(await getMyTicket(ticketNo))
    } catch (err) {
      setError(getApiErrorMessage(err, '工单加载失败'))
    }
  }, [ticketNo])

  useEffect(() => { void load() }, [load])

  async function reply(body: string, files: File[]) {
    try {
      const key = intent.current.for({ body, files: files.map((f) => [f.name, f.size, f.lastModified]) })
      setTicket(await replyToTicket(ticketNo, body, files, key))
      intent.current.reset()
      return true
    } catch (err) {
      showToast(getApiErrorMessage(err, '发送失败，请稍后重试'), 'error')
      return false
    }
  }

  async function act(run: () => Promise<RequesterTicket>, failure: string) {
    setBusy(true)
    try {
      setTicket(await run())
    } catch (err) {
      showToast(getApiErrorMessage(err, failure), 'error')
      void load()
    } finally {
      setBusy(false)
    }
  }

  if (error) return <div className="card max-w-3xl mx-auto"><ErrorState title="无法打开工单" description={error} onRetry={load} /></div>
  if (!ticket) return <div className="max-w-3xl mx-auto"><Skeleton className="h-64 rounded-2xl" /></div>

  const closed = ticket.status === 'closed'
  return (
    <div className="fade-in max-w-3xl mx-auto flex flex-col gap-4" data-testid="support-ticket-page">
      <Link to="/support" className="inline-flex items-center gap-1 text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text)]">
        <ArrowLeft className="w-4 h-4" aria-hidden="true" />我的工单
      </Link>
      <section className="card p-4 sm:p-5 flex flex-col gap-2">
        <div className="flex items-start justify-between gap-3">
          <h1 className="font-heading text-lg font-bold text-[var(--color-text)] break-words">{ticket.subject}</h1>
          <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_TONE[ticket.status]}`} data-testid="support-status">
            {STATUS_LABELS[ticket.status]}
          </span>
        </div>
        <div className="text-xs text-[var(--color-text-muted)] flex flex-wrap gap-x-3 gap-y-1">
          <span>{ticket.ticketNo}</span>
          <span>{categoryLabel(ticket.category)}{ticket.requesterRole === 'merchant' ? ' · 以商家身份' : ''}</span>
          {ticket.merchantName && <span>店铺 {ticket.merchantName}</span>}
          {ticket.order && <span>关联订单 {ticket.order.orderNo ?? `#${ticket.order.id}`}</span>}
          <span>提交于 {formatTime(ticket.createdAt)}</span>
        </div>
        {ticket.status === 'resolved' && (
          <div className="mt-2 rounded-xl bg-[var(--color-success-bg)] px-3 py-2.5 text-sm text-[var(--color-success-text)] flex flex-wrap items-center justify-between gap-2">
            <span>{ticket.channel === 'merchant' && !ticket.escalatedAt ? '店铺' : '平台'}已标记为已解决{ticket.autoCloseAt ? `，${formatTime(ticket.autoCloseAt)} 后无回复将自动关闭` : ''}。仍有问题可继续回复。</span>
            <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => act(() => confirmTicket(ticketNo), '操作失败')}>
              问题已解决
            </button>
          </div>
        )}
        {ticket.channel === 'merchant' && !closed && (
          <EscalationBar ticket={ticket} busy={busy} onEscalate={() => act(() => escalateTicket(ticketNo), '申请失败')} />
        )}
      </section>
      <section className="card p-4 sm:p-5">
        <TicketThread items={requesterThread(ticket.messages, ticket.merchantName)} scope="requester" ticketNo={ticket.ticketNo} />
      </section>
      {closed ? (
        <p className="text-center text-sm text-[var(--color-text-muted)]">
          工单已关闭。如有新问题，请<Link to="/support/new" className="text-[var(--color-primary)]">新建工单</Link>。
        </p>
      ) : (
        <section className="card p-4 sm:p-5 flex flex-col gap-3">
          <ReplyComposer onSubmit={reply} submitLabel="发送回复" />
          <div className="flex justify-end">
            <button type="button" className="text-xs text-[var(--color-text-muted)] hover:text-[var(--color-danger)] cursor-pointer" disabled={busy} onClick={() => setWithdrawOpen(true)}>
              撤回工单
            </button>
          </div>
        </section>
      )}
      <ConfirmDialog
        open={withdrawOpen}
        onOpenChange={setWithdrawOpen}
        title="撤回工单？"
        description="撤回后工单将关闭，不能再回复。"
        confirmLabel="撤回"
        tone="danger"
        onConfirm={() => { setWithdrawOpen(false); void act(() => withdrawTicket(ticketNo), '撤回失败') }}
      />
    </div>
  )
}

/**
 * Platform involvement in a merchant conversation: available after the shop's first
 * reply, or once its 24-hour response window has passed. One-way, order untouched.
 */
function EscalationBar({ ticket, busy, onEscalate }: { ticket: RequesterTicket; busy: boolean; onEscalate: () => void }) {
  if (ticket.escalatedAt) {
    return <p className="mt-2 text-sm text-[var(--color-text-muted)]" data-testid="support-escalated">平台已介入本会话，平台客服会在这里回复。</p>
  }
  const availableAt = ticket.firstRespondedAt ? null : new Date(ticket.firstResponseDueAt)
  const waiting = availableAt !== null && availableAt.getTime() > Date.now()
  return (
    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-sm text-[var(--color-text-muted)]">
      <span>{waiting ? `店铺尚未回复，${formatTime(ticket.firstResponseDueAt)} 后可申请平台介入。` : '与店铺沟通无果时，可以申请平台介入（不影响订单状态）。'}</span>
      <button type="button" className="btn-secondary btn-sm" disabled={busy || waiting} onClick={onEscalate} data-testid="support-escalate">
        申请平台介入
      </button>
    </div>
  )
}
