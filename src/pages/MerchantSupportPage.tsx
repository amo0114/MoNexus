import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { Bot, Headset, MessageCircle, RefreshCw, Sparkles, Users } from 'lucide-react'
import { fetchMeWithRoleHealing } from '../api/auth'
import {
  claimMemberTicket,
  createStaffInvite,
  fetchMemberAttachment,
  getMemberSelf,
  getMemberTicket,
  getMerchantCsSummary,
  getMerchantUnreadSummary,
  getStaffOverview,
  leaveShop,
  listAssignableMembers,
  listMemberTickets,
  markMemberTicketRead,
  memberAssign,
  memberClose,
  memberEscalate,
  memberReply,
  memberResolve,
  releaseMemberTicket,
  removeStaff,
  revokeStaffInvite,
  updateDutyStatus,
  type MemberView,
} from '../api/merchantSupport'
import { listMerchantPreSales, type MerchantPreSalesView } from '../api/preSales'
import { getApiErrorCode, getApiErrorMessage } from '../api/error'
import { hasMerchantCapability } from '../auth/merchantAccess'
import { getAuthSessionContext, getAuthSessionScopeKey, matchesAuthSessionContext } from '../auth/sessionContext'
import {
  maxMessageIdOf,
  mergeMessagesById,
  useCsDegradedPolling,
} from '../hooks/useCsConversationSync'
import { useNotificationInvalidation } from '../hooks/useNotificationInvalidation'
import { useMerchantCsPresence } from '../hooks/useMerchantCsPresence'
import { useChatBottomAnchor } from '../hooks/useChatBottomAnchor'
import { useMerchantReadReceiptDwell } from '../hooks/useMerchantReadReceiptDwell'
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
import { isEligibleBuyerMessageForMerchantReceipt } from '../components/support/readReceipt'
import {
  PRE_SALES_STATUS_LABELS,
  PRE_SALES_STATUS_TONE,
  RECEPTION_STATUS_LABELS,
  RECEPTION_STATUS_TONE,
  STATUS_TONE,
  categoryLabel,
  formatTime,
} from '../components/support/supportLabels'
import MerchantShell from '../components/merchant/MerchantShell'
import MerchantPreSalesSheet from '../components/merchant/MerchantPreSalesSheet'
import MerchantCsDutyBar from '../components/merchant/MerchantCsDutyBar'
import MerchantCsTeamPresenceStrip, {
  CS_PRESENCE_STATE_LABELS,
  MerchantMemberPresenceBadge,
} from '../components/merchant/MerchantCsTeamPresenceStrip'
import MerchantCsSharedReadControl from '../components/merchant/MerchantCsSharedReadControl'
import { MerchantCsReceptionBar, StrictModeClaimRequiredCard } from '../components/merchant/MerchantCsReceptionBar'
import {
  CS_DUTY_STATUS_LABELS,
  getApiErrorStatus,
  isAlreadyClaimedError,
  isClaimRequiredError,
  isDutyNotActiveError,
  isRedactedTicketActionResponse,
  isShopRevocationError,
  resolveAfterSalesViewerAccess,
} from '../components/merchant/merchantCsAccess'
import type {
  AssignableMember,
  MemberTicket,
  MemberTicketSummary,
  MerchantMemberSelf,
  MerchantShopPresenceView,
  MerchantStaffCsSummary,
  MerchantTicketActionResponse,
  MerchantUnreadSummary,
  Page,
  PreSalesMerchantListItem,
  StaffOverview,
  TicketStatus,
} from '../types/support'

const PAGE_SIZE = 20
type WorkbenchChannel = 'after_sales' | 'pre_sales'

const VIEWS: Array<[MemberView, string]> = [
  ['active', '未关闭'],
  ['waiting_human', '待人工'],
  ['claimed_by_me', '我接待的'],
  ['mine', '分派给我'],
  ['unassigned', '未分派'],
  ['escalated', '平台已介入'],
  ['closed', '已关闭'],
]
const PRE_SALES_VIEWS: Array<[MerchantPreSalesView, string]> = [
  ['active', '进行中'],
  ['waiting_human', '待人工'],
  ['mine', '我接待的'],
  ['closed', '已关闭'],
  ['all', '全部'],
]
const MEMBER_STATUS: Record<TicketStatus, string> = { open: '待回复', waiting_requester: '等待买家', resolved: '已解决', closed: '已关闭' }

/**
 * Monotonically merges an incoming merchant ticket detail snapshot (`P2-01`):
 * - Always union-merges `messages` by ID.
 * - `receiptEffectiveAt` reflects the global admin kill-switch and is arbitrated strictly by
 *   request-start sequence (`receiptSupersededByOrder`), preventing a delayed earlier mutation
 *   response from re-enabling the dwell gate after a newer sync observed `receiptEffectiveAt: null`.
 */
function mergeMemberTicket(
  prev: MemberTicket | null,
  incoming: MemberTicket,
  opts: {
    incremental?: boolean
    isMutation?: boolean
    headerSupersededByOrder?: boolean
    receiptSupersededByOrder?: boolean
  } = {},
): { merged: MemberTicket; authoritativeHeader: boolean } {
  if (!prev || prev.ticketNo !== incoming.ticketNo) {
    return { merged: incoming, authoritativeHeader: true }
  }
  const mergedMessages = mergeMessagesById(prev.messages, incoming.messages)
  const prevMaxId = maxMessageIdOf(prev.messages)
  const incomingMaxId = maxMessageIdOf(incoming.messages)
  const prevActivityMs = Date.parse(prev.lastActivityAt) || 0
  const incomingActivityMs = Date.parse(incoming.lastActivityAt) || 0
  const incomingStrictlyNewer = incomingMaxId > prevMaxId || incomingActivityMs > prevActivityMs
  const incomingStrictlyOlder =
    (!opts.incremental && incoming.messages.length > 0 && incomingMaxId < prevMaxId)
    || incomingActivityMs < prevActivityMs

  const receiptEffectiveAt = opts.receiptSupersededByOrder
    ? (prev.receiptEffectiveAt !== undefined ? prev.receiptEffectiveAt : incoming.receiptEffectiveAt)
    : (incoming.receiptEffectiveAt !== undefined ? incoming.receiptEffectiveAt : prev.receiptEffectiveAt)

  // Separate config-level `receiptEffectiveAt` sequence gating from business header freshness
  // so a successful claim/assign mutation updates reception status even if a newer sync turned off receipts.
  const headerIsStale =
    incomingStrictlyNewer && !incomingStrictlyOlder
      ? false
      : incomingStrictlyOlder
        ? true
        : opts.isMutation
          ? false
          : Boolean(opts.headerSupersededByOrder)

  if (headerIsStale) {
    const preserveClosed = incoming.status === 'closed' && prev.status !== 'closed'
    return {
      merged: {
        ...prev,
        receiptEffectiveAt,
        ...(preserveClosed
          ? {
              status: incoming.status,
              closedAt: incoming.closedAt,
            }
          : {}),
        messages: mergedMessages,
      },
      authoritativeHeader: false,
    }
  }

  const keepPrevClosed = prev.status === 'closed' && incoming.status !== 'closed'
  return {
    merged: {
      ...incoming,
      receiptEffectiveAt,
      ...(keepPrevClosed
        ? {
            status: prev.status,
            closedAt: prev.closedAt,
          }
        : {}),
      messages: mergedMessages,
    },
    authoritativeHeader: !opts.headerSupersededByOrder,
  }
}

/**
 * Dual-channel customer service workbench (order after-sales + pre-sales)
 * shared by the shop owner and its staff. Staff keep a normal user account;
 * everything here is scoped by the server to the one shop this account belongs to.
 */
