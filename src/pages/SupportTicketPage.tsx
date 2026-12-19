import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, Headset } from 'lucide-react'
import { confirmTicket, escalateTicket, getMyTicket, replyToTicket, withdrawTicket } from '../api/support'
import { getApiErrorCode, getApiErrorMessage } from '../api/error'
import { getAuthSessionScopeKey } from '../auth/sessionContext'
import { useNotificationInvalidation } from '../hooks/useNotificationInvalidation'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import { IntentKey } from '../utils/governance'
import EmptyState from '../components/ui/EmptyState'
import ErrorState from '../components/ui/ErrorState'
import { Skeleton } from '../components/ui/Skeleton'
import ConfirmDialog from '../components/ui/ConfirmDialog'
import ReplyComposer from '../components/support/ReplyComposer'
import TicketThread, { requesterThread } from '../components/support/TicketThread'
import { STATUS_LABELS, STATUS_TONE, categoryLabel, formatTime } from '../components/support/supportLabels'
import type { RequesterTicket } from '../types/support'

function SupportTicketSkeleton() {
  return (
    <div className="max-w-3xl mx-auto flex flex-col gap-4" role="status" aria-label="正在加载工单" data-testid="support-ticket-skeleton">
      <Skeleton className="h-5 w-24" />
      <div className="card p-4 sm:p-5 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <Skeleton className="h-6 w-2/3" />
          <Skeleton className="h-5 w-20 rounded-full shrink-0" />
        </div>
        <div className="flex flex-wrap gap-3">
          <Skeleton className="h-3.5 w-36" />
          <Skeleton className="h-3.5 w-24" />
          <Skeleton className="h-3.5 w-28" />
        </div>
      </div>
      <div className="card p-4 sm:p-5 space-y-3">
        <Skeleton className="h-20 w-5/6 rounded-xl" />
        <Skeleton className="h-16 w-4/6 rounded-xl ml-auto" />
        <Skeleton className="h-20 w-5/6 rounded-xl" />
      </div>
      <div className="card p-4 sm:p-5">
        <Skeleton className="h-24 w-full rounded-xl" />
      </div>
    </div>
  )
}

