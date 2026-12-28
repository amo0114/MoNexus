import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { Loader2 } from 'lucide-react'
import { createConversation, createTicket, getMyTicket, getOpenConversationContext } from '../api/support'
import { getApiErrorMessage } from '../api/error'
import { useAuthStore } from '../stores/authStore'
import { useAppStore } from '../stores/appStore'
import { hasMerchantCapability } from '../auth/merchantAccess'
import { getAuthSessionScopeKey } from '../auth/sessionContext'
import { resolveSubmittedAiDisclosureVersion } from '../hooks/useCsConversationSync'
import { IntentKey } from '../utils/governance'
import { isDisclosureBannerActuallyVisible } from '../utils/viewportVisibility'
import {
  DEFAULT_TICKET_RETURN,
  buildForwardedSupportReturnState,
  executeSupportBackNavigation,
  resolveSupportReturnTarget,
} from '../utils/supportReturnNavigation'
import MerchantShell from '../components/merchant/MerchantShell'
import AiDisclosureBanner from '../components/support/AiDisclosureBanner'
import { BODY_MAX, ImagePicker } from '../components/support/ReplyComposer'
import { CATEGORIES_BY_ROLE, CATEGORY_LABELS, CONVERSATION_CATEGORIES } from '../components/support/supportLabels'
import type { OpenOrderConversationContext, RequesterRole } from '../types/support'

const SUBJECT_MAX = 80

interface PendingUnknownOrderCreate {
  visitGen: number
  orderId: number
  category: string
  body: string
  filesSig: string
  attachmentCount: number
  aiDisclosureVersion: string | undefined
  idempotencyKey: string
  requiresReconcileBeforeReplay?: boolean
  /** Ticket numbers authoritatively proven via 409 NOT to belong to this `idempotencyKey` (R3 P1-03). */
  confirmedConflictTicketNos?: string[]
}

function isUnknownSubmissionOutcome(err: unknown): boolean {
  const status = (err as { response?: { status?: number } } | undefined)?.response?.status
  return status === undefined || status === 408 || status >= 500
}