export default function MerchantSupportPage() {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const showToast = useAppStore((s) => s.showToast)
  const user = useAuthStore((s) => s.user)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const [selfState, setSelfState] = useState<{ sessionKey: string | null; self: MerchantMemberSelf } | null>(null)
  const [fatalState, setFatalState] = useState<{ sessionKey: string | null; message: string; retryable: boolean } | null>(null)
  const [unreadState, setUnreadState] = useState<{ sessionKey: string | null; merchantId: number; data: MerchantUnreadSummary } | null>(null)
  const [csSummaryState, setCsSummaryState] = useState<{ sessionKey: string | null; merchantId: number; data: MerchantStaffCsSummary } | null>(null)

  const self = selfState && selfState.sessionKey === currentSessionKey ? selfState.self : null
  const fatal = fatalState && fatalState.sessionKey === currentSessionKey ? fatalState : null
  const unread =
    unreadState && self && unreadState.sessionKey === currentSessionKey && unreadState.merchantId === self.merchantId
      ? unreadState.data
      : null
  const csSummary =
    csSummaryState && self && csSummaryState.sessionKey === currentSessionKey && csSummaryState.merchantId === self.merchantId
      ? csSummaryState.data
      : null

  const initialChannel: WorkbenchChannel =
    params.get('channel') === 'pre_sales' || params.has('preSales') ? 'pre_sales' : 'after_sales'
  const [channel, setChannelState] = useState<WorkbenchChannel>(initialChannel)

  // After-sales list state
  const [view, setView] = useState<MemberView>('active')
  const [page, setPage] = useState(1)
  const [dataState, setDataState] = useState<{
    sessionKey: string | null
    merchantId: number
    view: MemberView
    page: number
    data: Page<MemberTicketSummary>
  } | null>(null)
  const [errorState, setErrorState] = useState<{
    sessionKey: string | null
    merchantId: number
    view: MemberView
    page: number
    message: string
  } | null>(null)

  // Pre-sales list state
  const [preSalesView, setPreSalesView] = useState<MerchantPreSalesView>('active')
  const [preSalesPage, setPreSalesPage] = useState(1)
  const [preSalesDataState, setPreSalesDataState] = useState<{
    sessionKey: string | null
    merchantId: number
    view: MerchantPreSalesView
    page: number
    data: Page<PreSalesMerchantListItem>
  } | null>(null)
  const [preSalesErrorState, setPreSalesErrorState] = useState<{
    sessionKey: string | null
    merchantId: number
    view: MerchantPreSalesView
    page: number
    message: string
  } | null>(null)

  const [staffOpen, setStaffOpen] = useState(false)
  const [leaveOpen, setLeaveOpen] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [staleSheetGuard, setStaleSheetGuard] = useState<{
    merchantId: number
    ticketNo: string | null
    preSalesNo: string | null
  } | null>(null)
  const openNo = params.get('ticket')
  const openPreSalesNo = params.get('preSales')
  const openNoRef = useRef<string | null>(openNo)
  openNoRef.current = openNo
  const openPreSalesNoRef = useRef<string | null>(openPreSalesNo)
  openPreSalesNoRef.current = openPreSalesNo

  const effectiveOpenNo =
    staleSheetGuard && self && staleSheetGuard.merchantId === self.merchantId && staleSheetGuard.ticketNo === openNo
      ? null
      : openNo
  const effectiveOpenPreSalesNo =
    staleSheetGuard && self && staleSheetGuard.merchantId === self.merchantId && staleSheetGuard.preSalesNo === openPreSalesNo
      ? null
      : openPreSalesNo

  useEffect(() => {
    if (staleSheetGuard && openNo === null && openPreSalesNo === null) {
      setStaleSheetGuard(null)
    }
  }, [staleSheetGuard, openNo, openPreSalesNo])

  const accessGenRef = useRef(0)
  const selfRequestRef = useRef(0)
  const listRequestRef = useRef(0)
  const listFilterGenRef = useRef(0)
  const foregroundListRequestRef = useRef(0)
  const committedListSeqRef = useRef(0)
  const activeListRequestsRef = useRef<Set<number>>(new Set())
  const dataHasSharedReadonlyRef = useRef(false)
  const activeFilterRef = useRef({ view, page })
  activeFilterRef.current = { view, page }

  const preSalesReqRef = useRef(0)
  const preSalesFilterGenRef = useRef(0)
  const preSalesForegroundReqRef = useRef(0)
  const preSalesCommittedSeqRef = useRef(0)
  const activePreSalesRequestsRef = useRef<Set<number>>(new Set())
  const preSalesHasSharedReadonlyRef = useRef(false)
  const activePreSalesFilterRef = useRef({ view: preSalesView, page: preSalesPage })
  activePreSalesFilterRef.current = { view: preSalesView, page: preSalesPage }

  const channelRef = useRef<WorkbenchChannel>(channel)
  channelRef.current = channel
  const strictPolicyConfirmGenRef = useRef(0)
  const [strictPolicyConfirmGen, setStrictPolicyConfirmGen] = useState(0)
  const selfRef = useRef<MerchantMemberSelf | null>(self)
  selfRef.current = self
  const prevSessionKeyRef = useRef<string | null>(currentSessionKey)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      accessGenRef.current += 1
      selfRequestRef.current += 1
      listFilterGenRef.current += 1
      listRequestRef.current += 1
      preSalesFilterGenRef.current += 1
      preSalesReqRef.current += 1
    }
  }, [])

  // Render-time filter/page/session/merchant gate (`P0-01`): switching accounts, shops, or tabs
  // immediately hides prior rows, errors, unread badges, and service summaries.
  const data =
    dataState && self && dataState.sessionKey === currentSessionKey && dataState.merchantId === self.merchantId && dataState.view === view && dataState.page === page
      ? dataState.data
      : null
  const error =
    errorState && self && errorState.sessionKey === currentSessionKey && errorState.merchantId === self.merchantId && errorState.view === view && errorState.page === page
      ? errorState.message
      : null
  const preSalesData =
    preSalesDataState && self && preSalesDataState.sessionKey === currentSessionKey && preSalesDataState.merchantId === self.merchantId && preSalesDataState.view === preSalesView && preSalesDataState.page === preSalesPage
      ? preSalesDataState.data
      : null
  const preSalesError =
    preSalesErrorState && self && preSalesErrorState.sessionKey === currentSessionKey && preSalesErrorState.merchantId === self.merchantId && preSalesErrorState.view === preSalesView && preSalesErrorState.page === preSalesPage
      ? preSalesErrorState.message
      : null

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

  const setOpenPreSalesNo = useCallback((conversationNo: string | null) => {
    setParams((prev) => {
      if (!conversationNo && !prev.has('preSales')) return prev
      if (conversationNo && prev.get('preSales') === conversationNo) return prev
      const next = new URLSearchParams(prev)
      if (conversationNo) {
        next.set('preSales', conversationNo)
        next.set('channel', 'pre_sales')
      } else {
        next.delete('preSales')
      }
      return next
    }, { replace: true })
  }, [setParams])
  const setOpenPreSalesNoRef = useRef(setOpenPreSalesNo)
  setOpenPreSalesNoRef.current = setOpenPreSalesNo

  // Atomic single-transaction query-param clear so clearing both `ticket` and `preSales`
  // during shop switch or revocation never lets a second setParams call restore the first param.
  const clearOpenSheets = useCallback(() => {
    setParams((prev) => {
      if (!prev.has('ticket') && !prev.has('preSales')) return prev
      const next = new URLSearchParams(prev)
      next.delete('ticket')
      next.delete('preSales')
      return next
    }, { replace: true })
  }, [setParams])
  const clearOpenSheetsRef = useRef(clearOpenSheets)
  clearOpenSheetsRef.current = clearOpenSheets

  const selectChannel = useCallback((nextChannel: WorkbenchChannel) => {
    setChannelState(nextChannel)
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      if (nextChannel === 'pre_sales') next.set('channel', 'pre_sales')
      else next.delete('channel')
      return next
    }, { replace: true })
  }, [setParams])

  // E5 / P1-R2-01: immediately clear all cached list/detail/member data on 403/404 revocation
  // and bump ALL generation counters so no stale in-flight response can repopulate the revoked view.
  const evictRevokedView = useCallback((message: string) => {
    const activeSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    accessGenRef.current += 1
    selfRequestRef.current += 1
    listFilterGenRef.current += 1
    listRequestRef.current += 1
    foregroundListRequestRef.current += 1
    committedListSeqRef.current = 0
    activeListRequestsRef.current.clear()
    dataHasSharedReadonlyRef.current = false
    preSalesFilterGenRef.current += 1
    preSalesReqRef.current += 1
    preSalesForegroundReqRef.current += 1
    preSalesCommittedSeqRef.current = 0
    activePreSalesRequestsRef.current.clear()
    preSalesHasSharedReadonlyRef.current = false
    selfRef.current = null
    setSelfState(null)
    setUnreadState(null)
    setCsSummaryState(null)
    setDataState(null)
    setErrorState(null)
    setPreSalesDataState(null)
    setPreSalesErrorState(null)
    setStaffOpen(false)
    setLeaveOpen(false)
    clearOpenSheetsRef.current()
    setFatalState({ sessionKey: activeSessionKey, message, retryable: false })
  }, [])

  const loadAuxSummaries = useCallback(() => {
    const reqMerchantId = selfRef.current?.merchantId ?? null
    if (reqMerchantId === null) return
    const reqAccessGen = accessGenRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const stillValid = () =>
      mountedRef.current
      && accessGenRef.current === reqAccessGen
      && selfRef.current?.merchantId === reqMerchantId
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey

    if (typeof getMerchantUnreadSummary === 'function') {
      void getMerchantUnreadSummary()
        .then((next) => {
          if (stillValid()) setUnreadState({ sessionKey: reqSessionKey, merchantId: reqMerchantId, data: next })
        })
        .catch(() => undefined)
    }
    if (typeof getMerchantCsSummary === 'function') {
      void getMerchantCsSummary()
        .then((next) => {
          if (stillValid()) setCsSummaryState({ sessionKey: reqSessionKey, merchantId: reqMerchantId, data: next })
        })
        .catch(() => undefined)
    }
  }, [])

  const loadSelf = useCallback(async (opts?: { background?: boolean }) => {
    const reqId = ++selfRequestRef.current
    const reqAccessGen = accessGenRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const background = opts?.background === true
    if (!background) setFatalState((prev) => (prev?.sessionKey === reqSessionKey ? null : prev))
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
      const prevSelf = selfRef.current
      const prevMerchantId = prevSelf?.merchantId ?? null
      const merchantChanged = prevMerchantId !== null && prevMerchantId !== next.merchantId
      const tenureChanged = prevSelf !== null && (prevSelf.dutyTenureKey ?? null) !== (next.dutyTenureKey ?? null)
      const sharedReadRevoked =
        prevSelf !== null
        && prevSelf.memberRole !== 'owner'
        && prevSelf.sharedReadEnabled === true
        && next.sharedReadEnabled === false
      const strictPolicyConfirmed =
        prevSelf !== null
        && next.memberRole !== 'owner'
        && next.sharedReadEnabled === false
      let purgedStaleSharedAfterList = false
      let purgedStaleSharedPreList = false
      if (merchantChanged || tenureChanged || sharedReadRevoked) {
        // P0-01: shop switch, same-shop re-hire (tenure change), or owner disabling shared-read MUST
        // synchronously invalidate all prior list/sheet generations and clear cached lists/unread/summaries
        // so revoked bystander data never remains visible if a background refresh fails or arrives late.
        accessGenRef.current += 1
        listFilterGenRef.current += 1
        listRequestRef.current += 1
        foregroundListRequestRef.current += 1
        committedListSeqRef.current = 0
        activeListRequestsRef.current.clear()
        dataHasSharedReadonlyRef.current = false
        preSalesFilterGenRef.current += 1
        preSalesReqRef.current += 1
        preSalesForegroundReqRef.current += 1
        preSalesCommittedSeqRef.current = 0
        activePreSalesRequestsRef.current.clear()
        preSalesHasSharedReadonlyRef.current = false
        setUnreadState(null)
        setDataState(null)
        setErrorState(null)
        setPreSalesDataState(null)
        setPreSalesErrorState(null)
        if (merchantChanged || tenureChanged) {
          setCsSummaryState(null)
          setStaffOpen(false)
          setLeaveOpen(false)
          if (openNoRef.current || openPreSalesNoRef.current) {
            setStaleSheetGuard({
              merchantId: next.merchantId,
              ticketNo: openNoRef.current,
              preSalesNo: openPreSalesNoRef.current,
            })
          }
          clearOpenSheetsRef.current()
        }
      } else if (strictPolicyConfirmed) {
        // Even if prior `/self` was already stale `sharedReadEnabled=false` when a bystander sheet/list
        // loaded under a briefly enabled shared-read window, a fresh strict `/self` confirmation MUST
        // purge any cached `shared_readonly` list/sheet state immediately without disturbing normal strict views.
        if (dataHasSharedReadonlyRef.current) {
          purgedStaleSharedAfterList = true
          committedListSeqRef.current = 0
          dataHasSharedReadonlyRef.current = false
          setDataState(null)
          setErrorState(null)
        } else {
          setDataState((prev) => (
            prev?.data.items.some((item) => item.viewerAccess?.mode === 'shared_readonly') ? null : prev
          ))
        }
        if (preSalesHasSharedReadonlyRef.current) {
          purgedStaleSharedPreList = true
          preSalesCommittedSeqRef.current = 0
          preSalesHasSharedReadonlyRef.current = false
          setPreSalesDataState(null)
          setPreSalesErrorState(null)
        } else {
          setPreSalesDataState((prev) => (
            prev?.data.items.some((item) => item.viewerAccess?.mode === 'shared_readonly') ? null : prev
          ))
        }
      }
      if (strictPolicyConfirmed) {
        strictPolicyConfirmGenRef.current += 1
        setStrictPolicyConfirmGen(strictPolicyConfirmGenRef.current)
      }
      selfRef.current = next
      if (purgedStaleSharedAfterList && channelRef.current === 'after_sales' && activeListRequestsRef.current.size === 0) {
        void loadRef.current({ background: false })
      }
      if (purgedStaleSharedPreList && channelRef.current === 'pre_sales' && activePreSalesRequestsRef.current.size === 0) {
        void loadPreSalesRef.current({ background: false })
      }
      setSelfState((prev) => (
        prev
        && prev.sessionKey === reqSessionKey
        && prev.self.merchantId === next.merchantId
        && prev.self.merchantName === next.merchantName
        && prev.self.memberRole === next.memberRole
        && prev.self.canWrite === next.canWrite
        && prev.self.canManageTeamPolicy === next.canManageTeamPolicy
        && prev.self.sharedReadEnabled === next.sharedReadEnabled
        && prev.self.dutyStatus === next.dutyStatus
        && prev.self.dutyStatusVersion === next.dutyStatusVersion
        && prev.self.dutyTenureKey === next.dutyTenureKey
        && prev.self.dutyStatusUpdatedAt === next.dutyStatusUpdatedAt
          ? prev
          : { sessionKey: reqSessionKey, self: next }
      ))
      setFatalState(null)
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
        setFatalState({
          sessionKey: reqSessionKey,
          message: getApiErrorMessage(err, '无法进入店铺工作台'),
          retryable: true,
        })
      }
    }
  }, [evictRevokedView])

  useEffect(() => {
    // P0-15: synchronously invalidate all prior account/shop state when switching accounts on /merchant-support.
    const sessionChanged = prevSessionKeyRef.current !== currentSessionKey
    prevSessionKeyRef.current = currentSessionKey
    accessGenRef.current += 1
    selfRequestRef.current += 1
    listFilterGenRef.current += 1
    listRequestRef.current += 1
    foregroundListRequestRef.current += 1
    committedListSeqRef.current = 0
    activeListRequestsRef.current.clear()
    dataHasSharedReadonlyRef.current = false
    preSalesFilterGenRef.current += 1
    preSalesReqRef.current += 1
    preSalesForegroundReqRef.current += 1
    preSalesCommittedSeqRef.current = 0
    activePreSalesRequestsRef.current.clear()
    preSalesHasSharedReadonlyRef.current = false
    selfRef.current = null
    setSelfState(null)
    setFatalState(null)
    setUnreadState(null)
    setCsSummaryState(null)
    setDataState(null)
    setErrorState(null)
    setPreSalesDataState(null)
    setPreSalesErrorState(null)
    setStaffOpen(false)
    setLeaveOpen(false)
    if (sessionChanged) {
      clearOpenSheetsRef.current()
    }
    void loadSelf()
    return () => {
      accessGenRef.current += 1
      selfRequestRef.current += 1
    }
  }, [loadSelf, currentSessionKey])

  const load = useCallback(async (opts?: { background?: boolean }) => {
    const reqMerchantId = selfRef.current?.merchantId ?? null
    if (reqMerchantId === null) return
    const reqId = ++listRequestRef.current
    const reqFilterGen = listFilterGenRef.current
    const reqAccessGen = accessGenRef.current
    const reqStrictConfirmGen = strictPolicyConfirmGenRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const background = opts?.background === true
    activeListRequestsRef.current.add(reqId)
    if (!background) foregroundListRequestRef.current = reqId
    const reqView = view
    const reqPage = page
    if (!background) {
      setErrorState((prev) => (prev?.merchantId === reqMerchantId && prev.view === reqView && prev.page === reqPage ? null : prev))
    }
    try {
      const next = await listMemberTickets({ view: reqView, page: reqPage, pageSize: PAGE_SIZE })
      activeListRequestsRef.current.delete(reqId)
      if (
        !mountedRef.current
        || accessGenRef.current !== reqAccessGen
        || selfRef.current?.merchantId !== reqMerchantId
        || listFilterGenRef.current !== reqFilterGen
        || activeFilterRef.current.view !== reqView
        || activeFilterRef.current.page !== reqPage
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
        || reqId <= committedListSeqRef.current
      ) {
        return
      }
      // R4-P0: reject any in-flight `shared_readonly` list response started before a newer `/self` strict confirmation.
      if (
        selfRef.current
        && selfRef.current.memberRole !== 'owner'
        && !selfRef.current.sharedReadEnabled
        && reqStrictConfirmGen !== strictPolicyConfirmGenRef.current
        && next.items.some((item) => item.viewerAccess?.mode === 'shared_readonly')
      ) {
        if (reqId === listRequestRef.current || (committedListSeqRef.current === 0 && activeListRequestsRef.current.size === 0)) {
          void loadRef.current({ background: committedListSeqRef.current > 0 })
        }
        return
      }
      committedListSeqRef.current = reqId
      dataHasSharedReadonlyRef.current = next.items.some((item) => item.viewerAccess?.mode === 'shared_readonly')
      setDataState({ sessionKey: reqSessionKey, merchantId: reqMerchantId, view: reqView, page: reqPage, data: next })
      setErrorState(null)
    } catch (err) {
      activeListRequestsRef.current.delete(reqId)
      if (
        !mountedRef.current
        || accessGenRef.current !== reqAccessGen
        || selfRef.current?.merchantId !== reqMerchantId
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
      const noOtherInFlightWithoutSnapshot =
        committedListSeqRef.current === 0 && activeListRequestsRef.current.size === 0
      if (
        committedListSeqRef.current > 0
        || (!noOtherInFlightWithoutSnapshot && (background || reqId !== foregroundListRequestRef.current))
      ) {
        return
      }
      setErrorState({ sessionKey: reqSessionKey, merchantId: reqMerchantId, view: reqView, page: reqPage, message: getApiErrorMessage(err, '会话加载失败') })
    }
  }, [view, page, evictRevokedView])

  const loadPreSales = useCallback(async (opts?: { background?: boolean }) => {
    const reqMerchantId = selfRef.current?.merchantId ?? null
    if (reqMerchantId === null) return
    const reqId = ++preSalesReqRef.current
    const reqFilterGen = preSalesFilterGenRef.current
    const reqAccessGen = accessGenRef.current
    const reqStrictConfirmGen = strictPolicyConfirmGenRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const background = opts?.background === true
    activePreSalesRequestsRef.current.add(reqId)
    if (!background) preSalesForegroundReqRef.current = reqId
    const reqView = preSalesView
    const reqPage = preSalesPage
    if (!background) {
      setPreSalesErrorState((prev) => (prev?.merchantId === reqMerchantId && prev.view === reqView && prev.page === reqPage ? null : prev))
    }
    try {
      const next = await listMerchantPreSales({ view: reqView, page: reqPage, pageSize: PAGE_SIZE })
      activePreSalesRequestsRef.current.delete(reqId)
      if (
        !mountedRef.current
        || accessGenRef.current !== reqAccessGen
        || selfRef.current?.merchantId !== reqMerchantId
        || preSalesFilterGenRef.current !== reqFilterGen
        || activePreSalesFilterRef.current.view !== reqView
        || activePreSalesFilterRef.current.page !== reqPage
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
        || reqId <= preSalesCommittedSeqRef.current
      ) {
        return
      }
      // R4-P0: reject any in-flight `shared_readonly` pre-sales list response started before a newer `/self` strict confirmation.
      if (
        selfRef.current
        && selfRef.current.memberRole !== 'owner'
        && !selfRef.current.sharedReadEnabled
        && reqStrictConfirmGen !== strictPolicyConfirmGenRef.current
        && next.items.some((item) => item.viewerAccess?.mode === 'shared_readonly')
      ) {
        if (reqId === preSalesReqRef.current || (preSalesCommittedSeqRef.current === 0 && activePreSalesRequestsRef.current.size === 0)) {
          void loadPreSalesRef.current({ background: preSalesCommittedSeqRef.current > 0 })
        }
        return
      }
      preSalesCommittedSeqRef.current = reqId
      preSalesHasSharedReadonlyRef.current = next.items.some((item) => item.viewerAccess?.mode === 'shared_readonly')
      setPreSalesDataState({ sessionKey: reqSessionKey, merchantId: reqMerchantId, view: reqView, page: reqPage, data: next })
      setPreSalesErrorState(null)
    } catch (err) {
      activePreSalesRequestsRef.current.delete(reqId)
      if (
        !mountedRef.current
        || accessGenRef.current !== reqAccessGen
        || selfRef.current?.merchantId !== reqMerchantId
        || preSalesFilterGenRef.current !== reqFilterGen
        || activePreSalesFilterRef.current.view !== reqView
        || activePreSalesFilterRef.current.page !== reqPage
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
        || reqId <= preSalesCommittedSeqRef.current
      ) {
        return
      }
      const status = (err as { response?: { status?: number } })?.response?.status
      const code = getApiErrorCode(err)
      if (status === 403 || status === 404 || code === 'FORBIDDEN') {
        if (reqId !== preSalesReqRef.current) return
        evictRevokedView(getApiErrorMessage(err, '无法进入店铺工作台'))
        return
      }
      const noOtherInFlightWithoutSnapshot =
        preSalesCommittedSeqRef.current === 0 && activePreSalesRequestsRef.current.size === 0
      if (
        preSalesCommittedSeqRef.current > 0
        || (!noOtherInFlightWithoutSnapshot && (background || reqId !== preSalesForegroundReqRef.current))
      ) {
        return
      }
      setPreSalesErrorState({ sessionKey: reqSessionKey, merchantId: reqMerchantId, view: reqView, page: reqPage, message: getApiErrorMessage(err, '售前咨询加载失败') })
    }
  }, [preSalesView, preSalesPage, evictRevokedView])

  const loadRef = useRef(load)
  loadRef.current = load
  const loadPreSalesRef = useRef(loadPreSales)
  loadPreSalesRef.current = loadPreSales

  const refreshCurrentList = useCallback(() => {
    loadAuxSummaries()
    if (channelRef.current === 'pre_sales') {
      void loadPreSalesRef.current({ background: true })
    } else {
      void loadRef.current({ background: true })
    }
  }, [loadAuxSummaries])

  // E1 / E5: cs.sync(merchant) proactively re-authenticates membership and refreshes active views.
  const handleMerchantSync = useCallback(() => {
    void loadSelf({ background: true })
    if (selfRef.current) {
      loadAuxSummaries()
      if (channelRef.current === 'pre_sales') {
        void loadPreSalesRef.current({ background: true })
      } else {
        void loadRef.current({ background: true })
      }
    }
  }, [loadSelf, loadAuxSummaries])
  useNotificationInvalidation('cs.merchant', handleMerchantSync)
  useNotificationInvalidation('all.visible', handleMerchantSync)
  useCsDegradedPolling({
    enabled: Boolean(self) && !fatal,
    onPoll: handleMerchantSync,
  })
  const {
    shopPresence,
    rateLimited: presenceRateLimited,
    networkError: presenceNetworkError,
    triggerHeartbeat: triggerPresenceHeartbeat,
  } = useMerchantCsPresence({
    self,
    enabled: Boolean(self) && !fatal,
    onAccessDenied: evictRevokedView,
    onTenureConflict: () => {
      void loadSelf({ background: true })
    },
  })

  useEffect(() => {
    if (!self) return
    loadAuxSummaries()
  }, [self, loadAuxSummaries])

  useEffect(() => {
    if (!self || channel !== 'after_sales') return
    const activeListRequests = activeListRequestsRef.current
    listFilterGenRef.current += 1
    committedListSeqRef.current = 0
    activeListRequests.clear()
    dataHasSharedReadonlyRef.current = false
    void load()
    return () => {
      listFilterGenRef.current += 1
      listRequestRef.current += 1
      foregroundListRequestRef.current += 1
      activeListRequests.clear()
    }
  }, [self, channel, load])

  useEffect(() => {
    if (!self || channel !== 'pre_sales') return
    const activePreSalesRequests = activePreSalesRequestsRef.current
    preSalesFilterGenRef.current += 1
    preSalesCommittedSeqRef.current = 0
    activePreSalesRequests.clear()
    preSalesHasSharedReadonlyRef.current = false
    void loadPreSales()
    return () => {
      preSalesFilterGenRef.current += 1
      preSalesReqRef.current += 1
      preSalesForegroundReqRef.current += 1
      activePreSalesRequests.clear()
    }
  }, [self, channel, loadPreSales])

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

  const canOpenTeamSettings = self.memberRole === 'owner' && (self.canManageTeamPolicy ?? self.canWrite)
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1
  const preSalesPages = preSalesData ? Math.max(1, Math.ceil(preSalesData.total / preSalesData.pageSize)) : 1

  return wrapContent(
    <div
      className={showMerchantShell ? 'fade-in flex flex-col gap-4' : 'fade-in max-w-5xl mx-auto flex flex-col gap-4'}
      data-testid="merchant-support-page"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-heading text-xl font-bold text-[var(--color-text)] flex items-center gap-2">
          <Headset className="w-5 h-5 text-[var(--color-primary)]" aria-hidden="true" />客服工作台 · {self.merchantName}
        </h1>
        <div className="flex flex-wrap gap-2">
          {self.memberRole === 'owner' && (
            <Link
              to="/merchant/customer-service"
              className="btn-secondary btn-sm inline-flex items-center gap-1"
              data-testid="merchant-support-cs-console-link"
            >
              <Sparkles className="w-4 h-4" aria-hidden="true" />付费客服设置
            </Link>
          )}
          {canOpenTeamSettings && (
            <button type="button" className="btn-secondary btn-sm inline-flex items-center gap-1" onClick={() => setStaffOpen(true)} data-testid="merchant-support-staff">
              <Users className="w-4 h-4" aria-hidden="true" />客服管理
            </button>
          )}
          {self.memberRole === 'staff' && (
            <button type="button" className="btn-secondary btn-sm" onClick={() => setLeaveOpen(true)}>退出店铺</button>
          )}
          <button
            type="button"
            className="btn-secondary btn-sm inline-flex items-center gap-1"
            onClick={() => {
              void loadSelf({ background: true })
              loadAuxSummaries()
              triggerPresenceHeartbeat()
              if (channel === 'pre_sales') void loadPreSales()
              else void load()
            }}
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />刷新
          </button>
        </div>
      </div>

      {!self.canWrite && (
        <p className="rounded-xl bg-[var(--color-warning-bg)] px-3 py-2 text-sm text-[var(--color-warning-text)]">
          店铺当前状态只允许查看会话。
        </p>
      )}

      <MerchantCsDutyBar
        self={self}
        onDutyUpdated={() => {
          void loadSelf({ background: true })
          refreshCurrentList()
        }}
        onAccessDenied={evictRevokedView}
      />

      <MerchantCsTeamPresenceStrip
        shopPresence={shopPresence}
        rateLimited={presenceRateLimited}
        networkError={presenceNetworkError}
      />

      {csSummary && (
        <div
          className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-2.5 text-xs flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[var(--color-text-muted)]"
          data-testid="merchant-cs-status-strip"
        >
          <span className="inline-flex items-center gap-1 font-semibold text-[var(--color-text)]">
            <Bot className="w-3.5 h-3.5 text-[var(--color-primary)]" aria-hidden="true" />
            客服服务状态：
            {csSummary.servicePeriod.logicalStatus === 'active'
              ? `生效中（剩余 ${csSummary.servicePeriod.remainingReplies} 次 AI 回复）`
              : csSummary.servicePeriod.logicalStatus === 'grace'
                ? '收尾期（已有会话可继续）'
                : '未开通付费服务'}
          </span>
          <span>
            知识库：{csSummary.publishedKnowledge ? `v${csSummary.publishedKnowledge.versionNo}（${csSummary.publishedKnowledge.faqCount} 条 FAQ）` : '未发布'}
          </span>
          <span>
            AI：{csSummary.switches.aiPaused ? '已暂停' : `${csSummary.switches.preSalesAiEnabled ? '售前开' : '售前关'} / ${csSummary.switches.afterSalesAiEnabled ? '售后开' : '售后关'}`}
          </span>
          {csSummary.publishedKnowledge?.serviceHoursText && (
            <span>服务时间：{csSummary.publishedKnowledge.serviceHoursText}</span>
          )}
        </div>
      )}

      {/* Channel Switcher: Order After-Sales vs Pre-Sales */}
      <div className="flex flex-wrap gap-2 border-b border-[var(--color-border)] pb-3" role="tablist" aria-label="接待频道">
        <button
          type="button"
          role="tab"
          aria-selected={channel === 'after_sales'}
          className={channel === 'after_sales' ? 'btn-primary btn-sm inline-flex items-center gap-1.5' : 'btn-secondary btn-sm inline-flex items-center gap-1.5'}
          onClick={() => selectChannel('after_sales')}
          data-testid="merchant-channel-after-sales"
        >
          <Headset className="w-4 h-4" aria-hidden="true" />
          订单售后
          {unread && unread.afterSalesUnread > 0 && (
            <span className="rounded-full bg-[var(--color-danger)] px-1.5 py-0.5 text-[10px] font-bold text-white leading-none">
              {unread.afterSalesUnread > 99 ? '99+' : unread.afterSalesUnread}
            </span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={channel === 'pre_sales'}
          className={channel === 'pre_sales' ? 'btn-primary btn-sm inline-flex items-center gap-1.5' : 'btn-secondary btn-sm inline-flex items-center gap-1.5'}
          onClick={() => selectChannel('pre_sales')}
          data-testid="merchant-channel-pre-sales"
        >
          <MessageCircle className="w-4 h-4" aria-hidden="true" />
          售前咨询
          {unread && unread.preSalesUnread > 0 && (
            <span className="rounded-full bg-[var(--color-danger)] px-1.5 py-0.5 text-[10px] font-bold text-white leading-none">
              {unread.preSalesUnread > 99 ? '99+' : unread.preSalesUnread}
            </span>
          )}
        </button>
      </div>

      {channel === 'after_sales' ? (
        <>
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
                      <span className="font-semibold text-[var(--color-text)] truncate inline-flex items-center gap-2 min-w-0">
                        <span className="truncate">{t.order?.productNameSnapshot ?? t.subject}</span>
                        {(t.unreadCount ?? 0) > 0 && (
                          <span className="shrink-0 rounded-full bg-[var(--color-danger)] px-1.5 py-0.5 text-[10px] font-bold text-white leading-none">
                            {t.unreadCount}
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 inline-flex items-center gap-1.5">
                        {t.receptionStatus && (
                          <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${RECEPTION_STATUS_TONE[t.receptionStatus]}`}>
                            {RECEPTION_STATUS_LABELS[t.receptionStatus]}
                          </span>
                        )}
                        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_TONE[t.status]}`}>
                          {MEMBER_STATUS[t.status]}
                        </span>
                      </span>
                    </span>
                    <span className="text-xs text-[var(--color-text-muted)] flex flex-wrap gap-x-3">
                      <span>{categoryLabel(t.category)}</span>
                      <span>{t.order?.orderNo ?? t.ticketNo}</span>
                      <span>{t.buyer.nickname ?? t.buyer.email}</span>
                      <span>处理人 {t.assignee?.nickname ?? '未分派'}</span>
                      {t.claimedBy && <span>接待中 {t.claimedBy.nickname ?? `#${t.claimedBy.id}`}</span>}
                      {t.viewerAccess?.mode === 'claimable' && <span className="text-[var(--color-primary)] font-medium">认领后可看全文</span>}
                      {t.viewerAccess?.mode === 'shared_readonly' && <span className="text-[var(--color-text-muted)]">旁观只读</span>}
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
        </>
      ) : (
        <>
          <div className="flex flex-wrap gap-2" role="tablist" aria-label="售前咨询筛选">
            {PRE_SALES_VIEWS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={preSalesView === key}
                className={preSalesView === key ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}
                onClick={() => { setPreSalesView(key); setPreSalesPage(1) }}
              >
                {label}
              </button>
            ))}
          </div>

          {preSalesError ? (
            <ErrorState title="售前咨询加载失败" description={preSalesError} onRetry={() => void loadPreSales()} />
          ) : !preSalesData ? (
            <TableSkeleton />
          ) : preSalesData.items.length === 0 ? (
            <EmptyState icon={MessageCircle} spotIcon="empty-support" title="没有符合条件的售前咨询" compact />
          ) : (
            <ul className="card divide-y divide-[var(--color-border)] p-0 overflow-hidden">
              {preSalesData.items.map((item) => (
                <li key={item.conversationNo}>
                  <button
                    type="button"
                    className="w-full text-left px-4 py-3 flex flex-col gap-1 hover:bg-[color-mix(in_srgb,var(--color-primary)_5%,transparent)] cursor-pointer"
                    onClick={() => setOpenPreSalesNo(item.conversationNo)}
                    data-testid="merchant-pre-sales-row"
                  >
                    <span className="flex items-center justify-between gap-3">
                      <span className="font-semibold text-[var(--color-text)] truncate inline-flex items-center gap-2 min-w-0">
                        <span className="truncate">{item.sourceProduct?.name ?? '店铺主页通用咨询'}</span>
                        {item.unreadCount > 0 && (
                          <span className="shrink-0 rounded-full bg-[var(--color-danger)] px-1.5 py-0.5 text-[10px] font-bold text-white leading-none">
                            {item.unreadCount}
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 inline-flex items-center gap-1.5">
                        <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${RECEPTION_STATUS_TONE[item.receptionStatus]}`}>
                          {RECEPTION_STATUS_LABELS[item.receptionStatus]}
                        </span>
                        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${PRE_SALES_STATUS_TONE[item.status]}`}>
                          {PRE_SALES_STATUS_LABELS[item.status]}
                        </span>
                      </span>
                    </span>
                    <span className="text-xs text-[var(--color-text-muted)] flex flex-wrap gap-x-3">
                      <span>{item.conversationNo}</span>
                      <span>买家 {item.buyer.nickname ?? item.buyer.email}</span>
                      <span>接待人 {item.claimedBy?.nickname ?? '未认领'}</span>
                      {item.viewerAccess?.mode === 'claimable' && <span className="text-[var(--color-primary)] font-medium">认领后可看全文</span>}
                      {item.viewerAccess?.mode === 'shared_readonly' && <span className="text-[var(--color-text-muted)]">旁观只读</span>}
                      <span>最近活跃 {formatTime(item.lastActivityAt)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {preSalesData && preSalesPages > 1 && (
            <div className="flex justify-center items-center gap-3 text-sm">
              <button type="button" className="btn-secondary btn-sm" disabled={preSalesPage <= 1} onClick={() => setPreSalesPage(preSalesPage - 1)}>上一页</button>
              <span>{preSalesPage} / {preSalesPages}</span>
              <button type="button" className="btn-secondary btn-sm" disabled={preSalesPage >= preSalesPages} onClick={() => setPreSalesPage(preSalesPage + 1)}>下一页</button>
            </div>
          )}
        </>
      )}

      <ConversationSheet
        key={`conv:${currentSessionKey ?? 'guest'}:${self.merchantId}:${self.dutyTenureKey ?? self.memberRole}`}
        self={self}
        shopPresence={shopPresence}
        ticketNo={effectiveOpenNo}
        accessGenRef={accessGenRef}
        strictPolicyConfirmGen={strictPolicyConfirmGen}
        strictPolicyConfirmGenRef={strictPolicyConfirmGenRef}
        occluded={staffOpen || leaveOpen}
        onClose={() => setOpenNo(null)}
        onChanged={refreshCurrentList}
        onDutyChanged={() => void loadSelf({ background: true })}
        onAccessDenied={evictRevokedView}
      />
      <MerchantPreSalesSheet
        key={`presales:${currentSessionKey ?? 'guest'}:${self.merchantId}:${self.dutyTenureKey ?? self.memberRole}`}
        self={self}
        conversationNo={effectiveOpenPreSalesNo}
        accessGenRef={accessGenRef}
        strictPolicyConfirmGen={strictPolicyConfirmGen}
        strictPolicyConfirmGenRef={strictPolicyConfirmGenRef}
        occluded={staffOpen || leaveOpen}
        onClose={() => setOpenPreSalesNo(null)}
        onChanged={refreshCurrentList}
        onDutyChanged={() => void loadSelf({ background: true })}
        onAccessDenied={evictRevokedView}
      />
      {canOpenTeamSettings && (
        <StaffSheet
          key={`staff:${currentSessionKey ?? 'guest'}:${self.merchantId}`}
          open={staffOpen}
          canManageStaff={self.canWrite}
          shopPresence={shopPresence}
          onOpenChange={setStaffOpen}
          onPolicyChanged={() => {
            void loadSelf({ background: true })
            refreshCurrentList()
          }}
        />
      )}
      {leaveDialog}
    </div>,
  )
}

function ConversationSheet({ self, shopPresence = null, ticketNo, accessGenRef, strictPolicyConfirmGen = 0, strictPolicyConfirmGenRef, occluded = false, onClose, onChanged, onDutyChanged, onAccessDenied }: {
  self: MerchantMemberSelf
  shopPresence?: MerchantShopPresenceView | null
  ticketNo: string | null
  accessGenRef: MutableRefObject<number>
  strictPolicyConfirmGen?: number
  strictPolicyConfirmGenRef?: MutableRefObject<number>
  occluded?: boolean
  onClose: () => void
  onChanged: () => void
  onDutyChanged?: () => void
  onAccessDenied: (message: string) => void
}) {
  const showToast = useAppStore((s) => s.showToast)
  const me = useAuthStore((s) => s.user)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const localStrictPolicyConfirmGenRef = useRef(strictPolicyConfirmGen)
  localStrictPolicyConfirmGenRef.current = strictPolicyConfirmGen
  const liveStrictConfirmGenRef = strictPolicyConfirmGenRef ?? localStrictPolicyConfirmGenRef
  const [ticketState, setTicketState] = useState<{
    scope: string
    ticketNo: string
    sessionKey: string | null
    merchantId: number
    strictPolicyConfirmGen: number
    ticket: MemberTicket
  } | null>(null)
  const [errorState, setErrorState] = useState<{
    scope: string
    ticketNo: string
    sessionKey: string | null
    merchantId: number
    message: string
    notFound: boolean
    claimRequired?: boolean
  } | null>(null)
  const [membersState, setMembersState] = useState<{
    sessionKey: string | null
    merchantId: number
    members: AssignableMember[]
  } | null>(null)
  const [internal, setInternal] = useState(false)
  const [busy, setBusy] = useState(false)
  const [closeReason, setCloseReason] = useState('')
  const [accessEpoch, setAccessEpoch] = useState(0)
  const [takeoverPrompt, setTakeoverPrompt] = useState<
    | { mode: 'claim' }
    | { mode: 'reply'; body: string; files: File[] }
    | null
  >(null)
  const replyIntent = useRef(new IntentKey())
  const detailRequestRef = useRef(0)
  const membersRequestRef = useRef(0)
  const membersLoadedScopeRef = useRef<string | null>(null)
  const fetchSeqRef = useRef(0)
  const lastCommittedFetchSeqRef = useRef(0)
  const lastReceiptConfigSeqRef = useRef(0)
  const openGenRef = useRef(0)
  const accessEpochRef = useRef(0)
  const latestTicketSnapshotRef = useRef<{
    scope: string
    ticketNo: string
    sessionKey: string | null
    merchantId: number
    ticket: MemberTicket
  } | null>(null)
  const prevAuthRef = useRef({
    merchantId: self.merchantId,
    dutyTenureKey: self.dutyTenureKey ?? null,
    memberRole: self.memberRole,
    sharedReadEnabled: Boolean(self.sharedReadEnabled),
    strictPolicyConfirmGen,
  })
  const policyRevocationGenRef = useRef(0)
  const prevAuth = prevAuthRef.current
  const cachedIsSharedReadonly =
    ticketState?.ticket.viewerAccess?.mode === 'shared_readonly'
    || latestTicketSnapshotRef.current?.ticket.viewerAccess?.mode === 'shared_readonly'
  const strictPolicyReconfirmedOnBystander =
    self.memberRole !== 'owner'
    && !self.sharedReadEnabled
    && prevAuth.strictPolicyConfirmGen !== strictPolicyConfirmGen
    && cachedIsSharedReadonly
  const authTightened =
    prevAuth.merchantId !== self.merchantId
    || prevAuth.dutyTenureKey !== (self.dutyTenureKey ?? null)
    || prevAuth.memberRole !== self.memberRole
    || (self.memberRole !== 'owner' && prevAuth.sharedReadEnabled && !self.sharedReadEnabled)
    || strictPolicyReconfirmedOnBystander
  if (authTightened) {
    policyRevocationGenRef.current += 1
  }
  prevAuthRef.current = {
    merchantId: self.merchantId,
    dutyTenureKey: self.dutyTenureKey ?? null,
    memberRole: self.memberRole,
    sharedReadEnabled: Boolean(self.sharedReadEnabled),
    strictPolicyConfirmGen,
  }
  const policyRevocationGen = policyRevocationGenRef.current

  const sheetScope = `${currentSessionKey ?? 'guest'}:${self.merchantId}:${policyRevocationGen}:${ticketNo ?? ''}`
  const activeScopeRef = useRef<string | null>(sheetScope)
  const activeTicketNoRef = useRef<string | null>(ticketNo)
  const activeMerchantIdRef = useRef<number>(self.merchantId)
  const ticketRef = useRef<MemberTicket | null>(null)
  const lastReadSentRef = useRef(0)
  const mountedRef = useRef(true)

  if (activeScopeRef.current !== sheetScope || activeTicketNoRef.current !== ticketNo) {
    activeScopeRef.current = sheetScope
    activeTicketNoRef.current = ticketNo
    activeMerchantIdRef.current = self.merchantId
    openGenRef.current += 1
    detailRequestRef.current += 1
    membersRequestRef.current += 1
    accessEpochRef.current += 1
    membersLoadedScopeRef.current = null
    lastCommittedFetchSeqRef.current = 0
    lastReceiptConfigSeqRef.current = 0
    latestTicketSnapshotRef.current = null
    ticketRef.current = null
    lastReadSentRef.current = 0
    replyIntent.current.reset()
  }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      openGenRef.current += 1
      detailRequestRef.current += 1
      membersRequestRef.current += 1
    }
  }, [])

  const ticket =
    ticketNo
    && ticketState?.scope === sheetScope
    && ticketState.ticketNo === ticketNo
    && ticketState.sessionKey === currentSessionKey
    && ticketState.merchantId === self.merchantId
      ? ticketState.ticket
      : null
  const error =
    ticketNo
    && errorState?.scope === sheetScope
    && errorState.ticketNo === ticketNo
    && errorState.sessionKey === currentSessionKey
    && errorState.merchantId === self.merchantId
      ? errorState
      : null
  const members =
    membersState && membersState.sessionKey === currentSessionKey && membersState.merchantId === self.merchantId
      ? membersState.members
      : []
  ticketRef.current =
    ticketNo
    && latestTicketSnapshotRef.current?.scope === sheetScope
    && latestTicketSnapshotRef.current.ticketNo === ticketNo
    && latestTicketSnapshotRef.current.sessionKey === currentSessionKey
    && latestTicketSnapshotRef.current.merchantId === self.merchantId
      ? latestTicketSnapshotRef.current.ticket
      : ticket

  const purgeConversationSheetCache = useCallback(() => {
    openGenRef.current += 1
    detailRequestRef.current += 1
    membersRequestRef.current += 1
    accessEpochRef.current += 1
    membersLoadedScopeRef.current = null
    lastCommittedFetchSeqRef.current = 0
    lastReceiptConfigSeqRef.current = 0
    lastReadSentRef.current = 0
    latestTicketSnapshotRef.current = null
    ticketRef.current = null
    replyIntent.current.reset()
    setAccessEpoch(accessEpochRef.current)
    setTicketState(null)
    setMembersState(null)
    setTakeoverPrompt(null)
    setCloseReason('')
    setInternal(false)
    setBusy(false)
  }, [])

  const handleTerminalAccessError = useCallback((
    err: unknown,
    targetNo: string,
    reqSessionKey: string | null,
    reqMerchantId: number,
  ): boolean => {
    const status = getApiErrorStatus(err)
    if (isClaimRequiredError(err)) {
      purgeConversationSheetCache()
      setErrorState({
        scope: activeScopeRef.current ?? '',
        ticketNo: targetNo,
        sessionKey: reqSessionKey,
        merchantId: reqMerchantId,
        message: getApiErrorMessage(err, '严格模式下请先认领该售后会话后再查看全文'),
        notFound: false,
        claimRequired: true,
      })
      return true
    }
    if (isShopRevocationError(err)) {
      purgeConversationSheetCache()
      onAccessDenied(getApiErrorMessage(err, '无法进入店铺工作台'))
      return true
    }
    if (status === 404) {
      purgeConversationSheetCache()
      setErrorState({
        scope: activeScopeRef.current ?? '',
        ticketNo: targetNo,
        sessionKey: reqSessionKey,
        merchantId: reqMerchantId,
        message: getApiErrorMessage(err, '该会话不存在或无权查看'),
        notFound: true,
        claimRequired: false,
      })
      onChanged()
      return true
    }
    if (status === 401) {
      purgeConversationSheetCache()
      return true
    }
    return false
  }, [onAccessDenied, onChanged, purgeConversationSheetCache])

  const commitTicketSnapshot = useCallback((
    targetNo: string,
    reqSessionKey: string | null,
    reqMerchantId: number,
    incoming: MemberTicket,
    opts: { seq: number; strictPolicyConfirmGen: number; incremental?: boolean; isMutation?: boolean },
  ): MemberTicket => {
    const headerSupersededByOrder = opts.seq < lastCommittedFetchSeqRef.current
    const receiptSupersededByOrder = opts.seq < lastReceiptConfigSeqRef.current
    const reqScope = activeScopeRef.current ?? ''
    const syncBase =
      latestTicketSnapshotRef.current
      && latestTicketSnapshotRef.current.scope === reqScope
      && latestTicketSnapshotRef.current.ticketNo === targetNo
      && latestTicketSnapshotRef.current.sessionKey === reqSessionKey
      && latestTicketSnapshotRef.current.merchantId === reqMerchantId
        ? latestTicketSnapshotRef.current.ticket
        : null
    const syncResult = mergeMemberTicket(syncBase, incoming, {
      incremental: opts.incremental,
      isMutation: opts.isMutation,
      headerSupersededByOrder,
      receiptSupersededByOrder,
    })
    if (syncResult.authoritativeHeader && opts.seq > lastCommittedFetchSeqRef.current) {
      lastCommittedFetchSeqRef.current = opts.seq
    }
    if (
      incoming.receiptEffectiveAt !== undefined
      && !receiptSupersededByOrder
      && opts.seq > lastReceiptConfigSeqRef.current
    ) {
      lastReceiptConfigSeqRef.current = opts.seq
    }
    latestTicketSnapshotRef.current = {
      scope: reqScope,
      ticketNo: targetNo,
      sessionKey: reqSessionKey,
      merchantId: reqMerchantId,
      ticket: syncResult.merged,
    }
    ticketRef.current = syncResult.merged
    setTicketState((prev) => {
      const samePrev =
        prev
        && prev.scope === reqScope
        && prev.ticketNo === targetNo
        && prev.sessionKey === reqSessionKey
        && prev.merchantId === reqMerchantId
          ? prev.ticket
          : null
      const { merged } = mergeMemberTicket(samePrev, incoming, {
        incremental: opts.incremental,
        isMutation: opts.isMutation,
        headerSupersededByOrder,
        receiptSupersededByOrder,
      })
      return {
        scope: reqScope,
        ticketNo: targetNo,
        sessionKey: reqSessionKey,
        merchantId: reqMerchantId,
        strictPolicyConfirmGen: opts.strictPolicyConfirmGen,
        ticket: merged,
      }
    })
    return syncResult.merged
  }, [])

  const {
    scrollRef: threadScrollRef,
    contentRef: threadContentRef,
    onScroll: handleThreadScroll,
    scrollToBottom: scrollThreadToBottom,
  } = useChatBottomAnchor({
    scopeKey: ticket ? `${me?.id ?? 'guest'}:merchant-support:${ticket.ticketNo}` : null,
    itemCount: ticket?.messages.length ?? 0,
    lastItemKey: ticket ? maxMessageIdOf(ticket.messages) : null,
    enabled: Boolean(ticketNo && ticket),
  })

  const reportReadIfVisible = useCallback((
    targetNo: string,
    maxId: number,
    reqSessionKey: string | null = getAuthSessionScopeKey(useAuthStore.getState()),
    reqOpenGen: number = openGenRef.current,
    reqAccessGen: number = accessGenRef.current,
    reqMerchantId: number = activeMerchantIdRef.current,
  ) => {
    if (typeof markMemberTicketRead !== 'function') return
    if (maxId <= 0 || maxId <= lastReadSentRef.current) return
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    if (getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey) return
    if (activeMerchantIdRef.current !== reqMerchantId) return
    lastReadSentRef.current = maxId
    void markMemberTicketRead(targetNo, maxId).catch((err) => {
      if (
        !mountedRef.current
        || accessGenRef.current !== reqAccessGen
        || openGenRef.current !== reqOpenGen
        || activeTicketNoRef.current !== targetNo
        || activeMerchantIdRef.current !== reqMerchantId
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
      ) {
        return
      }
      // P1-02: personal /read 401/403/404 must evict the sheet & stop dwell immediately.
      if (handleTerminalAccessError(err, targetNo, reqSessionKey, reqMerchantId)) return
      if (lastReadSentRef.current === maxId) lastReadSentRef.current = 0
    })
  }, [accessGenRef, handleTerminalAccessError])

  const receiptEffectiveAtMs = useMemo(() => {
    const raw = ticket?.receiptEffectiveAt
    if (!raw) return null
    const ms = Date.parse(raw)
    return Number.isNaN(ms) ? null : ms
  }, [ticket?.receiptEffectiveAt])

  const receiptCandidates = useMemo(
    () =>
      (ticket?.messages ?? []).map((m) => ({
        id: m.id,
        eligible: isEligibleBuyerMessageForMerchantReceipt(m, receiptEffectiveAtMs, true),
      })),
    [ticket?.messages, receiptEffectiveAtMs],
  )

  const allowFreshServerDetail = Boolean(
    ticketState
    && ticketState.scope === sheetScope
    && ticketState.strictPolicyConfirmGen === strictPolicyConfirmGen,
  )
  const viewerAccess = useMemo(
    () => (ticket ? resolveAfterSalesViewerAccess(self, ticket, me?.id ?? null, { allowFreshServerDetail }) : null),
    [allowFreshServerDetail, me?.id, self, ticket],
  )
  const visibleTicket = ticket && viewerAccess?.canReadFullText ? ticket : null
  const selfRef = useRef(self)
  selfRef.current = self
  const meIdRef = useRef<number | null>(me?.id ?? null)
  meIdRef.current = me?.id ?? null
  const refreshDetailRef = useRef<(opts?: { background?: boolean }) => void>(() => {})

  const forceInternalReply = Boolean(viewerAccess && !viewerAccess.canReplyPublic && viewerAccess.canPostInternalNote)
  useEffect(() => {
    if (forceInternalReply) {
      setInternal(true)
    }
  }, [forceInternalReply])

  const commitPublicReceipt = useCallback(async (publicReceiptMessageId: number) => {
    if (typeof markMemberTicketRead !== 'function') return 'ok' as const
    const currentTicket = ticketRef.current
    const targetNo = currentTicket?.ticketNo ?? activeTicketNoRef.current
    if (!targetNo || !currentTicket) return 'ok' as const
    const currentAccess = resolveAfterSalesViewerAccess(selfRef.current, currentTicket, meIdRef.current)
    // P1-02: require an explicit non-empty server `publicReceiptEpoch` before emitting public receipts.
    if (!currentAccess.canEmitPublicReceipt || !currentAccess.publicReceiptEpoch) return 'ignored' as const
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return 'retryable' as const
    const reqOpenGen = openGenRef.current
    const reqAccessGen = accessGenRef.current
    const reqMerchantId = activeMerchantIdRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const readCursorId = Math.max(
      lastReadSentRef.current,
      maxMessageIdOf(currentTicket.messages),
      publicReceiptMessageId,
    )
    if (readCursorId <= 0) return 'ok' as const
    try {
      const res = await markMemberTicketRead(targetNo, readCursorId, {
        publicReceiptMessageId,
        ...(currentAccess.publicReceiptEpoch ? { publicReceiptEpoch: currentAccess.publicReceiptEpoch } : {}),
      })
      if (
        mountedRef.current
        && accessGenRef.current === reqAccessGen
        && openGenRef.current === reqOpenGen
        && activeTicketNoRef.current === targetNo
        && activeMerchantIdRef.current === reqMerchantId
        && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
      ) {
        lastReadSentRef.current = Math.max(lastReadSentRef.current, readCursorId)
      }
      if (
        res
        && (res.publicReceiptMessageId === null
          || (typeof res.publicReceiptMessageId === 'number' && res.publicReceiptMessageId < publicReceiptMessageId))
      ) {
        return 'ignored' as const
      }
      return 'ok' as const
    } catch (err) {
      if (
        !mountedRef.current
        || accessGenRef.current !== reqAccessGen
        || openGenRef.current !== reqOpenGen
        || activeTicketNoRef.current !== targetNo
        || activeMerchantIdRef.current !== reqMerchantId
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
      ) {
        return 'fatal' as const
      }
      if (handleTerminalAccessError(err, targetNo, reqSessionKey, reqMerchantId)) {
        return 'fatal' as const
      }
      return 'retryable' as const
    }
  }, [accessGenRef, handleTerminalAccessError])

  const canRunPublicReceiptDwell = Boolean(
    ticketNo
    && ticket
    && receiptEffectiveAtMs !== null
    && viewerAccess?.canEmitPublicReceipt
    && viewerAccess.publicReceiptEpoch,
  )

  const { registerMessageElement } = useMerchantReadReceiptDwell({
    scopeKey:
      ticket && ticketNo && viewerAccess?.publicReceiptEpoch
        ? `${sheetScope}:support:${accessEpoch}:${viewerAccess.publicReceiptEpoch}`
        : null,
    enabled: canRunPublicReceiptDwell,
    blocked: occluded || takeoverPrompt !== null,
    candidates: receiptCandidates,
    scrollContainerRef: threadScrollRef,
    onCommitReceipt: commitPublicReceipt,
    onReceiptIgnored: () => refreshDetailRef.current(),
  })

  useEffect(() => {
    if (!ticketNo || !ticket || typeof document === 'undefined') return
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return
      const cur = ticketRef.current
      if (cur && cur.ticketNo === activeTicketNoRef.current) {
        reportReadIfVisible(cur.ticketNo, maxMessageIdOf(cur.messages))
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => document.removeEventListener('visibilitychange', onVisibilityChange)
  }, [ticketNo, ticket, reportReadIfVisible])

  const loadDetail = useCallback(async (opts?: { background?: boolean }) => {
    const reqId = ++detailRequestRef.current
    const seq = ++fetchSeqRef.current
    const reqOpenGen = openGenRef.current
    const reqAccessGen = accessGenRef.current
    const reqStrictConfirmGen = liveStrictConfirmGenRef.current
    const reqMerchantId = self.merchantId
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const background = opts?.background === true
    if (!background) {
      setErrorState((prev) => (prev?.ticketNo === ticketNo ? null : prev))
    }
    if (!ticketNo) {
      membersRequestRef.current += 1
      membersLoadedScopeRef.current = null
      latestTicketSnapshotRef.current = null
      ticketRef.current = null
      setTicketState(null)
      setMembersState(null)
      return
    }
    const targetNo = ticketNo
    const stillCurrent = () =>
      mountedRef.current
      && accessGenRef.current === reqAccessGen
      && reqId === detailRequestRef.current
      && openGenRef.current === reqOpenGen
      && activeTicketNoRef.current === targetNo
      && activeMerchantIdRef.current === reqMerchantId
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
    const currentMaxId = background && ticketRef.current?.ticketNo === targetNo
      ? maxMessageIdOf(ticketRef.current.messages)
      : 0
    try {
      const next = currentMaxId > 0
        ? await getMemberTicket(targetNo, { afterMessageId: currentMaxId })
        : await getMemberTicket(targetNo)
      if (!stillCurrent()) return
      // R4-P0: reject any in-flight `shared_readonly` detail response started before a newer `/self` strict confirmation.
      if (
        selfRef.current.memberRole !== 'owner'
        && !selfRef.current.sharedReadEnabled
        && reqStrictConfirmGen !== liveStrictConfirmGenRef.current
        && next.viewerAccess?.mode === 'shared_readonly'
      ) {
        if (reqId === detailRequestRef.current) {
          void refreshDetailRef.current({ background: ticketRef.current !== null })
        }
        return
      }
      const merged = commitTicketSnapshot(targetNo, reqSessionKey, reqMerchantId, next, {
        seq,
        strictPolicyConfirmGen: reqStrictConfirmGen,
        incremental: currentMaxId > 0,
      })
      setErrorState(null)
      reportReadIfVisible(targetNo, maxMessageIdOf(merged.messages), reqSessionKey, reqOpenGen, reqAccessGen, reqMerchantId)
      const membersScopeToken = `${reqSessionKey ?? 'guest'}:${reqMerchantId}:${targetNo}`
      if (!background || membersLoadedScopeRef.current !== membersScopeToken) {
        // Dedicated members request generation (`R4-P2-01` + `R5-P2-01`):
        // - Background incremental detail syncs bump `detailRequestRef` without discarding an in-flight members fetch.
        // - If a background sync resolves BEFORE the initial foreground detail GET (or recovers after 404),
        //   trigger the one-time members load for this active scope without repeating on subsequent syncs.
        membersLoadedScopeRef.current = membersScopeToken
        const membersReqId = ++membersRequestRef.current
        const membersStillCurrent = () =>
          mountedRef.current
          && accessGenRef.current === reqAccessGen
          && openGenRef.current === reqOpenGen
          && membersReqId === membersRequestRef.current
          && activeTicketNoRef.current === targetNo
          && activeMerchantIdRef.current === reqMerchantId
          && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
        listAssignableMembers()
          .then((list) => {
            if (membersStillCurrent()) {
              setMembersState({ sessionKey: reqSessionKey, merchantId: reqMerchantId, members: list })
            }
          })
          .catch(() => {
            if (membersStillCurrent()) {
              if (membersLoadedScopeRef.current === membersScopeToken) {
                membersLoadedScopeRef.current = null
              }
              setMembersState({ sessionKey: reqSessionKey, merchantId: reqMerchantId, members: [] })
            }
          })
      }
    } catch (err) {
      if (!stillCurrent()) return
      if (handleTerminalAccessError(err, targetNo, reqSessionKey, reqMerchantId)) return
      if (!background || ticketRef.current === null) {
        setErrorState({
          scope: activeScopeRef.current ?? '',
          ticketNo: targetNo,
          sessionKey: reqSessionKey,
          merchantId: reqMerchantId,
          message: getApiErrorMessage(err, '会话加载失败'),
          notFound: false,
        })
      }
    }
  }, [ticketNo, accessGenRef, liveStrictConfirmGenRef, commitTicketSnapshot, handleTerminalAccessError, reportReadIfVisible, self.merchantId])

  const handleDetailSync = useCallback((opts?: { background?: boolean }) => {
    if (!activeTicketNoRef.current) return
    void loadDetail({ background: opts?.background ?? true })
  }, [loadDetail])
  refreshDetailRef.current = handleDetailSync
  const handleDetailSyncBg = useCallback(() => handleDetailSync({ background: true }), [handleDetailSync])
  useNotificationInvalidation('cs.merchant', handleDetailSyncBg)
  useNotificationInvalidation('all.visible', handleDetailSyncBg)
  useCsDegradedPolling({
    enabled: Boolean(ticketNo) && Boolean(ticket),
    onPoll: handleDetailSyncBg,
  })

  useEffect(() => {
    openGenRef.current += 1
    membersRequestRef.current += 1
    membersLoadedScopeRef.current = null
    lastCommittedFetchSeqRef.current = 0
    lastReceiptConfigSeqRef.current = 0
    latestTicketSnapshotRef.current = null
    ticketRef.current = null
    setTicketState(null)
    setErrorState(null)
    setMembersState(null)
    setAccessEpoch(accessEpochRef.current)
    replyIntent.current.reset()
    setInternal(false)
    setCloseReason('')
    setBusy(false)
    setTakeoverPrompt(null)
    void loadDetail()
    return () => {
      openGenRef.current += 1
      detailRequestRef.current += 1
      membersRequestRef.current += 1
    }
  }, [loadDetail, currentSessionKey, self.merchantId, policyRevocationGen])

  const loadAttachment = useCallback((id: number) => fetchMemberAttachment(ticketNo ?? '', id), [ticketNo])

  const applyTicketMutationResult = useCallback((
    targetNo: string,
    updated: MerchantTicketActionResponse,
    reqSessionKey: string | null,
    reqOpenGen: number,
    reqAccessGen: number,
    reqMerchantId: number,
    seq: number,
    reqStrictConfirmGen: number,
  ): boolean => {
    if (isRedactedTicketActionResponse(updated)) {
      // P0-03 & P1-04: never merge redacted_after_action through mergeMemberTicket / mergeMessagesById.
      purgeConversationSheetCache()
      showToast(
        updated.action === 'released'
          ? '已释放接待，严格模式下不再保留该会话全文'
          : updated.action === 'reassigned'
            ? '已更新工单负责人，严格模式下不再保留该会话全文'
            : '操作已完成，当前已无该会话全文权限',
        'info',
      )
      onClose()
      return false
    }
    if (
      selfRef.current.memberRole !== 'owner'
      && !selfRef.current.sharedReadEnabled
      && reqStrictConfirmGen !== liveStrictConfirmGenRef.current
      && updated.viewerAccess?.mode === 'shared_readonly'
    ) {
      purgeConversationSheetCache()
      void refreshDetailRef.current({ background: false })
      return false
    }
    const merged = commitTicketSnapshot(targetNo, reqSessionKey, reqMerchantId, updated, {
      seq,
      strictPolicyConfirmGen: reqStrictConfirmGen,
      isMutation: true,
    })
    setErrorState(null)
    reportReadIfVisible(targetNo, maxMessageIdOf(merged.messages), reqSessionKey, reqOpenGen, reqAccessGen, reqMerchantId)
    return true
  }, [commitTicketSnapshot, liveStrictConfirmGenRef, onClose, purgeConversationSheetCache, reportReadIfVisible, showToast])

  async function act(run: () => Promise<MerchantTicketActionResponse>, failure: string) {
    const targetNo = ticket?.ticketNo ?? ticketNo
    if (!targetNo) return false
    const seq = ++fetchSeqRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const reqOpenGen = openGenRef.current
    const reqAccessGen = accessGenRef.current
    const reqStrictConfirmGen = liveStrictConfirmGenRef.current
    const reqMerchantId = self.merchantId
    const ownsTarget = () =>
      mountedRef.current
      && accessGenRef.current === reqAccessGen
      && openGenRef.current === reqOpenGen
      && activeTicketNoRef.current === targetNo
      && activeMerchantIdRef.current === reqMerchantId
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
    setBusy(true)
    try {
      const updated = await run()
      let keptOpen = false
      if (ownsTarget()) {
        keptOpen = applyTicketMutationResult(targetNo, updated, reqSessionKey, reqOpenGen, reqAccessGen, reqMerchantId, seq, reqStrictConfirmGen)
      }
      if (
        mountedRef.current
        && accessGenRef.current === reqAccessGen
        && activeMerchantIdRef.current === reqMerchantId
        && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
      ) {
        onChanged()
      }
      return keptOpen && ownsTarget()
    } catch (err) {
      if (ownsTarget()) {
        if (handleTerminalAccessError(err, targetNo, reqSessionKey, reqMerchantId)) return false
        if (isAlreadyClaimedError(err)) {
          void loadDetail({ background: true })
          if (self.memberRole === 'owner') {
            setTakeoverPrompt({ mode: 'claim' })
            return false
          }
        }
        if (isDutyNotActiveError(err)) {
          onDutyChanged?.()
        }
        showToast(getApiErrorMessage(err, failure), 'error')
      }
      return false
    } finally {
      if (ownsTarget()) setBusy(false)
    }
  }

  async function activateDutyAndClaim() {
    const targetNo = ticket?.ticketNo ?? ticketNo
    if (!targetNo) return
    await act(async () => {
      await updateDutyStatus({
        dutyStatus: 'active',
        ...(self.dutyStatusVersion !== undefined ? { expectedVersion: self.dutyStatusVersion } : {}),
        ...(self.dutyTenureKey ? { expectedTenureKey: self.dutyTenureKey } : {}),
      })
      onDutyChanged?.()
      return claimMemberTicket(targetNo)
    }, '开始接待并认领失败')
  }

  async function replyWithOptions(body: string, files: File[], takeover = false) {
    if (!ticket) return false
    const targetNo = ticket.ticketNo
    const seq = ++fetchSeqRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const reqOpenGen = openGenRef.current
    const reqAccessGen = accessGenRef.current
    const reqStrictConfirmGen = liveStrictConfirmGenRef.current
    const reqMerchantId = self.merchantId
    // P1-03: explicit owner takeover reply MUST preserve public-reply intent (`internal: false`)
    // even if a background detail refresh already switched viewerAccess to `owner_supervision` (`internalOnlyMode`).
    const effectiveInternal = takeover
      ? false
      : (viewerAccess && !viewerAccess.canReplyPublic && viewerAccess.canPostInternalNote
        ? true
        : internal)
    const ownsTarget = () =>
      mountedRef.current
      && accessGenRef.current === reqAccessGen
      && openGenRef.current === reqOpenGen
      && activeTicketNoRef.current === targetNo
      && activeMerchantIdRef.current === reqMerchantId
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
    try {
      const key = replyIntent.current.for({
        openGen: reqOpenGen,
        ticketNo: targetNo,
        body,
        internal: effectiveInternal,
        takeover,
        files: files.map((f) => [f.name, f.size]),
      })
      const updated = await memberReply(
        targetNo,
        { body, internal: effectiveInternal, ...(takeover ? { takeover: true } : {}) },
        files,
        key,
      )
      let keptOpen = false
      if (ownsTarget()) {
        keptOpen = applyTicketMutationResult(targetNo, updated, reqSessionKey, reqOpenGen, reqAccessGen, reqMerchantId, seq, reqStrictConfirmGen)
        if (keptOpen) {
          if (takeover) setInternal(false)
          replyIntent.current.reset()
          scrollThreadToBottom()
        }
      }
      if (
        mountedRef.current
        && accessGenRef.current === reqAccessGen
        && activeMerchantIdRef.current === reqMerchantId
        && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
      ) {
        onChanged()
      }
      return keptOpen && ownsTarget()
    } catch (err) {
      if (ownsTarget()) {
        if (handleTerminalAccessError(err, targetNo, reqSessionKey, reqMerchantId)) return false
        if (isAlreadyClaimedError(err) && self.memberRole === 'owner' && !takeover) {
          void loadDetail({ background: true })
          setTakeoverPrompt({ mode: 'reply', body, files })
          return false
        }
        if (isDutyNotActiveError(err)) {
          onDutyChanged?.()
        }
        showToast(getApiErrorMessage(err, '发送失败'), 'error')
      }
      return false
    }
  }

  function reply(body: string, files: File[]) {
    return replyWithOptions(body, files, false)
  }

  const canReplyOrNote = Boolean(viewerAccess && (viewerAccess.canReplyPublic || viewerAccess.canPostInternalNote))
  const internalOnlyMode = Boolean(viewerAccess && !viewerAccess.canReplyPublic && viewerAccess.canPostInternalNote)
  const effectiveInternal = internalOnlyMode ? true : internal
  const canShowFooterControls = Boolean(
    canReplyOrNote || viewerAccess?.canResolve || viewerAccess?.canClose,
  )

  return (
    <>
      <SideSheet
        open={Boolean(ticketNo)}
        onOpenChange={(open) => { if (!open) onClose() }}
        title={visibleTicket?.order?.productNameSnapshot ?? '订单会话'}
        description={visibleTicket ? `${visibleTicket.ticketNo} · ${categoryLabel(visibleTicket.category)}` : undefined}
        meta={visibleTicket && (
          <span className="inline-flex flex-wrap items-center gap-1.5">
            {visibleTicket.receptionStatus && (
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${RECEPTION_STATUS_TONE[visibleTicket.receptionStatus]}`}>
                {RECEPTION_STATUS_LABELS[visibleTicket.receptionStatus]}
              </span>
            )}
            <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_TONE[visibleTicket.status]}`}>
              {MEMBER_STATUS[visibleTicket.status]}
            </span>
          </span>
        )}
        locked={busy}
        testId="merchant-support-sheet"
      >
        {error ? (
          error.claimRequired ? (
            <StrictModeClaimRequiredCard
              channel="after_sales"
              self={self}
              busy={busy}
              message={error.message}
              onClaim={() => {
                if (!ticketNo) return
                void act(() => claimMemberTicket(ticketNo), '认领失败')
              }}
              onActivateAndClaim={() => void activateDutyAndClaim()}
              onBack={onClose}
            />
          ) : error.notFound ? (
            <EmptyState icon={Headset} spotIcon="empty-support" title="会话不存在或无权查看" description={error.message} compact />
          ) : (
            <ErrorState title="会话加载失败" description={error.message} onRetry={() => void loadDetail()} testId="merchant-support-detail-error" />
          )
        ) : !ticket || !viewerAccess?.canReadFullText ? (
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
              {ticket.receptionStatus && (
                <>
                  <dt className="text-[var(--color-text-muted)]">接待状态</dt>
                  <dd data-testid="merchant-ticket-reception">
                    {RECEPTION_STATUS_LABELS[ticket.receptionStatus]}
                    {ticket.claimedBy ? ` · ${ticket.claimedBy.nickname ?? `客服 #${ticket.claimedBy.id}`}` : ''}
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

            {viewerAccess && (
              <MerchantCsReceptionBar
                channel="after_sales"
                self={self}
                viewerAccess={viewerAccess}
                claimedBy={ticket.claimedBy ?? null}
                busy={busy}
                onClaim={typeof claimMemberTicket === 'function'
                  ? () => void act(() => claimMemberTicket(ticket.ticketNo), '认领失败')
                  : undefined}
                onActivateAndClaim={typeof claimMemberTicket === 'function'
                  ? () => void activateDutyAndClaim()
                  : undefined}
                onRelease={typeof releaseMemberTicket === 'function'
                  ? () => void act(() => releaseMemberTicket(ticket.ticketNo), '释放失败')
                  : undefined}
                onTakeover={typeof claimMemberTicket === 'function'
                  ? () => setTakeoverPrompt({ mode: 'claim' })
                  : undefined}
                extraActions={(viewerAccess.canAssign || viewerAccess.canEscalate) ? (
                  <>
                    {viewerAccess.canAssign && (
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
                        {(() => {
                          const liveRoster =
                            shopPresence
                            && shopPresence.self.dutyTenureKey === self.dutyTenureKey
                            && shopPresence.members.length > 0
                              ? shopPresence.members
                              : null
                          if (liveRoster) {
                            const initialById = new Map(members.map((m) => [m.id, m]))
                            return liveRoster.map((pm) => {
                              const initial = initialById.get(pm.userId)
                              const displayName =
                                pm.nickname ?? initial?.nickname ?? pm.email ?? initial?.email ?? `成员 #${pm.userId}`
                              const statusSuffix =
                                pm.presenceState && pm.presenceState !== 'unknown'
                                  ? ` · ${CS_PRESENCE_STATE_LABELS[pm.presenceState]}`
                                  : pm.dutyStatus
                                    ? ` · ${CS_DUTY_STATUS_LABELS[pm.dutyStatus]}`
                                    : ''
                              return (
                                <option key={pm.userId} value={pm.userId}>
                                  {displayName}
                                  {pm.role === 'owner' ? '（店主）' : ''}
                                  {statusSuffix}
                                </option>
                              )
                            })
                          }
                          return members.map((m) => {
                            const statusSuffix =
                              m.presenceState && m.presenceState !== 'unknown'
                                ? ` · ${CS_PRESENCE_STATE_LABELS[m.presenceState]}`
                                : m.dutyStatus
                                  ? ` · ${CS_DUTY_STATUS_LABELS[m.dutyStatus]}`
                                  : ''
                            return (
                              <option key={m.id} value={m.id}>
                                {m.nickname ?? m.email ?? `成员 #${m.id}`}
                                {m.role === 'owner' ? '（店主）' : ''}
                                {statusSuffix}
                              </option>
                            )
                          })
                        })()}
                      </select>
                    )}
                    {viewerAccess.canEscalate && (
                      <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => void act(() => memberEscalate(ticket.ticketNo), '申请失败')}>
                        申请平台介入
                      </button>
                    )}
                  </>
                ) : null}
              />
            )}

            <div
              ref={threadScrollRef}
              onScroll={handleThreadScroll}
              className="max-h-[min(48dvh,420px)] overflow-y-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3.5"
              data-testid="merchant-support-message-list"
            >
              <div ref={threadContentRef}>
                <TicketThread
                  items={memberThread(ticket.messages)}
                  scope="requester"
                  ticketNo={ticket.ticketNo}
                  loadAttachment={loadAttachment}
                  registerMessageElement={registerMessageElement}
                />
              </div>
            </div>

            {canShowFooterControls && (
              <div className="flex flex-col gap-4 border-t border-[var(--color-border)] pt-4">
                {canReplyOrNote && (
                  <ReplyComposer
                    onSubmit={reply}
                    submitLabel={effectiveInternal ? '保存店内备注' : '回复买家'}
                    placeholder={effectiveInternal ? '仅本店成员和平台可见' : '买家会收到通知'}
                    extra={(
                      <label className="inline-flex items-center gap-1.5 text-sm cursor-pointer">
                        <input
                          type="checkbox"
                          checked={effectiveInternal}
                          disabled={internalOnlyMode}
                          onChange={(e) => setInternal(e.target.checked)}
                        />
                        店内备注{internalOnlyMode ? '（当前仅可记录店内备注）' : ''}
                      </label>
                    )}
                  />
                )}
                {(viewerAccess?.canResolve || viewerAccess?.canClose) && (
                  <div className="flex flex-wrap items-center gap-2">
                    {viewerAccess?.canResolve && (
                      <button type="button" className="btn-tonal btn-sm" disabled={busy} onClick={() => void act(() => memberResolve(ticket.ticketNo), '操作失败')}>
                        标记已解决
                      </button>
                    )}
                    {viewerAccess?.canClose && (
                      <>
                        <input className="input flex-1 min-w-[200px]" placeholder="关闭原因（买家不可见）" value={closeReason} maxLength={500} onChange={(e) => setCloseReason(e.target.value)} />
                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          disabled={busy || !closeReason.trim()}
                          onClick={async () => { if (await act(() => memberClose(ticket.ticketNo, closeReason.trim()), '关闭失败')) setCloseReason('') }}
                        >
                          关闭会话
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </SideSheet>

      <ConfirmDialog
        open={takeoverPrompt !== null}
        onOpenChange={(open) => { if (!open) setTakeoverPrompt(null) }}
        title="确认接管当前会话？"
        description={`该会话当前由「${ticket?.claimedBy?.nickname ?? '其他客服'}」接待中。确认后将立即改由你接待${takeoverPrompt?.mode === 'reply' ? '并发送回复' : ''}。`}
        confirmLabel="确认接管"
        onConfirm={async () => {
          const current = takeoverPrompt
          setTakeoverPrompt(null)
          if (!ticket || !current) return
          if (current.mode === 'reply') {
            await replyWithOptions(current.body, current.files, true)
          } else {
            await act(() => claimMemberTicket(ticket.ticketNo, { takeover: true }), '接管失败')
          }
        }}
      />
    </>
  )
}

function StaffSheet({
  open,
  canManageStaff,
  shopPresence = null,
  onOpenChange,
  onPolicyChanged,
}: {
  open: boolean
  canManageStaff: boolean
  shopPresence?: MerchantShopPresenceView | null
  onOpenChange: (open: boolean) => void
  onPolicyChanged?: () => void
}) {
  const merchantStatus = useAuthStore((s) => s.user?.merchant?.status)
  const showToast = useAppStore((s) => s.showToast)
  const [data, setData] = useState<StaffOverview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [link, setLink] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const requestRef = useRef(0)

  const load = useCallback(async () => {
    if (!canManageStaff) return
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
  }, [canManageStaff, showToast])

  useEffect(() => {
    if (!open) return
    setLink(null)
    if (canManageStaff) {
      void load()
    }
    return () => { requestRef.current += 1 }
  }, [open, canManageStaff, load])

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

  const canInvite = canManageStaff && merchantStatus !== 'suspended' && (data?.canInviteStaff ?? merchantStatus === 'active')
  return (
    <SideSheet open={open} onOpenChange={onOpenChange} title="客服管理与协作设置" description="管理本店客服成员及同店会话共享查看权限；客服看不到商品、结算和交付内容。" testId="merchant-staff-sheet">
      <div className="flex flex-col gap-5 text-sm">
        <MerchantCsSharedReadControl open={open} onPolicyChanged={onPolicyChanged} />

        {!canManageStaff ? (
          <p className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-2.5 text-xs text-[var(--color-text-muted)]">
            店铺当前为只读状态，不可管理客服成员或发送邀请；你仍可在上方查看历史审计或关闭同店共享只读模式。
          </p>
        ) : loading && !data ? (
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
          <>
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
                  {data.staff.map((s) => {
                    const livePresence = shopPresence?.members.find((m) => m.userId === s.user.id)
                    return (
                      <li key={s.id} className="flex items-center justify-between gap-3 py-2">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <span className="break-all">
                            {s.user.nickname ?? s.user.email}
                            <span className="text-xs text-[var(--color-text-muted)]"> · {s.user.email} · {formatTime(s.createdAt)} 加入</span>
                          </span>
                          {livePresence && (
                            <MerchantMemberPresenceBadge
                              presenceState={livePresence.presenceState}
                              activeLeaseCount={livePresence.activeLeaseCount}
                              showLeaseCount={shopPresence?.presenceMode === 'redis'}
                              testId={`staff-presence-badge-${s.user.id}`}
                            />
                          )}
                        </div>
                        <button type="button" className="btn-secondary btn-sm shrink-0" disabled={busy} onClick={() => void run(() => removeStaff(s.id), '移除失败')}>移除</button>
                      </li>
                    )
                  })}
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
          </>
        )}
      </div>
    </SideSheet>
  )
}
