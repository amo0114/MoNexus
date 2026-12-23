import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import { Headset, Loader2, RefreshCw } from 'lucide-react'
import {
  adminAssign,
  adminClose,
  adminReply,
  adminResolve,
  adminSetPriority,
  getAdminTicket,
  listAdminTickets,
  listSupportAssignees,
  markAdminTicketRead,
  type AdminTicketQuery,
} from '../../api/support'
import { getApiErrorMessage } from '../../api/error'
import { useTabActions } from '../../auth/adminAccess'
import { getAuthSessionScopeKey } from '../../auth/sessionContext'
import {
  maxMessageIdOf,
  mergeMessagesById,
  useCsDegradedPolling,
} from '../../hooks/useCsConversationSync'
import { useNotificationInvalidation } from '../../hooks/useNotificationInvalidation'
import { useChatBottomAnchor } from '../../hooks/useChatBottomAnchor'
import { useAuthStore } from '../../stores/authStore'
import { useAppStore } from '../../stores/appStore'
import { IntentKey } from '../../utils/governance'
import EmptyState from '../ui/EmptyState'
import ErrorState from '../ui/ErrorState'
import SideSheet from '../ui/SideSheet'
import { TableSkeleton } from '../ui/Skeleton'
import ReplyComposer from '../support/ReplyComposer'
import TicketThread, { adminThread } from '../support/TicketThread'
import { ADMIN_STATUS_LABELS, CATEGORY_LABELS, STATUS_TONE, categoryLabel, formatTime } from '../support/supportLabels'
import type { AdminTicket, AdminTicketSummary, Page, Person } from '../../types/support'
import { banReasonLabel } from '../../utils/banReasons'

const PAGE_SIZE = 20
const personLabel = (p: Person | null) => (p ? p.nickname || p.email : '未分派')
// Mirrors the server's outcome check: an automatic expiry is not a release decision.
const banReleasedByAdmin = (ban: AdminTicket['ban']) => Boolean(ban?.releasedAt && ban.releaseReason !== 'expired')

