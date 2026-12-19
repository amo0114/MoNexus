import { useCallback, useEffect, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Headset, RefreshCw, Users } from 'lucide-react'
import { fetchMeWithRoleHealing } from '../api/auth'
import {
  createStaffInvite,
  fetchMemberAttachment,
  getMemberSelf,
  getMemberTicket,
  getStaffOverview,
  leaveShop,
  listAssignableMembers,
  listMemberTickets,
  memberAssign,
  memberClose,
  memberEscalate,
  memberReply,
  memberResolve,
  removeStaff,
  revokeStaffInvite,
  type MemberView,
} from '../api/merchantSupport'
import { getApiErrorCode, getApiErrorMessage } from '../api/error'
import { hasMerchantCapability } from '../auth/merchantAccess'
import { getAuthSessionContext, getAuthSessionScopeKey, matchesAuthSessionContext } from '../auth/sessionContext'
import { useNotificationInvalidation } from '../hooks/useNotificationInvalidation'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import { copyToClipboard } from '../utils/clipboard'
import { IntentKey } from '../utils/governance'
import ConfirmDialog from '../components/ui/ConfirmDialog'
import EmptyState from '../components/ui/EmptyState'
import ErrorState from '../components/ui/ErrorState'
import SideSheet from '../components/ui/SideSheet'
import { Skeleton, TableSkeleton } from '../components/ui/Skeleton'
import ReplyComposer from '../components/support/ReplyComposer'
import TicketThread, { memberThread } from '../components/support/TicketThread'
import { STATUS_TONE, categoryLabel, formatTime } from '../components/support/supportLabels'
import MerchantShell from '../components/merchant/MerchantShell'
import type { AssignableMember, MemberTicket, MemberTicketSummary, MerchantMemberSelf, Page, StaffOverview, TicketStatus } from '../types/support'

const PAGE_SIZE = 20
const VIEWS: Array<[MemberView, string]> = [
  ['active', '未关闭'],
  ['mine', '分派给我'],
  ['unassigned', '未分派'],
  ['escalated', '平台已介入'],
  ['closed', '已关闭'],
]
const MEMBER_STATUS: Record<TicketStatus, string> = { open: '待回复', waiting_requester: '等待买家', resolved: '已解决', closed: '已关闭' }

/**
 * Order-conversation workbench shared by the shop owner and its staff. Staff
 * keep a normal user account; everything here is scoped by the server to the
 * one shop this account belongs to.
 */