export default function SupportNewPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const [params] = useSearchParams()
  const user = useAuthStore((s) => s.user)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const showToast = useAppStore((s) => s.showToast)
  // ?to=merchant&orderId=… opens an order conversation with the shop instead of a platform ticket.
  const toMerchant = params.get('to') === 'merchant'
  const isMerchant = Boolean(user?.merchant) && !toMerchant
  const showMerchantShell = !toMerchant && params.get('as') === 'merchant' && hasMerchantCapability(user, 'history.read')
  const defaultReturn = showMerchantShell
    ? { returnTo: '/merchant', returnLabel: '返回商家中心', isSupportList: false }
    : DEFAULT_TICKET_RETURN
  const safeReturn = resolveSupportReturnTarget(location.state, currentSessionKey, defaultReturn)
  const forwardedReturnState = buildForwardedSupportReturnState(
    location.state,
    currentSessionKey,
    defaultReturn,
  )
  const forwardedReturnStateRef = useRef(forwardedReturnState)
  forwardedReturnStateRef.current = forwardedReturnState
  const [role, setRole] = useState<RequesterRole>(isMerchant && params.get('as') === 'merchant' ? 'merchant' : 'user')
  const categories = toMerchant ? CONVERSATION_CATEGORIES : CATEGORIES_BY_ROLE[role]
  const presetCategory = params.get('category')
  const [category, setCategory] = useState(presetCategory && categories.includes(presetCategory) ? presetCategory : categories[0])
  const orderId = useMemo(() => {
    const n = Number(params.get('orderId'))
    return Number.isInteger(n) && n > 0 ? n : undefined
  }, [params])
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [conflictTicketNo, setConflictTicketNo] = useState<string | null>(null)
  const [orderContext, setOrderContext] = useState<{
    sessionKey: string | null
    orderId: number
    ctx: OpenOrderConversationContext
  } | null>(null)
  const intent = useRef(new IntentKey())
  const pendingUnknownCreateRef = useRef<PendingUnknownOrderCreate | null>(null)
  const disclosureBannerRef = useRef<HTMLDivElement>(null)
  const ctxReqRef = useRef(0)
  const visitGenRef = useRef(0)
  const mountedRef = useRef(true)
  const activeOrderIdRef = useRef<number | undefined>(orderId)
  const activeToMerchantRef = useRef(toMerchant)
  activeOrderIdRef.current = orderId
  activeToMerchantRef.current = toMerchant

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      ctxReqRef.current += 1
      visitGenRef.current += 1
    }
  }, [])

  // P0-15 / P2-05: synchronous wipe & generation bump on account switch or target order change.
  useEffect(() => {
    ctxReqRef.current += 1
    visitGenRef.current += 1
    intent.current.reset()
    pendingUnknownCreateRef.current = null
    setSubmitting(false)
    setConflictTicketNo(null)
    setSubject('')
    setBody('')
    setFiles([])
    setOrderContext(null)
  }, [currentSessionKey, toMerchant, orderId])

  // B1: probe order conversation context (existing ticket + shop after-sales AI availability + published serviceHoursText).
  useEffect(() => {
    if (!toMerchant || !orderId || typeof getOpenConversationContext !== 'function') return
    const reqId = ++ctxReqRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    getOpenConversationContext(orderId)
      .then((ctx) => {
        if (!mountedRef.current || reqId !== ctxReqRef.current || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey) return
        if (ctx.ticketNo) {
          navigate(`/support/${ctx.ticketNo}`, {
            replace: true,
            state: forwardedReturnStateRef.current,
          })
          return
        }
        setOrderContext({ sessionKey: reqSessionKey, orderId, ctx })
      })
      .catch(() => {
        if (!mountedRef.current || reqId !== ctxReqRef.current) return
        // Graceful fallback: missing/failed AI probe still allows human order conversation creation without disclosure.
        setOrderContext(null)
      })
    return () => {
      ctxReqRef.current += 1
    }
  }, [toMerchant, orderId, currentSessionKey, navigate])

  const activeOrderCtx =
    orderContext && orderContext.orderId === orderId && orderContext.sessionKey === currentSessionKey
      ? orderContext.ctx
      : null

  const valid = (toMerchant ? orderId : subject.trim()) && body.trim() && categories.includes(category)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!valid || submitting) return
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const reqOrderId = orderId
    const reqToMerchant = toMerchant
    const reqVisitGen = visitGenRef.current
    const ownsSubmit = () =>
      mountedRef.current
      && visitGenRef.current === reqVisitGen
      && activeOrderIdRef.current === reqOrderId
      && activeToMerchantRef.current === reqToMerchant
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey

    const readVisibleDisclosure = (ctx: OpenOrderConversationContext | null) => {
      const candidate = reqToMerchant
        ? resolveSubmittedAiDisclosureVersion(ctx?.aiEnabled, ctx?.aiDisclosureVersion)
        : undefined
      return candidate
        && isDisclosureBannerActuallyVisible(disclosureBannerRef.current, {
          occludedByModal: useAppStore.getState().modalDepth > 0,
        })
        ? candidate
        : undefined
    }

    const input = { requesterRole: role, category, subject: subject.trim(), body: body.trim(), orderId: reqOrderId }
    const filesKey = files.map((f) => [f.name, f.size, f.lastModified] as const)
    const filesSig = JSON.stringify(filesKey)
    const currentVisibleDisclosure = readVisibleDisclosure(activeOrderCtx)
    const pending = pendingUnknownCreateRef.current
    const matchingPending =
      reqToMerchant
      && reqOrderId != null
      && pending
      && pending.visitGen === reqVisitGen
      && pending.orderId === reqOrderId
      && pending.category === category
      && pending.body === input.body
      && pending.filesSig === filesSig
        ? pending
        : null

    let submittedAiDisclosureVersion = currentVisibleDisclosure
    let key: string

    setSubmitting(true)
    try {
      if (matchingPending && reqToMerchant && reqOrderId != null) {
        if (!matchingPending.requiresReconcileBeforeReplay && matchingPending.aiDisclosureVersion === currentVisibleDisclosure) {
          submittedAiDisclosureVersion = matchingPending.aiDisclosureVersion
          key = matchingPending.idempotencyKey
        } else if (!matchingPending.requiresReconcileBeforeReplay && matchingPending.aiDisclosureVersion === undefined) {
          submittedAiDisclosureVersion = undefined
          key = matchingPending.idempotencyKey
        } else if (typeof getOpenConversationContext === 'function') {
          let ctx: OpenOrderConversationContext
          try {
            ctx = await getOpenConversationContext(reqOrderId)
          } catch {
            if (!ownsSubmit()) return
            matchingPending.requiresReconcileBeforeReplay = true
            showToast('暂无法核对上一条发送结果，请稍后重试', 'error')
            return
          }
          if (!ownsSubmit()) return
          if (ctx.ticketNo) {
            const knownConflict = Boolean(matchingPending.confirmedConflictTicketNos?.includes(ctx.ticketNo))
            // R2 P1-02 + R3 P1-03 + R4 P1-02 + R4 P2-01:
            // 1. If the server already returned 409 for this K1 referencing `ctx.ticketNo`, it is
            //    authoritatively another client's ticket — NEVER replay or flip it to "sent".
            // 2. For text-only drafts (`attachmentCount === 0`), verify ONLY `detail.messages[0]`
            //    (the backend always stores the creation body as the opening message, ordered ASC),
            //    so a later reply in another client's conversation can never misattribute creation.
            // 3. For attachment drafts (`attachmentCount > 0`) discovered only via GET (never 409),
            //    GET lacks file SHA-256 digests: when disclosure conditions allow replay, replay exact
            //    K1 + files so the server authoritatively returns 200 (ours) or 409 (other client);
            //    otherwise retain draft/attachments and prompt the user to view disclosure before retry.
            if (knownConflict) {
              matchingPending.requiresReconcileBeforeReplay = true
              setConflictTicketNo(ctx.ticketNo)
              showToast('该订单已有其他进行中的售后会话，请先核对已有会话内容，当前草稿已为你保留', 'info')
              return
            }
            if (matchingPending.attachmentCount === 0 && typeof getMyTicket === 'function') {
              try {
                const detail = await getMyTicket(ctx.ticketNo)
                if (!ownsSubmit()) return
                const firstMessage = detail.messages[0]
                const committedOurDraft = Boolean(
                  detail.category === matchingPending.category
                  && firstMessage
                  && firstMessage.kind === 'message'
                  && firstMessage.author === 'requester'
                  && firstMessage.senderType !== 'ai'
                  && firstMessage.senderType !== 'system'
                  && firstMessage.body.trim() === matchingPending.body.trim()
                  && firstMessage.attachments.length === 0
                  && (firstMessage.aiDisclosureVersion ?? undefined) === matchingPending.aiDisclosureVersion,
                )
                if (committedOurDraft) {
                  pendingUnknownCreateRef.current = null
                  intent.current.reset()
                  setConflictTicketNo(null)
                  showToast('上一条消息已发送', 'info')
                  navigate(`/support/${ctx.ticketNo}`, {
                    replace: true,
                    state: forwardedReturnStateRef.current,
                  })
                  return
                }
              } catch {
                if (!ownsSubmit()) return
                matchingPending.requiresReconcileBeforeReplay = true
                showToast('暂无法核对上一条发送结果，请稍后重试', 'error')
                return
              }
              matchingPending.requiresReconcileBeforeReplay = true
              if (!matchingPending.confirmedConflictTicketNos?.includes(ctx.ticketNo)) {
                matchingPending.confirmedConflictTicketNos = [
                  ...(matchingPending.confirmedConflictTicketNos ?? []),
                  ctx.ticketNo,
                ]
              }
              setConflictTicketNo(ctx.ticketNo)
              showToast('该订单已有其他进行中的售后会话，请先核对已有会话内容，当前草稿已为你保留', 'info')
              return
            }

            // Attachment draft with a GET-discovered ticket (not yet 409-confirmed):
            // allow authoritative K1 + files replay once original disclosure conditions are satisfied.
            setOrderContext({ sessionKey: reqSessionKey, orderId: reqOrderId, ctx })
            const latestDisclosureForReplay = resolveSubmittedAiDisclosureVersion(ctx.aiEnabled, ctx.aiDisclosureVersion)
            const visibleAfterReconcileForReplay = readVisibleDisclosure(ctx)
            const canAuthoritativelyReplayK1 =
              !latestDisclosureForReplay
              || matchingPending.aiDisclosureVersion === undefined
              || (
                currentVisibleDisclosure === matchingPending.aiDisclosureVersion
                && visibleAfterReconcileForReplay === matchingPending.aiDisclosureVersion
              )
            if (canAuthoritativelyReplayK1) {
              submittedAiDisclosureVersion = matchingPending.aiDisclosureVersion
              key = matchingPending.idempotencyKey
            } else {
              matchingPending.requiresReconcileBeforeReplay = true
              setConflictTicketNo(ctx.ticketNo)
              disclosureBannerRef.current?.scrollIntoView?.({ block: 'nearest' })
              showToast('该订单已有进行中的售后会话，请先核对已有会话或查看顶部 AI 告知后再重试，当前草稿已为你保留', 'info')
              return
            }
          } else {
            setConflictTicketNo(null)
            setOrderContext({ sessionKey: reqSessionKey, orderId: reqOrderId, ctx })
            const latestDisclosure = resolveSubmittedAiDisclosureVersion(ctx.aiEnabled, ctx.aiDisclosureVersion)
            if (latestDisclosure) {
              const visibleAfterReconcile = readVisibleDisclosure(ctx)
              if (
                matchingPending.requiresReconcileBeforeReplay
                && matchingPending.aiDisclosureVersion !== undefined
                && currentVisibleDisclosure === matchingPending.aiDisclosureVersion
                && visibleAfterReconcile === matchingPending.aiDisclosureVersion
              ) {
                submittedAiDisclosureVersion = matchingPending.aiDisclosureVersion
                key = matchingPending.idempotencyKey
              } else if (
                matchingPending.requiresReconcileBeforeReplay
                && matchingPending.aiDisclosureVersion === undefined
              ) {
                submittedAiDisclosureVersion = undefined
                key = matchingPending.idempotencyKey
              } else {
                disclosureBannerRef.current?.scrollIntoView?.({ block: 'nearest' })
                showToast('上一条发送结果尚未确认，请先查看顶部 AI 告知后再重试，以避免重复发送', 'info')
                return
              }
            } else {
              // R2 P1-01: NEVER rotate Idempotency-Key when AI is disabled after an unknown-outcome create:
              // keep exact original K1 + original disclosure snapshot so delayed K1 commits deduplicate cleanly.
              submittedAiDisclosureVersion = matchingPending.aiDisclosureVersion
              key = matchingPending.idempotencyKey
            }
          }
        } else {
          disclosureBannerRef.current?.scrollIntoView?.({ block: 'nearest' })
          showToast('上一条发送结果尚未确认，请先查看顶部 AI 告知后再重试，以避免重复发送', 'info')
          return
        }
      } else {
        pendingUnknownCreateRef.current = null
        key = intent.current.for({
          toMerchant: reqToMerchant,
          ...input,
          aiDisclosureVersion: submittedAiDisclosureVersion,
          files: filesKey,
        })
      }

      const ticket = reqToMerchant && reqOrderId
        ? await createConversation(
            {
              orderId: reqOrderId,
              category,
              body: input.body,
              ...(submittedAiDisclosureVersion !== undefined ? { aiDisclosureVersion: submittedAiDisclosureVersion } : {}),
            },
            files,
            key,
          )
        : await createTicket(input, files, key)
      if (!ownsSubmit()) return
      pendingUnknownCreateRef.current = null
      intent.current.reset()
      setConflictTicketNo(null)
      showToast(reqToMerchant ? '已发送给店铺，店铺会尽快回复' : '工单已提交，平台客服会尽快处理', 'success')
      navigate(`/support/${ticket.ticketNo}`, {
        replace: true,
        state: forwardedReturnStateRef.current,
      })
    } catch (err) {
      if (!ownsSubmit()) return
      const existing = existingConversation(err)
      if (existing) {
        if (matchingPending) {
          // R2 P1-02 + R3 P1-03: server only returns 409 existingConversation when K1 did NOT match the existing ticket;
          // latch `existing` as a confirmed non-owner conflict so later GET checks never misattribute it as sent.
          matchingPending.requiresReconcileBeforeReplay = true
          if (!matchingPending.confirmedConflictTicketNos?.includes(existing)) {
            matchingPending.confirmedConflictTicketNos = [
              ...(matchingPending.confirmedConflictTicketNos ?? []),
              existing,
            ]
          }
          setConflictTicketNo(existing)
          showToast('该订单已有其他进行中的售后会话，请先核对已有会话内容，当前草稿已为你保留', 'info')
          return
        }
        pendingUnknownCreateRef.current = null
        intent.current.reset()
        navigate(`/support/${existing}`, {
          replace: true,
          state: forwardedReturnStateRef.current,
        })
        return
      }
      if (reqToMerchant && reqOrderId != null && (matchingPending || isUnknownSubmissionOutcome(err))) {
        // R2 P1-01: preserve original K1 & disclosure snapshot across non-fatal retry errors (e.g. 429).
        pendingUnknownCreateRef.current = {
          visitGen: reqVisitGen,
          orderId: reqOrderId,
          category,
          body: input.body,
          filesSig,
          attachmentCount: files.length,
          aiDisclosureVersion: matchingPending ? matchingPending.aiDisclosureVersion : submittedAiDisclosureVersion,
          idempotencyKey: matchingPending ? matchingPending.idempotencyKey : key!,
          requiresReconcileBeforeReplay: Boolean(matchingPending && !isUnknownSubmissionOutcome(err)),
          ...(matchingPending?.confirmedConflictTicketNos
            ? { confirmedConflictTicketNos: matchingPending.confirmedConflictTicketNos }
            : {}),
        }
      } else {
        pendingUnknownCreateRef.current = null
      }
      showToast(getApiErrorMessage(err, '提交失败，请稍后重试'), 'error')
    } finally {
      if (ownsSubmit()) setSubmitting(false)
    }
  }

  const form = (
    <form
      className={
        showMerchantShell
          ? 'fade-in max-w-3xl card p-4 sm:p-6 flex flex-col gap-4'
          : 'fade-in max-w-2xl mx-auto card p-4 sm:p-6 flex flex-col gap-4'
      }
      onSubmit={submit}
      data-testid="support-new-page"
    >
      <h1 className="font-heading text-xl font-bold text-[var(--color-text)]">{toMerchant ? '联系商家' : '联系平台'}</h1>
      {toMerchant && (
        <p className="text-sm text-[var(--color-text-muted)]">
          消息会发给该订单的店铺。店铺回复后，或 24 小时未回复时，你可以申请平台介入。
        </p>
      )}
      {toMerchant && activeOrderCtx && (
        <AiDisclosureBanner
          aiEnabled={activeOrderCtx.aiEnabled}
          aiDisclosureVersion={activeOrderCtx.aiDisclosureVersion}
          serviceHoursText={activeOrderCtx.serviceHoursText}
          bannerRef={disclosureBannerRef}
        />
      )}
      {conflictTicketNo && (
        <div
          role="status"
          data-testid="support-existing-conversation-notice"
          className="rounded-xl border border-[var(--color-border)] bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] px-3.5 py-2.5 text-xs text-[var(--color-text)] flex flex-wrap items-center justify-between gap-2"
        >
          <span>该订单已有其他进行中的售后会话，当前草稿已保留，未自动覆盖。</span>
          <Link
            to={`/support/${conflictTicketNo}`}
            state={forwardedReturnState}
            className="font-semibold text-[var(--color-primary)] underline underline-offset-2 shrink-0"
          >
            查看已有会话（{conflictTicketNo}）
          </Link>
        </div>
      )}
      {isMerchant && (
        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-semibold text-[var(--color-text)] mb-1">提交身份</legend>
          <div className="flex gap-4 text-sm">
            {(['user', 'merchant'] as const).map((r) => (
              <label key={r} className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="requesterRole"
                  checked={role === r}
                  onChange={() => { setRole(r); setCategory(CATEGORIES_BY_ROLE[r][0]) }}
                />
                {r === 'user' ? '个人用户' : `商家（${user?.merchant?.name}）`}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <label className="flex flex-col gap-1 text-sm font-semibold text-[var(--color-text)]">
        问题类别
        <select className="input appearance-none cursor-pointer" value={category} onChange={(e) => setCategory(e.target.value)}>
          {categories.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
        </select>
      </label>
      {orderId && <p className="text-sm text-[var(--color-text-muted)]">已关联订单 #{orderId}</p>}
      {!toMerchant && <label className="flex flex-col gap-1 text-sm font-semibold text-[var(--color-text)]">
        标题
        <input className="input" value={subject} maxLength={SUBJECT_MAX} onChange={(e) => setSubject(e.target.value)} placeholder="一句话概括问题" />
      </label>}
      <label className="flex flex-col gap-1 text-sm font-semibold text-[var(--color-text)]">
        详细描述
        <textarea className="input resize-y min-h-[140px]" value={body} maxLength={BODY_MAX} onChange={(e) => setBody(e.target.value)} placeholder="发生了什么、何时发生、你期望的结果" />
      </label>
      <ImagePicker files={files} onChange={setFiles} disabled={submitting} />
      <div className="flex justify-end gap-3">
        <button
          type="button"
          className="btn-secondary px-4 py-2 text-sm"
          onClick={() => executeSupportBackNavigation(navigate, safeReturn)}
          disabled={submitting}
        >
          取消
        </button>
        <button type="submit" className="btn-primary px-4 py-2 text-sm inline-flex items-center gap-1.5" disabled={!valid || submitting}>
          {submitting && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}{toMerchant ? '发送给店铺' : '提交工单'}
        </button>
      </div>
    </form>
  )

  return showMerchantShell ? <MerchantShell active="support">{form}</MerchantShell> : form
}

/** A 409 for an order that already has an open conversation carries its ticket number. */
function existingConversation(err: unknown): string | null {
  const details = (err as { response?: { data?: { error?: { details?: unknown } } } } | undefined)?.response?.data?.error?.details
  if (!Array.isArray(details)) return null
  const hit = details.find((d) => d && typeof d === 'object' && (d as { field?: unknown }).field === 'ticketNo') as { message?: unknown } | undefined
  return typeof hit?.message === 'string' ? hit.message : null
}