export default function AdminSupportPanel({ initialTicketNo, onQueueChange }: {
  /** Opened once on mount (notification deeplink). */
  initialTicketNo?: string | null
  /** Lets the host refresh the nav badge after a change. */
  onQueueChange?: () => void
}) {
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const [query, setQuery] = useState<AdminTicketQuery>({ status: 'active', assignee: 'all', page: 1, pageSize: PAGE_SIZE })
  const [search, setSearch] = useState('')
  const [data, setData] = useState<Page<AdminTicketSummary> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [openNo, setOpenNo] = useState<string | null>(initialTicketNo ?? null)
  const listReqRef = useRef(0)
  const accessGenRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      accessGenRef.current += 1
      listReqRef.current += 1
    }
  }, [])

  const evictDeniedAdminView = useCallback((message: string) => {
    accessGenRef.current += 1
    listReqRef.current += 1
    setData(null)
    setOpenNo(null)
    setError(message)
  }, [])

  const load = useCallback(async (opts?: { background?: boolean }) => {
    const reqId = ++listReqRef.current
    const reqAccessGen = accessGenRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const background = opts?.background === true
    if (!background) setError(null)
    try {
      const next = await listAdminTickets(query)
      if (
        !mountedRef.current
        || reqId !== listReqRef.current
        || accessGenRef.current !== reqAccessGen
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
      ) {
        return
      }
      setData(next)
      setError(null)
    } catch (err) {
      if (
        !mountedRef.current
        || reqId !== listReqRef.current
        || accessGenRef.current !== reqAccessGen
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
      ) {
        return
      }
      const status = (err as { response?: { status?: number } })?.response?.status
      if (status === 403 || status === 404) {
        evictDeniedAdminView(getApiErrorMessage(err, '无权查看工单列表'))
        return
      }
      if (!background) {
        setError(getApiErrorMessage(err, '工单加载失败'))
      }
    }
  }, [query, evictDeniedAdminView])

  useEffect(() => {
    void load()
    return () => { listReqRef.current += 1 }
  }, [load, currentSessionKey])

  useEffect(() => {
    return () => {
      accessGenRef.current += 1
      listReqRef.current += 1
    }
  }, [currentSessionKey])

  const handleAdminSync = useCallback(() => {
    void load({ background: true })
  }, [load])
  useNotificationInvalidation('cs.admin', handleAdminSync)
  useNotificationInvalidation('all.visible', handleAdminSync)
  useCsDegradedPolling({
    enabled: true,
    onPoll: handleAdminSync,
  })

  const update = (patch: Partial<AdminTicketQuery>) => setQuery((q) => ({ ...q, ...patch, page: patch.page ?? 1 }))
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1

  return (
    <div className="flex flex-col gap-4" data-testid="admin-support-panel">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-heading text-lg font-bold text-[var(--color-text)] flex items-center gap-2">
          <Headset className="w-5 h-5 text-[var(--color-primary)]" aria-hidden="true" />客服工单
        </h2>
        <button type="button" className="btn-secondary btn-sm inline-flex items-center gap-1" onClick={() => void load()}>
          <RefreshCw className="w-4 h-4" aria-hidden="true" />刷新
        </button>
      </div>

      <div className="flex flex-wrap gap-2 items-center text-sm">
        <select aria-label="通道" className="input appearance-none cursor-pointer w-auto" value={query.channel ?? 'queue'} onChange={(e) => update({ channel: e.target.value as AdminTicketQuery['channel'] })}>
          <option value="queue">平台队列</option>
          <option value="platform">平台工单</option>
          <option value="escalated">已升级的订单会话</option>
          <option value="merchant">全部订单会话（只读）</option>
        </select>
        <select aria-label="状态" className="input appearance-none cursor-pointer w-auto" value={query.status} onChange={(e) => update({ status: e.target.value })}>
          <option value="active">未关闭</option>
          <option value="open">待处理</option>
          <option value="waiting_requester">等待用户</option>
          <option value="resolved">已解决</option>
          <option value="closed">已关闭</option>
          <option value="all">全部</option>
        </select>
        <select aria-label="分派" className="input appearance-none cursor-pointer w-auto" value={query.assignee} onChange={(e) => update({ assignee: e.target.value as AdminTicketQuery['assignee'] })}>
          <option value="all">全部处理人</option>
          <option value="me">分派给我</option>
          <option value="unassigned">未分派</option>
        </select>
        <select aria-label="类别" className="input appearance-none cursor-pointer w-auto" value={query.category ?? ''} onChange={(e) => update({ category: e.target.value || undefined })}>
          <option value="">全部类别</option>
          {Object.entries(CATEGORY_LABELS).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
        </select>
        <select aria-label="发起身份" className="input appearance-none cursor-pointer w-auto" value={query.requesterRole ?? ''} onChange={(e) => update({ requesterRole: (e.target.value || undefined) as AdminTicketQuery['requesterRole'] })}>
          <option value="">全部身份</option>
          <option value="user">用户</option>
          <option value="merchant">商家</option>
        </select>
        <label className="inline-flex items-center gap-1.5 cursor-pointer">
          <input type="checkbox" checked={query.overdue === 'true'} onChange={(e) => update({ overdue: e.target.checked ? 'true' : undefined })} />
          仅超时
        </label>
        <form className="flex w-full min-w-0 gap-2 sm:w-auto" onSubmit={(e) => { e.preventDefault(); update({ q: search.trim() || undefined }) }}>
          <input className="input w-full min-w-0 sm:w-56" placeholder="工单号 / 发起人邮箱" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="搜索工单" />
          <button type="submit" className="btn-secondary btn-sm shrink-0 min-h-11">搜索</button>
        </form>
      </div>

      {error ? (
        <ErrorState title="工单加载失败" description={error} onRetry={load} />
      ) : !data ? (
        <TableSkeleton />
      ) : data.items.length === 0 ? (
        <EmptyState icon={Headset} title="没有符合条件的工单" compact />
      ) : (
        <div role="region" tabIndex={0} aria-label="工单列表，可横向滚动" className="overflow-x-auto rounded-lg focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-[var(--color-primary)]">
          <table className="w-full min-w-[38rem] text-sm">
            <thead>
              <tr className="text-left text-xs text-[var(--color-text-muted)] border-b border-[var(--color-border)]">
                <th className="py-2 pr-3 font-medium">工单</th>
                <th className="py-2 pr-3 font-medium">发起人</th>
                <th className="py-2 pr-3 font-medium">状态</th>
                <th className="py-2 pr-3 font-medium">处理人</th>
                <th className="py-2 font-medium">首次响应截止</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((t) => (
                <tr
                  key={t.ticketNo}
                  className="border-b border-[var(--color-border)] cursor-pointer hover:bg-[color-mix(in_srgb,var(--color-primary)_5%,transparent)]"
                  onClick={() => setOpenNo(t.ticketNo)}
                  data-testid="admin-support-row"
                >
                  <td className="py-2.5 pr-3 max-w-[280px]">
                    <button type="button" onClick={(event) => { event.stopPropagation(); setOpenNo(t.ticketNo) }}
                      className="block w-full min-h-11 text-left rounded pl-1 font-semibold text-[var(--color-text)] truncate hover:underline focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-[var(--color-primary)]"
                      aria-label={t.subject + '，查看工单 ' + t.ticketNo}>
                      {t.priority === 'high' && <span className="text-[var(--color-danger-text)]">[急] </span>}{t.subject}
                    </button>
                    <div className="text-xs text-[var(--color-text-muted)]">{categoryLabel(t.category)} · {t.ticketNo}</div>
                  </td>
                  <td className="py-2.5 pr-3">
                    <div className="truncate max-w-[200px]">{t.requester.email}</div>
                    <div className="text-xs text-[var(--color-text-muted)]">{t.requesterRole === 'merchant' ? `商家 · ${t.merchant?.name ?? ''}` : '用户'}</div>
                  </td>
                  <td className="py-2.5 pr-3">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap ${STATUS_TONE[t.status]}`}>{ADMIN_STATUS_LABELS[t.status]}</span>
                  </td>
                  <td className="py-2.5 pr-3 whitespace-nowrap">{personLabel(t.assignee)}</td>
                  <td className={`py-2.5 whitespace-nowrap ${t.overdue ? 'text-[var(--color-danger)] font-semibold' : 'text-[var(--color-text-muted)]'}`}>
                    {t.firstRespondedAt ? '已响应' : formatTime(t.firstResponseDueAt)}{t.overdue ? '（已超时）' : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && pages > 1 && (
        <div className="flex items-center justify-center gap-3 text-sm">
          <button type="button" className="btn-secondary btn-sm" disabled={(query.page ?? 1) <= 1} onClick={() => update({ page: (query.page ?? 1) - 1 })}>上一页</button>
          <span className="text-[var(--color-text-muted)]">{query.page ?? 1} / {pages}</span>
          <button type="button" className="btn-secondary btn-sm" disabled={(query.page ?? 1) >= pages} onClick={() => update({ page: (query.page ?? 1) + 1 })}>下一页</button>
        </div>
      )}

      <TicketSheet
        ticketNo={openNo}
        accessGenRef={accessGenRef}
        onClose={() => setOpenNo(null)}
        onChanged={() => { void load(); onQueueChange?.() }}
        onAccessDenied={evictDeniedAdminView}
      />
    </div>
  )
}

function TicketSheet({ ticketNo, accessGenRef, onClose, onChanged, onAccessDenied }: {
  ticketNo: string | null
  accessGenRef: MutableRefObject<number>
  onClose: () => void
  onChanged: () => void
  onAccessDenied: (message: string) => void
}) {
  const can = useTabActions('support')
  const canHandle = can('handle')
  const me = useAuthStore((s) => s.user)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const showToast = useAppStore((s) => s.showToast)
  const [ticket, setTicket] = useState<AdminTicket | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [assignees, setAssignees] = useState<Person[]>([])
  const [internal, setInternal] = useState(false)
  const [busy, setBusy] = useState(false)
  const [closeReason, setCloseReason] = useState('')
  const [resolveNote, setResolveNote] = useState('')
  const intents = useRef({ reply: new IntentKey(), command: new IntentKey() })
  const detailReqRef = useRef(0)
  const visitGenRef = useRef(0)
  const activeTicketNoRef = useRef<string | null>(ticketNo)
  const ticketRef = useRef<AdminTicket | null>(null)
  const lastReadSentRef = useRef(0)
  const mountedRef = useRef(true)

  // Synchronously advance visit generation on ticket switch/close so any in-flight
  // command/reply/GET resolving before effects flush is immediately invalidated.
  if (activeTicketNoRef.current !== ticketNo) {
    activeTicketNoRef.current = ticketNo
    visitGenRef.current += 1
    detailReqRef.current += 1
    lastReadSentRef.current = 0
  }
  ticketRef.current = ticket

  const {
    scrollRef: threadScrollRef,
    contentRef: threadContentRef,
    onScroll: handleThreadScroll,
    scrollToBottom: scrollThreadToBottom,
  } = useChatBottomAnchor({
    scopeKey: ticket ? `${currentSessionKey ?? 'guest'}:admin-support:${ticket.ticketNo}` : null,
    itemCount: ticket?.messages.length ?? 0,
    lastItemKey: ticket ? maxMessageIdOf(ticket.messages) : null,
    enabled: Boolean(ticketNo && ticket),
  })

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      visitGenRef.current += 1
      detailReqRef.current += 1
    }
  }, [])

  const ownsVisit = useCallback((
    targetNo: string,
    reqVisitGen: number,
    reqAccessGen: number,
    reqSessionKey: string | null,
  ) => (
    mountedRef.current
    && accessGenRef.current === reqAccessGen
    && visitGenRef.current === reqVisitGen
    && activeTicketNoRef.current === targetNo
    && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
  ), [accessGenRef])

  const reportReadIfVisible = useCallback((targetNo: string, maxId: number) => {
    if (typeof markAdminTicketRead !== 'function') return
    if (maxId <= 0 || maxId <= lastReadSentRef.current) return
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    lastReadSentRef.current = maxId
    void markAdminTicketRead(targetNo, maxId).catch(() => {
      if (lastReadSentRef.current === maxId) lastReadSentRef.current = 0
    })
  }, [])

  const loadTicket = useCallback(async (opts?: { background?: boolean }) => {
    const reqId = ++detailReqRef.current
    const reqVisitGen = visitGenRef.current
    const reqAccessGen = accessGenRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const background = opts?.background === true
    if (!ticketNo) {
      setTicket(null)
      setAssignees([])
      setError(null)
      return
    }
    const targetNo = ticketNo
    if (!background) {
      setTicket(null)
      setError(null)
    }
    const currentMaxId = background && ticketRef.current?.ticketNo === targetNo
      ? maxMessageIdOf(ticketRef.current.messages)
      : 0
    try {
      const next = currentMaxId > 0
        ? await getAdminTicket(targetNo, { afterMessageId: currentMaxId })
        : await getAdminTicket(targetNo)
      if (reqId !== detailReqRef.current || !ownsVisit(targetNo, reqVisitGen, reqAccessGen, reqSessionKey)) return
      let mergedMessages = next.messages
      setTicket((prev) => {
        if (currentMaxId > 0 && prev && prev.ticketNo === targetNo) {
          mergedMessages = mergeMessagesById(prev.messages, next.messages)
          return { ...next, messages: mergedMessages }
        }
        return next
      })
      setError(null)
      reportReadIfVisible(targetNo, maxMessageIdOf(mergedMessages))
      if (canHandle && !background) {
        listSupportAssignees()
          .then((list) => {
            if (reqId === detailReqRef.current && ownsVisit(targetNo, reqVisitGen, reqAccessGen, reqSessionKey)) {
              setAssignees(list)
            }
          })
          .catch(() => {
            if (reqId === detailReqRef.current && ownsVisit(targetNo, reqVisitGen, reqAccessGen, reqSessionKey)) {
              setAssignees([])
            }
          })
      }
    } catch (err) {
      if (reqId !== detailReqRef.current || !ownsVisit(targetNo, reqVisitGen, reqAccessGen, reqSessionKey)) return
      const status = (err as { response?: { status?: number } })?.response?.status
      if (status === 403) {
        visitGenRef.current += 1
        detailReqRef.current += 1
        setTicket(null)
        setAssignees([])
        setBusy(false)
        onAccessDenied(getApiErrorMessage(err, '无权查看工单详情'))
        return
      }
      if (status === 404) {
        visitGenRef.current += 1
        detailReqRef.current += 1
        setTicket(null)
        setAssignees([])
        setBusy(false)
        setError(getApiErrorMessage(err, '工单不存在或无权查看'))
        return
      }
      if (!background) {
        setError(getApiErrorMessage(err, '工单加载失败'))
      }
    }
  }, [ticketNo, canHandle, onAccessDenied, accessGenRef, ownsVisit, reportReadIfVisible])

  useEffect(() => {
    visitGenRef.current += 1
    intents.current.reply.reset()
    intents.current.command.reset()
    setInternal(false)
    setCloseReason('')
    setResolveNote('')
    setBusy(false)
    void loadTicket()
    return () => {
      visitGenRef.current += 1
      detailReqRef.current += 1
    }
  }, [loadTicket, currentSessionKey])

  const handleDetailSync = useCallback(() => {
    if (!activeTicketNoRef.current) return
    void loadTicket({ background: true })
  }, [loadTicket])
  useNotificationInvalidation('cs.admin', handleDetailSync)
  useNotificationInvalidation('all.visible', handleDetailSync)
  useCsDegradedPolling({
    enabled: Boolean(ticketNo) && Boolean(ticket),
    onPoll: handleDetailSync,
  })

  async function command(intent: unknown, run: (key: string) => Promise<AdminTicket>, failure: string) {
    const targetNo = ticket?.ticketNo ?? ticketNo
    if (!targetNo) return false
    const reqVisitGen = visitGenRef.current
    const reqAccessGen = accessGenRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const owns = () => ownsVisit(targetNo, reqVisitGen, reqAccessGen, reqSessionKey)
    setBusy(true)
    try {
      const updated = await run(intents.current.command.for({ visitGen: reqVisitGen, intent }))
      if (!owns()) return false
      setTicket(updated)
      intents.current.command.reset()
      onChanged()
      return true
    } catch (err) {
      if (!owns()) return false
      const status = (err as { response?: { status?: number } })?.response?.status
      if (status === 403) {
        visitGenRef.current += 1
        detailReqRef.current += 1
        setTicket(null)
        setAssignees([])
        setBusy(false)
        onAccessDenied(getApiErrorMessage(err, '无权操作工单'))
        return false
      }
      if (status === 404) {
        visitGenRef.current += 1
        detailReqRef.current += 1
        setTicket(null)
        setAssignees([])
        setBusy(false)
        setError(getApiErrorMessage(err, '工单不存在或无权查看'))
        return false
      }
      showToast(getApiErrorMessage(err, failure), 'error')
      return false
    } finally {
      if (owns()) setBusy(false)
    }
  }

  async function reply(body: string, files: File[]) {
    if (!ticket) return false
    const targetNo = ticket.ticketNo
    const reqVisitGen = visitGenRef.current
    const reqAccessGen = accessGenRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const owns = () => ownsVisit(targetNo, reqVisitGen, reqAccessGen, reqSessionKey)
    const asNote = internal || notesOnly
    try {
      const key = intents.current.reply.for({
        visitGen: reqVisitGen,
        ticketNo: targetNo,
        body,
        internal: asNote,
        files: files.map((f) => [f.name, f.size]),
      })
      const updated = await adminReply(targetNo, { body, internal: asNote }, files, key)
      if (!owns()) return false
      setTicket(updated)
      intents.current.reply.reset()
      scrollThreadToBottom()
      onChanged()
      return true
    } catch (err) {
      if (!owns()) return false
      const status = (err as { response?: { status?: number } })?.response?.status
      if (status === 403) {
        visitGenRef.current += 1
        detailReqRef.current += 1
        setTicket(null)
        setAssignees([])
        setBusy(false)
        onAccessDenied(getApiErrorMessage(err, '无权操作工单'))
        return false
      }
      if (status === 404) {
        visitGenRef.current += 1
        detailReqRef.current += 1
        setTicket(null)
        setAssignees([])
        setBusy(false)
        setError(getApiErrorMessage(err, '工单不存在或无权查看'))
        return false
      }
      showToast(getApiErrorMessage(err, '发送失败'), 'error')
      return false
    }
  }

  const closed = ticket?.status === 'closed'
  // Before escalation a conversation belongs to the shop: the platform may only add notes.
  const notesOnly = ticket?.channel === 'merchant' && !ticket.escalatedAt
  return (
    <SideSheet
      open={Boolean(ticketNo)}
      onOpenChange={(open) => { if (!open) onClose() }}
      title={ticket?.subject ?? '工单详情'}
      description={ticket ? `${ticket.ticketNo} · ${categoryLabel(ticket.category)}` : undefined}
      meta={ticket && <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_TONE[ticket.status]}`}>{ADMIN_STATUS_LABELS[ticket.status]}</span>}
      locked={busy}
      testId="admin-support-sheet"
    >
      {error ? (
        <ErrorState title="工单加载失败" description={error} />
      ) : !ticket ? (
        <div className="flex justify-center py-12"><Loader2 className="w-5 h-5 animate-spin" aria-label="加载中" /></div>
      ) : (
        <div className="flex flex-col gap-5">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            <dt className="text-[var(--color-text-muted)]">发起人</dt>
            <dd className="break-all">{ticket.requester.email}{ticket.requester.nickname ? `（${ticket.requester.nickname}）` : ''} · #{ticket.requester.id}</dd>
            {ticket.merchant && (<><dt className="text-[var(--color-text-muted)]">商家</dt><dd>{ticket.merchant.name}（{ticket.merchant.status}）</dd></>)}
            {ticket.order && (
              <>
                <dt className="text-[var(--color-text-muted)]">关联订单</dt>
                <dd>{ticket.order.orderNo ?? `#${ticket.order.id}`} · {ticket.order.productNameSnapshot ?? '商品'} · {ticket.order.status}</dd>
              </>
            )}
            {ticket.ban && (
              <>
                <dt className="text-[var(--color-text-muted)]">申诉的封禁</dt>
                <dd data-testid="support-ban-summary">
                  {banReasonLabel(ticket.ban.reasonCode)} · {ticket.ban.reason ?? '未记录理由'}
                  <br />
                  {formatTime(ticket.ban.startsAt ?? ticket.ban.createdAt)} 起 · {ticket.ban.expiresAt ? `${formatTime(ticket.ban.expiresAt)} 到期` : '永久'}
                  {' · '}执行人 {ticket.ban.creator ? personLabel(ticket.ban.creator) : '系统'}
                  {' · '}{banReleasedByAdmin(ticket.ban) ? `已于 ${formatTime(ticket.ban.releasedAt)} 解封` : '仍在生效'}
                </dd>
              </>
            )}
            <dt className="text-[var(--color-text-muted)]">首次响应</dt>
            <dd className={ticket.overdue ? 'text-[var(--color-danger)] font-semibold' : undefined}>
              {ticket.firstRespondedAt ? `已于 ${formatTime(ticket.firstRespondedAt)} 响应` : `截止 ${formatTime(ticket.firstResponseDueAt)}${ticket.overdue ? '（已超时）' : ''}`}
            </dd>
          </dl>

          {ticket.ban?.creator && ticket.assignee?.id === ticket.ban.creator.id && (
            <p className="rounded-xl bg-[var(--color-warning-bg)] px-3 py-2 text-sm text-[var(--color-warning-text)]" role="note">
              当前处理人就是执行这次封禁的管理员，建议换一位管理员复核。
            </p>
          )}

          {canHandle && !closed && !notesOnly && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              {ticket.channel !== 'merchant' && <select
                aria-label="处理人"
                className="input appearance-none cursor-pointer w-auto"
                value={ticket.assignee?.id ?? ''}
                disabled={busy}
                onChange={(e) => {
                  const id = e.target.value ? Number(e.target.value) : null
                  void command({ assign: id, ticketNo: ticket.ticketNo }, (key) => adminAssign(ticket.ticketNo, id, key), '分派失败')
                }}
              >
                <option value="">未分派</option>
                {assignees.map((a) => <option key={a.id} value={a.id}>{personLabel(a)}</option>)}
              </select>}
              {me && ticket.channel !== 'merchant' && ticket.assignee?.id !== me.id && (
                <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => void command({ assign: me.id, ticketNo: ticket.ticketNo }, (key) => adminAssign(ticket.ticketNo, me.id, key), '分派失败')}>
                  分派给我
                </button>
              )}
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={busy}
                onClick={() => {
                  const priority = ticket.priority === 'high' ? 'normal' : 'high'
                  void command({ priority, ticketNo: ticket.ticketNo }, (key) => adminSetPriority(ticket.ticketNo, priority, key), '修改失败')
                }}
              >
                {ticket.priority === 'high' ? '取消加急' : '标记加急'}
              </button>
            </div>
          )}

          <div
            ref={threadScrollRef}
            onScroll={handleThreadScroll}
            className="max-h-[50dvh] sm:max-h-[420px] overflow-y-auto overscroll-contain rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3.5"
            data-testid="admin-support-message-list"
          >
            <div ref={threadContentRef}>
              <TicketThread items={adminThread(ticket.messages)} scope="admin" ticketNo={ticket.ticketNo} />
            </div>
          </div>

          {ticket.channel === 'merchant' && !ticket.escalatedAt && (
            <p className="rounded-xl bg-[var(--color-image-placeholder)] px-3 py-2 text-sm text-[var(--color-text-muted)]" role="note">
              这是买家与店铺的订单会话，尚未申请平台介入：平台只能查看和写内部备注。
            </p>
          )}

          {canHandle && !closed && (
            <div className="flex flex-col gap-4 border-t border-[var(--color-border)] pt-4">
              <ReplyComposer
                onSubmit={reply}
                submitLabel={internal || notesOnly ? '保存内部备注' : '回复用户'}
                placeholder={internal || notesOnly ? '仅管理员可见' : '用户会收到通知'}
                extra={notesOnly ? undefined : (
                  <label className="inline-flex items-center gap-1.5 text-sm cursor-pointer">
                    <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} />内部备注
                  </label>
                )}
              />
              {ticket.status !== 'resolved' && !notesOnly && (
                <div className="flex flex-wrap items-center gap-2">
                  <input className="input flex-1 min-w-[200px]" placeholder="解决说明（可选，用户可见）" value={resolveNote} maxLength={2000} onChange={(e) => setResolveNote(e.target.value)} />
                  {(ticket.ban ? (['upheld', 'released'] as const) : [undefined]).map((appealOutcome) => (
                    <button
                      key={appealOutcome ?? 'resolve'}
                      type="button"
                      className="btn-tonal btn-sm"
                      disabled={busy || (appealOutcome === 'released' && !banReleasedByAdmin(ticket.ban))}
                      onClick={async () => {
                        const note = resolveNote.trim() || undefined
                        if (await command({ resolve: note, appealOutcome, ticketNo: ticket.ticketNo }, (key) => adminResolve(ticket.ticketNo, { note, appealOutcome }, key), '操作失败')) setResolveNote('')
                      }}
                    >
                      {appealOutcome === 'upheld' ? '维持封禁并结案' : appealOutcome === 'released' ? '已解封并结案' : '标记已解决'}
                    </button>
                  ))}
                  {ticket.ban && !banReleasedByAdmin(ticket.ban) && (
                    <p className="w-full text-xs text-[var(--color-text-muted)]">要解封，请由有封禁权限的管理员先在用户管理中解封，再以“已解封”结案；此结论为终审。</p>
                  )}
                </div>
              )}
              {!notesOnly && <div className="flex flex-wrap items-center gap-2">
                <input className="input flex-1 min-w-[200px]" placeholder="关闭原因（仅管理员可见）" value={closeReason} maxLength={500} onChange={(e) => setCloseReason(e.target.value)} />
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={busy || !closeReason.trim()}
                  onClick={() => void command({ close: closeReason.trim(), ticketNo: ticket.ticketNo }, (key) => adminClose(ticket.ticketNo, closeReason.trim(), key), '关闭失败')}
                >
                  关闭工单
                </button>
              </div>}
            </div>
          )}
        </div>
      )}
    </SideSheet>
  )
}