export default function SupportTicketPage() {
  const { ticketNo = '' } = useParams()
  const showToast = useAppStore((s) => s.showToast)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const [ticketState, setTicketState] = useState<{
    ticketNo: string
    sessionKey: string | null
    ticket: RequesterTicket
  } | null>(null)
  const [errorState, setErrorState] = useState<{
    ticketNo: string
    sessionKey: string | null
    kind: 'not_found' | 'error'
    message: string
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [withdrawOpen, setWithdrawOpen] = useState(false)
  const intent = useRef(new IntentKey())
  const loadRequestRef = useRef(0)
  const currentTicketNoRef = useRef(ticketNo)
  const visitGenRef = useRef(0)
  const mountedRef = useRef(true)
  currentTicketNoRef.current = ticketNo

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const ticket =
    ticketState && ticketState.ticketNo === ticketNo && ticketState.sessionKey === currentSessionKey
      ? ticketState.ticket
      : null
  const activeError =
    errorState && errorState.ticketNo === ticketNo && errorState.sessionKey === currentSessionKey
      ? errorState
      : null

  const load = useCallback(async (opts?: { background?: boolean }) => {
    const reqId = ++loadRequestRef.current
    const reqTicketNo = ticketNo
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const background = opts?.background === true
    if (!background) {
      setErrorState((prev) => (prev?.ticketNo === reqTicketNo && prev.sessionKey === reqSessionKey ? null : prev))
    }
    try {
      const next = await getMyTicket(reqTicketNo)
      if (
        !mountedRef.current
        || reqId !== loadRequestRef.current
        || currentTicketNoRef.current !== reqTicketNo
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
      ) {
        return
      }
      setTicketState({ ticketNo: reqTicketNo, sessionKey: reqSessionKey, ticket: next })
      setErrorState(null)
    } catch (err) {
      if (
        !mountedRef.current
        || reqId !== loadRequestRef.current
        || currentTicketNoRef.current !== reqTicketNo
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
      ) {
        return
      }
      const status = (err as { response?: { status?: number } })?.response?.status
      if (status === 403 || status === 404) {
        // E5 / P1-R2-01: evict cached ticket immediately AND advance visitGenRef so any
        // in-flight reply/action started before revocation can never write stale data back.
        visitGenRef.current += 1
        loadRequestRef.current += 1
        intent.current.reset()
        setBusy(false)
        setWithdrawOpen(false)
        setTicketState(null)
        setErrorState({
          ticketNo: reqTicketNo,
          sessionKey: reqSessionKey,
          kind: status === 404 ? 'not_found' : 'error',
          message: getApiErrorMessage(err, status === 404 ? '该工单不存在或无权查看' : '无权查看该工单'),
        })
        return
      }
      if (!background) {
        setErrorState({
          ticketNo: reqTicketNo,
          sessionKey: reqSessionKey,
          kind: 'error',
          message: getApiErrorMessage(err, '工单加载失败'),
        })
      }
    }
  }, [ticketNo])

  const handleBuyerSync = useCallback(() => {
    void load({ background: true })
  }, [load])
  useNotificationInvalidation('cs.buyer', handleBuyerSync)
  useNotificationInvalidation('all.visible', handleBuyerSync)

  useEffect(() => {
    visitGenRef.current += 1
    intent.current.reset()
    setWithdrawOpen(false)
    setBusy(false)
    void load()
    return () => {
      visitGenRef.current += 1
      loadRequestRef.current += 1
    }
  }, [load, currentSessionKey])

  async function reply(body: string, files: File[]) {
    const reqTicketNo = ticketNo
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const reqVisitGen = visitGenRef.current
    const ownsTicket = () =>
      mountedRef.current
      && visitGenRef.current === reqVisitGen
      && currentTicketNoRef.current === reqTicketNo
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
    try {
      const key = intent.current.for({ visitGen: reqVisitGen, ticketNo: reqTicketNo, body, files: files.map((f) => [f.name, f.size, f.lastModified]) })
      const updated = await replyToTicket(reqTicketNo, body, files, key)
      if (!ownsTicket()) return false
      setTicketState({ ticketNo: reqTicketNo, sessionKey: reqSessionKey, ticket: updated })
      intent.current.reset()
      return true
    } catch (err) {
      if (ownsTicket()) {
        const status = (err as { response?: { status?: number } })?.response?.status
        const code = getApiErrorCode(err)
        // P2-R3-01: EMAIL_VERIFICATION_REQUIRED is a write-only business guard; GET remains readable,
        // so keep ticket details & composer draft intact and show guidance instead of evicting.
        if ((status === 403 && code !== 'EMAIL_VERIFICATION_REQUIRED') || status === 404) {
          visitGenRef.current += 1
          loadRequestRef.current += 1
          intent.current.reset()
          setBusy(false)
          setWithdrawOpen(false)
          setTicketState(null)
          setErrorState({
            ticketNo: reqTicketNo,
            sessionKey: reqSessionKey,
            kind: status === 404 ? 'not_found' : 'error',
            message: getApiErrorMessage(err, status === 404 ? '该工单不存在或无权查看' : '无权查看该工单'),
          })
          return false
        }
        showToast(getApiErrorMessage(err, '发送失败，请稍后重试'), 'error')
      }
      return false
    }
  }

  async function act(run: () => Promise<RequesterTicket>, failure: string) {
    const reqTicketNo = ticketNo
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const reqVisitGen = visitGenRef.current
    const ownsTicket = () =>
      mountedRef.current
      && visitGenRef.current === reqVisitGen
      && currentTicketNoRef.current === reqTicketNo
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
    setBusy(true)
    try {
      const updated = await run()
      if (ownsTicket()) {
        setTicketState({ ticketNo: reqTicketNo, sessionKey: reqSessionKey, ticket: updated })
      }
    } catch (err) {
      if (ownsTicket()) {
        const status = (err as { response?: { status?: number } })?.response?.status
        const code = getApiErrorCode(err)
        if ((status === 403 && code !== 'EMAIL_VERIFICATION_REQUIRED') || status === 404) {
          visitGenRef.current += 1
          loadRequestRef.current += 1
          intent.current.reset()
          setBusy(false)
          setWithdrawOpen(false)
          setTicketState(null)
          setErrorState({
            ticketNo: reqTicketNo,
            sessionKey: reqSessionKey,
            kind: status === 404 ? 'not_found' : 'error',
            message: getApiErrorMessage(err, status === 404 ? '该工单不存在或无权查看' : '无权查看该工单'),
          })
          return
        }
        showToast(getApiErrorMessage(err, failure), 'error')
        void load()
      }
    } finally {
      if (ownsTicket()) setBusy(false)
    }
  }

  if (activeError?.kind === 'not_found') {
    return (
      <div className="card max-w-3xl mx-auto" data-testid="support-ticket-not-found">
        <EmptyState
          icon={Headset}
          spotIcon="empty-support"
          title="工单不存在或无权查看"
          description={activeError.message}
          action={<Link to="/support" className="btn-secondary btn-sm">返回我的工单</Link>}
        />
      </div>
    )
  }
  if (activeError) {
    return (
      <div className="card max-w-3xl mx-auto">
        <ErrorState title="无法打开工单" description={activeError.message} onRetry={() => void load()} testId="support-ticket-error" />
      </div>
    )
  }
  if (!ticket) return <SupportTicketSkeleton />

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
