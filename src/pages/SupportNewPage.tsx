import { useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Loader2 } from 'lucide-react'
import { createConversation, createTicket } from '../api/support'
import { getApiErrorMessage } from '../api/error'
import { useAuthStore } from '../stores/authStore'
import { useAppStore } from '../stores/appStore'
import { hasMerchantCapability } from '../auth/merchantAccess'
import { IntentKey } from '../utils/governance'
import MerchantShell from '../components/merchant/MerchantShell'
import { BODY_MAX, ImagePicker } from '../components/support/ReplyComposer'
import { CATEGORIES_BY_ROLE, CATEGORY_LABELS, CONVERSATION_CATEGORIES } from '../components/support/supportLabels'
import type { RequesterRole } from '../types/support'

const SUBJECT_MAX = 80

export default function SupportNewPage() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const user = useAuthStore((s) => s.user)
  const showToast = useAppStore((s) => s.showToast)
  // ?to=merchant&orderId=… opens an order conversation with the shop instead of a platform ticket.
  const toMerchant = params.get('to') === 'merchant'
  const isMerchant = Boolean(user?.merchant) && !toMerchant
  const showMerchantShell = !toMerchant && params.get('as') === 'merchant' && hasMerchantCapability(user, 'history.read')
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
  const intent = useRef(new IntentKey())

  const valid = (toMerchant ? orderId : subject.trim()) && body.trim() && categories.includes(category)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!valid || submitting) return
    setSubmitting(true)
    const input = { requesterRole: role, category, subject: subject.trim(), body: body.trim(), orderId }
    try {
      const key = intent.current.for({ toMerchant, ...input, files: files.map((f) => [f.name, f.size, f.lastModified]) })
      const ticket = toMerchant && orderId
        ? await createConversation({ orderId, category, body: input.body }, files, key)
        : await createTicket(input, files, key)
      intent.current.reset()
      showToast(toMerchant ? '已发送给店铺，店铺会尽快回复' : '工单已提交，平台客服会尽快处理', 'success')
      navigate(`/support/${ticket.ticketNo}`, { replace: true })
    } catch (err) {
      const existing = existingConversation(err)
      if (existing) {
        navigate(`/support/${existing}`, { replace: true })
        return
      }
      showToast(getApiErrorMessage(err, '提交失败，请稍后重试'), 'error')
    } finally {
      setSubmitting(false)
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
      {toMerchant && <p className="text-sm text-[var(--color-text-muted)]">消息会发给该订单的店铺。店铺回复后，或 24 小时未回复时，你可以申请平台介入。</p>}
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
        <button type="button" className="btn-secondary px-4 py-2 text-sm" onClick={() => navigate(-1)} disabled={submitting}>取消</button>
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