export default function MerchantSupportPage() {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const showToast = useAppStore((s) => s.showToast)
  const user = useAuthStore((s) => s.user)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const [self, setSelf] = useState<MerchantMemberSelf | null>(null)
  const [fatal, setFatal] = useState<{ message: string; retryable: boolean } | null>(null)
  const [view, setView] = useState<MemberView>('active')
  const [page, setPage] = useState(1)
  const [dataState, setDataState] = useState<{
    view: MemberView
    page: number
    data: Page<MemberTicketSummary>
  } | null>(null)
  const [errorState, setErrorState] = useState<{
    view: MemberView
    page: number
    message: string
  } | null>(null)
  const [staffOpen, setStaffOpen] = useState(false)
  const [leaveOpen, setLeaveOpen] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const openNo = params.get('ticket')
  const accessGenRef = useRef(0)
  const selfRequestRef = useRef(0)
  const listRequestRef = useRef(0)
  const listFilterGenRef = useRef(0)
  const foregroundListRequestRef = useRef(0)
  const committedListSeqRef = useRef(0)
  const activeFilterRef = useRef({ view, page })
  activeFilterRef.current = { view, page }
  const selfRef = useRef<MerchantMemberSelf | null>(self)
  selfRef.current = self
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      accessGenRef.current += 1
      selfRequestRef.current += 1
      listFilterGenRef.current += 1
      listRequestRef.current += 1
    }
  }, [])

  // Render-time filter/page gate: switching tabs immediately hides the prior
  // filter's rows so users never see actionable items from another tab while loading.
  const data = dataState && dataState.view === view && dataState.page === page ? dataState.data : null
  const error = errorState && errorState.view === view && errorState.page === page ? errorState.message : null

  const setOpenNo = useCallback((ticketNo: string | null) => {
    setParams((prev) => {
      if (!ticketNo && !prev.has('ticket')) return prev
      if (ticketNo && prev.get('ticket') === ticketNo) return prev
      const next = new URLSearchParams(prev)
      if (ticketNo) next.set('ticket', ticketNo)
      else next.delete('ticket')
      return next
    }, { replace: true })
  }, [setParams])
  const setOpenNoRef = useRef(setOpenNo)
  setOpenNoRef.current = setOpenNo

  // E5 / P1-R2-01: immediately clear all cached list/detail/member data on 403/404 revocation
  // and bump ALL generation counters (accessGen, selfRequest, listFilterGen, listRequest)
  // so no stale in-flight self/list/detail/action response can repopulate the revoked view.
  const evictRevokedView = useCallback((message: string) => {
    accessGenRef.current += 1
    selfRequestRef.current += 1
    listFilterGenRef.current += 1
    listRequestRef.current += 1
    foregroundListRequestRef.current += 1
    committedListSeqRef.current = 0
    setSelf(null)
    setDataState(null)
    setErrorState(null)
    setStaffOpen(false)
    setOpenNoRef.current(null)
    setFatal({ message, retryable: false })
  }, [])

  const loadSelf = useCallback(async (opts?: { background?: boolean }) => {
    const reqId = ++selfRequestRef.current
    const reqAccessGen = accessGenRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const background = opts?.background === true
    if (!background) setFatal(null)
    try {
      const next = await getMemberSelf()
      if (
        !mountedRef.current
        || reqId !== selfRequestRef.current
        || accessGenRef.current !== reqAccessGen
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
      ) {
        return
      }
      setSelf((prev) => (
        prev
        && prev.merchantId === next.merchantId
        && prev.merchantName === next.merchantName
        && prev.memberRole === next.memberRole
        && prev.canWrite === next.canWrite
          ? prev
          : next
      ))
      setFatal(null)
    } catch (err) {
      if (
        !mountedRef.current
        || reqId !== selfRequestRef.current
        || accessGenRef.current !== reqAccessGen
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
      ) {
        return
      }
      const status = (err as { response?: { status?: number } })?.response?.status
      const code = (err as { response?: { data?: { error?: { code?: string } } } })?.response?.data?.error?.code
      const denied = status === 403 || status === 404 || code === 'FORBIDDEN'
      if (denied) {
        evictRevokedView(getApiErrorMessage(err, '无法进入店铺工作台'))
        return
      }
      if (!background) {
        setFatal({
          message: getApiErrorMessage(err, '无法进入店铺工作台'),
          retryable: true,
        })
      }
    }
  }, [evictRevokedView])

  useEffect(() => {
    void loadSelf()
    return () => {
      accessGenRef.current += 1
      selfRequestRef.current += 1
    }
  }, [loadSelf, currentSessionKey])

  const load = useCallback(async (opts?: { background?: boolean }) => {
    const reqId = ++listRequestRef.current
    const reqFilterGen = listFilterGenRef.current
    const reqAccessGen = accessGenRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const background = opts?.background === true
    if (!background) foregroundListRequestRef.current = reqId
    const reqView = view
    const reqPage = page
    if (!background) {
      setErrorState((prev) => (prev?.view === reqView && prev.page === reqPage ? null : prev))
    }
    try {
      const next = await listMemberTickets({ view: reqView, page: reqPage, pageSize: PAGE_SIZE })
      if (
        !mountedRef.current
        || accessGenRef.current !== reqAccessGen
        || listFilterGenRef.current !== reqFilterGen
        || activeFilterRef.current.view !== reqView
        || activeFilterRef.current.page !== reqPage
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
        || reqId <= committedListSeqRef.current
      ) {
        return
      }
      committedListSeqRef.current = reqId
      setDataState({ view: reqView, page: reqPage, data: next })
      setErrorState(null)
    } catch (err) {
      if (
        !mountedRef.current
        || accessGenRef.current !== reqAccessGen
        || listFilterGenRef.current !== reqFilterGen
        || activeFilterRef.current.view !== reqView
        || activeFilterRef.current.page !== reqPage
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
        || reqId <= committedListSeqRef.current
      ) {
        return
      }
      const status = (err as { response?: { status?: number } })?.response?.status
      const code = (err as { response?: { data?: { error?: { code?: string } } } })?.response?.data?.error?.code
      if (status === 403 || status === 404 || code === 'FORBIDDEN') {
        if (reqId !== listRequestRef.current) return
        evictRevokedView(getApiErrorMessage(err, '无法进入店铺工作台'))
        return
      }
      if (
        background
        || reqId !== foregroundListRequestRef.current
        || committedListSeqRef.current > 0
      ) {
        return
      }
      setErrorState({ view: reqView, page: reqPage, message: getApiErrorMessage(err, '会话加载失败') })
    }
  }, [view, page, evictRevokedView])

  const loadRef = useRef(load)
  loadRef.current = load
  const refreshCurrentList = useCallback(() => {
    void loadRef.current({ background: true })
  }, [])

  // E1 / E5: cs.sync(merchant) proactively re-authenticates membership and refreshes active views.
  const handleMerchantSync = useCallback(() => {
    void loadSelf({ background: true })
    if (selfRef.current) {
      void loadRef.current({ background: true })
    }
  }, [loadSelf])
  useNotificationInvalidation('cs.merchant', handleMerchantSync)
  useNotificationInvalidation('all.visible', handleMerchantSync)

  useEffect(() => {
    if (!self) return
    listFilterGenRef.current += 1
    committedListSeqRef.current = 0
    void load()
    return () => {
      listFilterGenRef.current += 1
      listRequestRef.current += 1
      foregroundListRequestRef.current += 1
    }
  }, [self, load])

  const leaveDialog = (
    <ConfirmDialog
      open={leaveOpen}
      onOpenChange={setLeaveOpen}
      title="退出店铺？"
      description="退出后你将无法再查看和处理这家店铺的会话，分派给你的会话会变为未分派。"
      confirmLabel="退出"
      tone="danger"
      onConfirm={async () => {
        if (leaving) return
        setLeaveOpen(false)
        setLeaving(true)
        const context = getAuthSessionContext(useAuthStore.getState())
        try {
          await leaveShop()
          if (context) {
            await fetchMeWithRoleHealing()
              .then((me) => {
                if (matchesAuthSessionContext(context, getAuthSessionContext(useAuthStore.getState()))) {
                  useAuthStore.getState().setUser(me, context)
                }
              })
              .catch(() => undefined)
          }
          showToast('已退出店铺', 'success')
          navigate('/', { replace: true })
        } catch (err) {
          showToast(getApiErrorMessage(err, '退出失败'), 'error')
        } finally {
          setLeaving(false)
        }
      }}
    />
  )

  // Shop owners navigate /merchant-support inside the unified MerchantShell only after
  // server-confirmed owner membership and without a fatal revocation; plain staff and
  // historical applicants who also serve as staff stay on the standalone workbench.
  const showMerchantShell = !fatal
    && hasMerchantCapability(user, 'history.read')
    && self?.memberRole === 'owner'
  const wrapContent = (content: ReactNode) => (
    showMerchantShell ? <MerchantShell active="conversations">{content}</MerchantShell> : content
  )

  if (fatal) {
    const canLeaveRestrictedShop = !fatal.retryable && Boolean(user?.merchantStaff)
    return wrapContent(
      <div className={showMerchantShell ? 'card space-y-4' : 'card max-w-3xl mx-auto space-y-4'}>
        <ErrorState
          title="无法进入店铺工作台"
          description={fatal.message}
          onRetry={fatal.retryable ? () => void loadSelf() : undefined}
          testId="merchant-support-fatal"
        />
        {canLeaveRestrictedShop && (
          <div className="flex flex-col items-center gap-2 border-t border-[var(--color-border)] pt-4 text-center">
            <p className="text-xs text-[var(--color-text-muted)]">
              当前无法查看「{user!.merchantStaff!.merchantName}」的订单会话；如不再担任该店客服，可主动退出团队。
            </p>
            <button type="button" className="btn-secondary btn-sm" disabled={leaving} onClick={() => setLeaveOpen(true)}>
              {leaving ? '退出中…' : '退出店铺'}
            </button>
          </div>
        )}
        {leaveDialog}
      </div>,
    )
  }
  if (!self) {
    return wrapContent(<div className={showMerchantShell ? undefined : 'max-w-5xl mx-auto'}><TableSkeleton /></div>)
  }

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1
  return wrapContent(
    <div
      className={showMerchantShell ? 'fade-in flex flex-col gap-4' : 'fade-in max-w-5xl mx-auto flex flex-col gap-4'}
      data-testid="merchant-support-page"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-heading text-xl font-bold text-[var(--color-text)] flex items-center gap-2">
          <Headset className="w-5 h-5 text-[var(--color-primary)]" aria-hidden="true" />订单会话 · {self.merchantName}
        </h1>
        <div className="flex gap-2">
          {self.memberRole === 'owner' && self.canWrite && (
            <button type="button" className="btn-secondary btn-sm inline-flex items-center gap-1" onClick={() => setStaffOpen(true)} data-testid="merchant-support-staff">
              <Users className="w-4 h-4" aria-hidden="true" />客服管理
            </button>
          )}
          {self.memberRole === 'staff' && (
            <button type="button" className="btn-secondary btn-sm" onClick={() => setLeaveOpen(true)}>退出店铺</button>
          )}
          <button type="button" className="btn-secondary btn-sm inline-flex items-center gap-1" onClick={() => void load()}>
            <RefreshCw className="w-4 h-4" aria-hidden="true" />刷新
          </button>
        </div>
      </div>
      {!self.canWrite && <p className="rounded-xl bg-[var(--color-warning-bg)] px-3 py-2 text-sm text-[var(--color-warning-text)]">店铺当前状态只允许查看会话。</p>}

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="会话筛选">
        {VIEWS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={view === key}
            className={view === key ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}
            onClick={() => { setView(key); setPage(1) }}
          >
            {label}
          </button>
        ))}
      </div>

      {error ? (
        <ErrorState title="会话加载失败" description={error} onRetry={load} />
      ) : !data ? (
        <TableSkeleton />
      ) : data.items.length === 0 ? (
        <EmptyState icon={Headset} spotIcon="empty-support" title="没有符合条件的会话" compact />
      ) : (
        <ul className="card divide-y divide-[var(--color-border)] p-0 overflow-hidden">
          {data.items.map((t) => (
            <li key={t.ticketNo}>
              <button
                type="button"
                className="w-full text-left px-4 py-3 flex flex-col gap-1 hover:bg-[color-mix(in_srgb,var(--color-primary)_5%,transparent)] cursor-pointer"
                onClick={() => setOpenNo(t.ticketNo)}
                data-testid="merchant-support-row"
              >
                <span className="flex items-center justify-between gap-3">
                  <span className="font-semibold text-[var(--color-text)] truncate">{t.order?.productNameSnapshot ?? t.subject}</span>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_TONE[t.status]}`}>{MEMBER_STATUS[t.status]}</span>
                </span>
                <span className="text-xs text-[var(--color-text-muted)] flex flex-wrap gap-x-3">
                  <span>{categoryLabel(t.category)}</span>
                  <span>{t.order?.orderNo ?? t.ticketNo}</span>
                  <span>{t.buyer.nickname ?? t.buyer.email}</span>
                  <span>处理人 {t.assignee?.nickname ?? '未分派'}</span>
                  {t.escalatedAt && <span className="text-[var(--color-warning-text)]">平台已介入</span>}
                  {t.overdue && <span className="text-[var(--color-danger)] font-semibold">超过 24 小时未回复</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {data && pages > 1 && (
        <div className="flex justify-center items-center gap-3 text-sm">
          <button type="button" className="btn-secondary btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</button>
          <span>{page} / {pages}</span>
          <button type="button" className="btn-secondary btn-sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>下一页</button>
        </div>
      )}

      <ConversationSheet
        self={self}
        ticketNo={openNo}
        accessGenRef={accessGenRef}
        onClose={() => setOpenNo(null)}
        onChanged={refreshCurrentList}
        onAccessDenied={evictRevokedView}
      />
      {self.memberRole === 'owner' && self.canWrite && <StaffSheet open={staffOpen} onOpenChange={setStaffOpen} />}
      {leaveDialog}
    </div>,
  )
}

function ConversationSheet({ self, ticketNo, accessGenRef, onClose, onChanged, onAccessDenied }: {
  self: MerchantMemberSelf
  ticketNo: string | null
  accessGenRef: MutableRefObject<number>
  onClose: () => void
  onChanged: () => void
  onAccessDenied: (message: string) => void
}) {
  const showToast = useAppStore((s) => s.showToast)
  const [ticketState, setTicketState] = useState<{ ticketNo: string; ticket: MemberTicket } | null>(null)
  const [errorState, setErrorState] = useState<{ ticketNo: string; message: string; notFound: boolean } | null>(null)
  const [members, setMembers] = useState<AssignableMember[]>([])
  const [internal, setInternal] = useState(false)
  const [busy, setBusy] = useState(false)
  const [closeReason, setCloseReason] = useState('')
  const replyIntent = useRef(new IntentKey())
  const detailRequestRef = useRef(0)
  const openGenRef = useRef(0)
  const activeTicketNoRef = useRef<string | null>(ticketNo)
  const mountedRef = useRef(true)

  if (activeTicketNoRef.current !== ticketNo) {
    activeTicketNoRef.current = ticketNo
    openGenRef.current += 1
    detailRequestRef.current += 1
  }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      openGenRef.current += 1
      detailRequestRef.current += 1
    }
  }, [])

  const ticket = ticketNo && ticketState?.ticketNo === ticketNo ? ticketState.ticket : null
  const error = ticketNo && errorState?.ticketNo === ticketNo ? errorState : null

  const loadDetail = useCallback(async (opts?: { background?: boolean }) => {
    const reqId = ++detailRequestRef.current
    const reqOpenGen = openGenRef.current
    const reqAccessGen = accessGenRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const background = opts?.background === true
    if (!background) {
      setErrorState((prev) => (prev?.ticketNo === ticketNo ? null : prev))
    }
    if (!ticketNo) {
      setTicketState(null)
      setMembers([])
      return
    }
    const targetNo = ticketNo
    const stillCurrent = () =>
      mountedRef.current
      && accessGenRef.current === reqAccessGen
      && reqId === detailRequestRef.current
      && openGenRef.current === reqOpenGen
      && activeTicketNoRef.current === targetNo
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
    try {
      const next = await getMemberTicket(targetNo)
      if (!stillCurrent()) return
      setTicketState({ ticketNo: targetNo, ticket: next })
      setErrorState(null)
      listAssignableMembers()
        .then((list) => { if (stillCurrent()) setMembers(list) })
        .catch(() => { if (stillCurrent()) setMembers([]) })
    } catch (err) {
      if (!stillCurrent()) return
      const status = (err as { response?: { status?: number } })?.response?.status
      const code = (err as { response?: { data?: { error?: { code?: string } } } })?.response?.data?.error?.code
      if (status === 403 || code === 'FORBIDDEN') {
        openGenRef.current += 1
        detailRequestRef.current += 1
        setTicketState(null)
        setMembers([])
        setBusy(false)
        onAccessDenied(getApiErrorMessage(err, '无法进入店铺工作台'))
        return
      }
      if (status === 404) {
        openGenRef.current += 1
        detailRequestRef.current += 1
        setTicketState(null)
        setMembers([])
        setBusy(false)
        setErrorState({
          ticketNo: targetNo,
          message: getApiErrorMessage(err, '该会话不存在或无权查看'),
          notFound: true,
        })
        return
      }
      if (!background) {
        setErrorState({
          ticketNo: targetNo,
          message: getApiErrorMessage(err, '会话加载失败'),
          notFound: false,
        })
      }
    }
  }, [ticketNo, onAccessDenied, accessGenRef])

  const handleDetailSync = useCallback(() => {
    if (!activeTicketNoRef.current) return
    void loadDetail({ background: true })
  }, [loadDetail])
  useNotificationInvalidation('cs.merchant', handleDetailSync)
  useNotificationInvalidation('all.visible', handleDetailSync)

  useEffect(() => {
    openGenRef.current += 1
    replyIntent.current.reset()
    setInternal(false)
    setCloseReason('')
    setBusy(false)
    void loadDetail()
    return () => {
      openGenRef.current += 1
      detailRequestRef.current += 1
    }
  }, [loadDetail])

  const loadAttachment = useCallback((id: number) => fetchMemberAttachment(ticketNo ?? '', id), [ticketNo])

  async function act(run: () => Promise<MemberTicket>, failure: string) {
    const targetNo = ticket?.ticketNo ?? ticketNo
    if (!targetNo) return false
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const reqOpenGen = openGenRef.current
    const reqAccessGen = accessGenRef.current
    const ownsTarget = () =>
      mountedRef.current
      && accessGenRef.current === reqAccessGen
      && openGenRef.current === reqOpenGen
      && activeTicketNoRef.current === targetNo
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
    setBusy(true)
    try {
      const updated = await run()
      if (ownsTarget()) {
        setTicketState({ ticketNo: targetNo, ticket: updated })
      }
      if (
        mountedRef.current
        && accessGenRef.current === reqAccessGen
        && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
      ) {
        onChanged()
      }
      return ownsTarget()
    } catch (err) {
      if (ownsTarget()) {
        const status = (err as { response?: { status?: number } })?.response?.status
        const code = (err as { response?: { data?: { error?: { code?: string } } } })?.response?.data?.error?.code
        if (status === 403 || code === 'FORBIDDEN') {
          openGenRef.current += 1
          detailRequestRef.current += 1
          setTicketState(null)
          setMembers([])
          setBusy(false)
          onAccessDenied(getApiErrorMessage(err, '无法进入店铺工作台'))
          return false
        }
        if (status === 404) {
          openGenRef.current += 1
          detailRequestRef.current += 1
          setTicketState(null)
          setMembers([])
          setBusy(false)
          setErrorState({
            ticketNo: targetNo,
            message: getApiErrorMessage(err, '该会话不存在或无权查看'),
            notFound: true,
          })
          return false
        }
        showToast(getApiErrorMessage(err, failure), 'error')
      }
      return false
    } finally {
      if (ownsTarget()) setBusy(false)
    }
  }

  async function reply(body: string, files: File[]) {
    if (!ticket) return false
    const targetNo = ticket.ticketNo
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const reqOpenGen = openGenRef.current
    const reqAccessGen = accessGenRef.current
    const ownsTarget = () =>
      mountedRef.current
      && accessGenRef.current === reqAccessGen
      && openGenRef.current === reqOpenGen
      && activeTicketNoRef.current === targetNo
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
    try {
      const key = replyIntent.current.for({ openGen: reqOpenGen, ticketNo: targetNo, body, internal, files: files.map((f) => [f.name, f.size]) })
      const updated = await memberReply(targetNo, { body, internal }, files, key)
      if (ownsTarget()) {
        setTicketState({ ticketNo: targetNo, ticket: updated })
        replyIntent.current.reset()
      }
      if (
        mountedRef.current
        && accessGenRef.current === reqAccessGen
        && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
      ) {
        onChanged()
      }
      return ownsTarget()
    } catch (err) {
      if (ownsTarget()) {
        const status = (err as { response?: { status?: number } })?.response?.status
        const code = (err as { response?: { data?: { error?: { code?: string } } } })?.response?.data?.error?.code
        if (status === 403 || code === 'FORBIDDEN') {
          openGenRef.current += 1
          detailRequestRef.current += 1
          setTicketState(null)
          setMembers([])
          setBusy(false)
          onAccessDenied(getApiErrorMessage(err, '无法进入店铺工作台'))
          return false
        }
        if (status === 404) {
          openGenRef.current += 1
          detailRequestRef.current += 1
          setTicketState(null)
          setMembers([])
          setBusy(false)
          setErrorState({
            ticketNo: targetNo,
            message: getApiErrorMessage(err, '该会话不存在或无权查看'),
            notFound: true,
          })
          return false
        }
        showToast(getApiErrorMessage(err, '发送失败'), 'error')
      }
      return false
    }
  }

  const writable = self.canWrite && ticket && ticket.status !== 'closed'
  return (
    <SideSheet
      open={Boolean(ticketNo)}
      onOpenChange={(open) => { if (!open) onClose() }}
      title={ticket?.order?.productNameSnapshot ?? '订单会话'}
      description={ticket ? `${ticket.ticketNo} · ${categoryLabel(ticket.category)}` : undefined}
      meta={ticket && <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_TONE[ticket.status]}`}>{MEMBER_STATUS[ticket.status]}</span>}
      locked={busy}
      testId="merchant-support-sheet"
    >
      {error ? (
        error.notFound ? (
          <EmptyState icon={Headset} spotIcon="empty-support" title="会话不存在或无权查看" description={error.message} compact />
        ) : (
          <ErrorState title="会话加载失败" description={error.message} onRetry={() => void loadDetail()} testId="merchant-support-detail-error" />
        )
      ) : !ticket ? (
        <div className="space-y-4 py-2" role="status" aria-label="正在加载会话" data-testid="merchant-support-detail-skeleton">
          <div className="space-y-2">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-1/2" />
          </div>
          <Skeleton className="h-20 w-5/6 rounded-xl" />
          <Skeleton className="h-16 w-4/6 rounded-xl ml-auto" />
          <Skeleton className="h-24 w-full rounded-xl" />
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            <dt className="text-[var(--color-text-muted)]">买家</dt>
            <dd className="break-all">{ticket.buyer.nickname ? `${ticket.buyer.nickname} · ` : ''}{ticket.buyer.email}</dd>
            {ticket.order && (
              <>
                <dt className="text-[var(--color-text-muted)]">订单</dt>
                <dd>
                  {ticket.order.orderNo ?? `#${ticket.order.id}`} · {ticket.order.offerNameSnapshot ?? '默认规格'} · {ticket.order.price} 积分 · {ticket.order.status}
                  <br />下单于 {formatTime(ticket.order.createdAt)}
                </dd>
              </>
            )}
            {ticket.escalatedAt && (
              <>
                <dt className="text-[var(--color-text-muted)]">平台介入</dt>
                <dd>{formatTime(ticket.escalatedAt)} 起，结案由平台处理</dd>
              </>
            )}
          </dl>

          {writable && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <select
                aria-label="处理人"
                className="input appearance-none cursor-pointer w-auto"
                value={ticket.assignee?.id ?? ''}
                disabled={busy}
                onChange={(e) => {
                  const id = e.target.value ? Number(e.target.value) : null
                  void act(() => memberAssign(ticket.ticketNo, id), '分派失败')
                }}
              >
                <option value="">未分派</option>
                {members.map((m) => <option key={m.id} value={m.id}>{m.nickname ?? m.email ?? `成员 #${m.id}`}{m.role === 'owner' ? '（店主）' : ''}</option>)}
              </select>
              {!ticket.escalatedAt && (
                <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => void act(() => memberEscalate(ticket.ticketNo), '申请失败')}>
                  申请平台介入
                </button>
              )}
            </div>
          )}

          <TicketThread items={memberThread(ticket.messages)} scope="requester" ticketNo={ticket.ticketNo} loadAttachment={loadAttachment} />

          {writable && (
            <div className="flex flex-col gap-4 border-t border-[var(--color-border)] pt-4">
              <ReplyComposer
                onSubmit={reply}
                submitLabel={internal ? '保存店内备注' : '回复买家'}
                placeholder={internal ? '仅本店成员和平台可见' : '买家会收到通知'}
                extra={(
                  <label className="inline-flex items-center gap-1.5 text-sm cursor-pointer">
                    <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} />店内备注
                  </label>
                )}
              />
              {!ticket.escalatedAt && (
                <div className="flex flex-wrap items-center gap-2">
                  {ticket.status !== 'resolved' && (
                    <button type="button" className="btn-tonal btn-sm" disabled={busy} onClick={() => void act(() => memberResolve(ticket.ticketNo), '操作失败')}>
                      标记已解决
                    </button>
                  )}
                  <input className="input flex-1 min-w-[200px]" placeholder="关闭原因（买家不可见）" value={closeReason} maxLength={500} onChange={(e) => setCloseReason(e.target.value)} />
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    disabled={busy || !closeReason.trim()}
                    onClick={async () => { if (await act(() => memberClose(ticket.ticketNo, closeReason.trim()), '关闭失败')) setCloseReason('') }}
                  >
                    关闭会话
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </SideSheet>
  )
}

function StaffSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const merchantStatus = useAuthStore((s) => s.user?.merchant?.status)
  const showToast = useAppStore((s) => s.showToast)
  const [data, setData] = useState<StaffOverview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [link, setLink] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const requestRef = useRef(0)

  const load = useCallback(async () => {
    const reqId = ++requestRef.current
    setLoading(true)
    setError(null)
    try {
      const next = await getStaffOverview()
      if (reqId !== requestRef.current) return
      if (next.canInviteStaff === false) setLink(null)
      setData(next)
      setError(null)
    } catch (err) {
      if (reqId !== requestRef.current) return
      const message = getApiErrorMessage(err, '客服列表加载失败')
      setError(message)
      showToast(message, 'error')
    } finally {
      if (reqId === requestRef.current) setLoading(false)
    }
  }, [showToast])

  useEffect(() => {
    if (!open) return
    setLink(null)
    void load()
    return () => { requestRef.current += 1 }
  }, [open, load])

  async function run(action: () => Promise<unknown>, failure: string) {
    setBusy(true)
    try {
      await action()
      void load()
    } catch (err) {
      showToast(getApiErrorMessage(err, failure), 'error')
      if (getApiErrorCode(err) === 'FORBIDDEN') {
        setLink(null)
        void load()
      }
    } finally {
      setBusy(false)
    }
  }

  const canInvite = merchantStatus !== 'suspended' && (data?.canInviteStaff ?? merchantStatus === 'active')
  return (
    <SideSheet open={open} onOpenChange={onOpenChange} title="客服管理" description="客服只能处理本店的订单会话，看不到商品、结算和交付内容。" testId="merchant-staff-sheet">
      {loading && !data ? (
        <div className="space-y-3 py-2" role="status" aria-label="正在加载客服列表" data-testid="merchant-staff-skeleton">
          <div className="flex items-center justify-between gap-3">
            <Skeleton className="h-5 w-32" />
            <Skeleton className="h-8 w-24 rounded-lg" />
          </div>
          <Skeleton className="h-12 w-full rounded-lg" />
          <Skeleton className="h-12 w-full rounded-lg" />
        </div>
      ) : error && !data ? (
        <ErrorState title="客服列表加载失败" description={error} onRetry={() => void load()} testId="merchant-staff-error" />
      ) : !data ? (
        <div className="space-y-3 py-2" role="status" aria-label="正在加载客服列表">
          <Skeleton className="h-12 w-full rounded-lg" />
        </div>
      ) : (
        <div className="flex flex-col gap-5 text-sm">
          {error && (
            <div
              role="alert"
              data-testid="merchant-staff-refresh-error"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[var(--color-danger-bg)] px-3 py-2 text-xs text-[var(--color-danger)]"
            >
              <span>刷新失败：{error}（当前显示上次加载结果）</span>
              <button
                type="button"
                className="btn-secondary btn-sm text-xs"
                disabled={loading}
                onClick={() => void load()}
              >
                {loading ? '刷新中…' : '重试'}
              </button>
            </div>
          )}
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-[var(--color-text)]">在职客服（{data.staff.length}/{data.limit}）</h3>
              <button
                type="button"
                className="btn-primary btn-sm"
                disabled={!canInvite || busy || data.staff.length >= data.limit}
                onClick={() => void run(async () => {
                  const invite = await createStaffInvite()
                  setLink(`${window.location.origin}/merchant-support/join?token=${invite.token}`)
                }, '生成邀请失败')}
              >
                生成邀请链接
              </button>
            </div>
            {!canInvite && <p className="text-xs text-[var(--color-text-muted)]">店铺当前不能发送邀请。恢复营业后需重新发送，在职客服可继续处理已有会话。</p>}
            {link && canInvite && (
              <div className="rounded-xl border border-[var(--color-border)] p-3 flex flex-col gap-2" data-testid="merchant-staff-invite-link">
                <p className="text-xs text-[var(--color-text-muted)]">链接 24 小时内有效、只能使用一次，只会显示这一次。</p>
                <code className="break-all text-xs">{link}</code>
                <button type="button" className="btn-secondary btn-sm self-start" onClick={async () => showToast((await copyToClipboard(link)) ? '已复制' : '复制失败，请手动复制', 'info')}>
                  复制链接
                </button>
              </div>
            )}
            {data.staff.length === 0 ? (
              <p className="text-[var(--color-text-muted)]">还没有客服。</p>
            ) : (
              <ul className="divide-y divide-[var(--color-border)]">
                {data.staff.map((s) => (
                  <li key={s.id} className="flex items-center justify-between gap-3 py-2">
                    <span className="break-all">{s.user.nickname ?? s.user.email}<span className="text-xs text-[var(--color-text-muted)]"> · {s.user.email} · {formatTime(s.createdAt)} 加入</span></span>
                    <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => void run(() => removeStaff(s.id), '移除失败')}>移除</button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {data.invites.length > 0 && (
            <section className="flex flex-col gap-2">
              <h3 className="font-semibold text-[var(--color-text)]">未使用的邀请</h3>
              <ul className="divide-y divide-[var(--color-border)]">
                {data.invites.map((i) => (
                  <li key={i.id} className="flex items-center justify-between gap-3 py-2">
                    <span>{formatTime(i.createdAt)} 生成 · {formatTime(i.expiresAt)} 失效</span>
                    <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => void run(() => revokeStaffInvite(i.id), '撤销失败')}>撤销</button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </SideSheet>
  )
}
