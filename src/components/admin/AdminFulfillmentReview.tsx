import { useRef, useState } from 'react'
import { reviewAdminOrderFulfillment, type AdminDeliveryReview, type AdminOrderDetail } from '../../api/admin'
import { getApiErrorMessage } from '../../api/error'
import { useAppStore } from '../../stores/appStore'
import { formatDateTime } from '../../utils/datetime'
import { IntentKey } from '../../utils/governance'

export default function AdminFulfillmentReview({ order, onSuccess }: { order: AdminOrderDetail; onSuccess?: () => void }) {
  const [evidence, setEvidence] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const showToast = useAppStore(s => s.showToast)
  // The backend computes what fulfillment-review would accept; older payloads fall back to the status gate.
  const actions = order.fulfillmentReviewActions
    ?? (['pending', 'processing'].includes(order.status) && !order.delivery?.id
      && (order.cancelRequestedAt || order.externalFulfillment || order.provisionTask)
      ? ['recheck_cancel', ...(order.cancelRequestedAt && !order.fakaBridgeTask ? ['confirm_cancelled' as const] : [])]
      : [])
  if (actions.length === 0) return null
  const diag = order.fulfillmentDiagnostics
  async function submit(action: 'retry' | 'confirm_cancelled') {
    if (submitting.current) return
    submitting.current = true
    setBusy(true)
    try {
      const result = await reviewAdminOrderFulfillment(order.id, action === 'retry'
        ? { action } : { action, evidence: evidence.trim() })
      showToast(result.outcome === 'refunded' ? '核对取消完成，积分已退还' : '已请求核对取消，积分保持冻结')
      setEvidence(''); setConfirmed(false)
      onSuccess?.()
    } catch (err) { showToast(getApiErrorMessage(err, '履约核对失败'), 'error') }
    finally { submitting.current = false; setBusy(false) }
  }

  async function deliver(payload: AdminDeliveryReview, key: string) {
    if (submitting.current) return false
    submitting.current = true
    setBusy(true)
    try {
      await reviewAdminOrderFulfillment(order.id, payload, key)
      showToast('交付已补录，订单积分已扣除')
      onSuccess?.()
      return true
    } catch (err) {
      showToast(getApiErrorMessage(err, '交付补录失败'), 'error')
      return false
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }
  return <section className="p-3.5 rounded-xl border border-[var(--color-border)] space-y-3" data-testid="admin-fulfillment-review">
    <h3 className="font-bold text-sm">外部履约核对</h3>
    <p className="text-xs text-[var(--color-text-muted)]">先重新核对取消（不会重新执行交付）。远端结果未知时积分继续冻结；超时、404 和联系不上供应商均不能作为退款证据。</p>
    {diag && <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs" data-testid="admin-fulfillment-diagnostics">
      <dt className="text-[var(--color-text-muted)]">任务</dt><dd>{diag.kind === 'xboard' ? 'Xboard' : diag.providerId ?? '外部履约'} #{diag.taskId ?? '—'}</dd>
      <dt className="text-[var(--color-text-muted)]">状态</dt><dd>{diag.status}{diag.leaseActive ? '（执行中）' : ''}</dd>
      <dt className="text-[var(--color-text-muted)]">尝试次数</dt><dd>{diag.attempts ?? '—'}</dd>
      <dt className="text-[var(--color-text-muted)]">取消意图</dt><dd>{diag.cancelRequested ? '已请求' : '无'}</dd>
      {diag.revokeStatus && <><dt className="text-[var(--color-text-muted)]">撤销</dt><dd>{diag.revokeStatus}{diag.revokedAt ? ` · ${formatDateTime(diag.revokedAt)}` : ''}</dd></>}
    </dl>}
    {actions.includes('recheck_cancel') && <button className="btn-secondary text-xs" disabled={busy} onClick={() => void submit('retry')}>重新核对取消</button>}
    {order.fakaBridgeTask && <p className="text-xs">Xboard 订单须由供应商撤销核验成功后退款，请处理撤销任务并重新核对。</p>}
    {actions.includes('confirm_cancelled') && <>
      <label className="block text-xs">远端已撤销或确认未生效的证据（至少 20 字符）
        <textarea className="input mt-1" value={evidence} maxLength={1000} disabled={busy}
          onChange={event => setEvidence(event.target.value)} placeholder="填写供应商工单或撤销凭证、核对时间；勿填写密码或密钥" />
      </label>
      <label className="flex gap-2 text-xs"><input type="checkbox" checked={confirmed} disabled={busy}
        onChange={event => setConfirmed(event.target.checked)} />我已核实远端未生效或已撤销，并确认退款</label>
      <button className="btn-primary text-xs" disabled={busy || !confirmed || evidence.trim().length < 20}
        onClick={() => void submit('confirm_cancelled')}>记录证据并退款</button>
    </>}
    {actions.includes('confirm_delivered') &&
      <DeliveryReviewForm orderId={order.id} fields={order.deliveryFieldsSnapshot ?? []} busy={busy} onDeliver={deliver} />}
  </section>
}

function DeliveryReviewForm({ orderId, fields, busy, onDeliver }: {
  orderId: number
  fields: NonNullable<AdminOrderDetail['deliveryFieldsSnapshot']>
  busy: boolean
  onDeliver: (payload: AdminDeliveryReview, key: string) => Promise<boolean>
}) {
  const [evidence, setEvidence] = useState('')
  const [content, setContent] = useState('')
  const [values, setValues] = useState<Record<string, string>>({})
  const [confirmed, setConfirmed] = useState(false)
  const [completed, setCompleted] = useState(false)
  const intent = useRef(new IntentKey())
  const valueOf = (key: string) => Object.prototype.hasOwnProperty.call(values, key) ? values[key] : ''
  const validEvidence = evidence.trim().length >= 20 && evidence.trim().length <= 1000 && !evidence.includes('\0')
  const structuredLength = fields.reduce(
    (sum, field, index) => sum + (index > 0 ? 1 : 0) + field.label.length + 2 + valueOf(field.key).trim().length,
    0,
  )
  const validContent = fields.length
    ? fields.every(({ key }) => {
      const raw = valueOf(key)
      const trimmed = raw.trim()
      return trimmed.length > 0 && trimmed.length <= 2000 && !/[\r\n\0]/.test(raw)
    }) && structuredLength <= 5000
    : content.trim().length > 0 && content.trim().length <= 5000 && !content.includes('\0')

  async function submit() {
    if (busy || completed || !confirmed || !validEvidence || !validContent) return
    const base = { action: 'confirm_delivered' as const, evidence: evidence.trim() }
    const payload: AdminDeliveryReview = fields.length
      ? { ...base, structuredContent: { values: Object.fromEntries(fields.map(({ key }) => [key, valueOf(key).trim()])) } }
      : { ...base, deliveryContent: content.trim() }
    if (await onDeliver(payload, intent.current.for([orderId, payload]))) {
      intent.current.reset()
      setEvidence('')
      setContent('')
      setValues({})
      setConfirmed(false)
      setCompleted(true)
    }
  }

  return <fieldset disabled={busy || completed} className="space-y-3 rounded-lg border border-[var(--color-primary-border-subtle)] p-3">
    <legend className="px-1 text-sm font-bold">人工补录交付</legend>
    <p className="text-xs text-[var(--color-text-muted)]">确认供应商已完成履约后补录交付。提交会扣除订单冻结积分。</p>
    <label className="block text-xs">已完成履约的证据（20–1000 字符）
      <textarea className="input mt-1" value={evidence} maxLength={1000}
        onChange={event => setEvidence(event.target.value)} />
    </label>
    {fields.length ? fields.map(field => (
      <label className="block text-xs" key={field.key}>{field.label}
        <input type={field.sensitive ? 'password' : 'text'} className="input mt-1"
          value={valueOf(field.key)} maxLength={2000} placeholder={field.placeholder}
          autoComplete="off" onChange={event => setValues(current => ({ ...current, [field.key]: event.target.value }))} />
      </label>
    )) : <label className="block text-xs">交付内容
      <textarea className="input mt-1" value={content} maxLength={5000} onChange={event => setContent(event.target.value)} />
    </label>}
    <label className="flex gap-2 text-xs">
      <input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
      我已核实交付，并确认扣除本单冻结积分
    </label>
    <button type="button" className="btn-primary text-xs" disabled={!confirmed || !validEvidence || !validContent}
      onClick={() => void submit()}>确认交付并扣除积分</button>
  </fieldset>
}
