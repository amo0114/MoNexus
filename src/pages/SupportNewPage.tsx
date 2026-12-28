import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { Loader2 } from 'lucide-react'
import { createConversation, createTicket, getOpenConversationContext } from '../api/support'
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
  const [orderContext, setOrderContext] = useState<{
    sessionKey: string | null
    orderId: number
    ctx: OpenOrderConversationContext
  } | null>(null)
  const intent = useRef(new IntentKey())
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
    setSubmitting(false)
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
  const candidateAiDisclosureVersion = toMerchant
    ? resolveSubmittedAiDisclosureVersion(activeOrderCtx?.aiEnabled, activeOrderCtx?.aiDisclosureVersion)
    : undefined

  const valid = (toMerchant ? orderId : subject.trim()) && body.trim() && categories.includes(category)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!valid || submitting) return
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const reqOrderId = orderId
    const reqToMerchant = toMerchant
    const reqVisitGen = visitGenRef.current
    const submittedAiDisclosureVersion =
      candidateAiDisclosureVersion && isDisclosureBannerActuallyVisible(disclosureBannerRef.current)
        ? candidateAiDisclosureVersion
        : undefined
    const ownsSubmit = () =>
      mountedRef.current
      && visitGenRef.current === reqVisitGen
      && activeOrderIdRef.current === reqOrderId
      && activeToMerchantRef.current === reqToMerchant
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey

    setSubmitting(true)
    const input = { requesterRole: role, category, subject: subject.trim(), body: body.trim(), orderId: reqOrderId }
    try {
      const key = intent.current.for({
        toMerchant: reqToMerchant,
        ...input,
        aiDisclosureVersion: submittedAiDisclosureVersion,
        files: files.map((f) => [f.name, f.size, f.lastModified]),
      })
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
      intent.current.reset()
      showToast(reqToMerchant ? '已发送给店铺，店铺会尽快回复' : '工单已提交，平台客服会尽快处理', 'success')
      navigate(`/support/${ticket.ticketNo}`, {
        replace: true,
        state: forwardedReturnStateRef.current,
      })
    } catch (err) {
      if (!ownsSubmit()) return
      const existing = existingConversation(err)
      if (existing) {
        navigate(`/support/${existing}`, {
          replace: true,
          state: forwardedReturnStateRef.current,
        })
        return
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
