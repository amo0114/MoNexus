import { useState } from 'react'
import { AlertTriangle, Flag, Loader2 } from 'lucide-react'
import { reportReview } from '../../api/reviews'
import {
  clampReviewCodePoints,
  countReviewCodePoints,
  getReviewErrorMessage,
  MAX_REVIEW_NOTE_LENGTH,
  REVIEW_REPORT_REASONS,
  REVIEW_TARGET_LABELS,
  type ReviewReportReason,
  type ReviewTarget,
} from '../../domain/reviews'
import { useAppStore } from '../../stores/appStore'
import { useAuthStore } from '../../stores/authStore'
import { getAuthSessionContext, matchesAuthSessionContext } from '../../auth/sessionContext'
import { showCompletionToast } from '../../lib/completionFeedback'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/Dialog'

interface Props {
  open: boolean
  reviewId: number
  target: ReviewTarget
  contentVersion: number
  onClose: () => void
  onReported?: () => void
}

export default function ReportReviewDialog({
  open,
  reviewId,
  target,
  contentVersion,
  onClose,
  onReported,
}: Props) {
  const showToast = useAppStore((s) => s.showToast)
  const [reasonCode, setReasonCode] = useState<ReviewReportReason>('secret_or_privacy')
  const [note, setNote] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const charCount = countReviewCodePoints(note)

  async function handleSubmit() {
    const trimmedNote = note.trim()
    if (countReviewCodePoints(trimmedNote) > MAX_REVIEW_NOTE_LENGTH) {
      showToast(`补充说明不能超过 ${MAX_REVIEW_NOTE_LENGTH} 字`, 'error')
      return
    }
    const owner = getAuthSessionContext(useAuthStore.getState())
    if (!owner) return
    setSubmitting(true)
    try {
      const result = await reportReview(reviewId, {
        target,
        contentVersion,
        reasonCode,
        ...(trimmedNote ? { note: trimmedNote } : {}),
      })
      if (!matchesAuthSessionContext(owner, getAuthSessionContext(useAuthStore.getState()))) return
      if (result.duplicate) {
        const duplicateMessage =
          result.status === 'actioned'
            ? '你已举报过该版本内容，平台已完成处置'
            : result.status === 'dismissed'
              ? '你已举报过该版本内容，该举报此前已办结'
              : '你已举报过该版本内容，平台正在处理'
        showToast(duplicateMessage, 'info')
      } else {
        showCompletionToast('举报已提交，感谢你的反馈')
      }
      onReported?.()
      onClose()
    } catch (e: unknown) {
      if (matchesAuthSessionContext(owner, getAuthSessionContext(useAuthStore.getState()))) {
        showToast(getReviewErrorMessage(e, '提交举报失败'), 'error')
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !submitting) onClose() }}>
      <DialogContent className="!z-[120] max-w-md" data-testid="report-review-dialog">
        <DialogTitle className="flex items-center gap-2">
          <Flag className="w-4 h-4 text-[var(--color-danger)]" aria-hidden="true" />
          举报{REVIEW_TARGET_LABELS[target]}
        </DialogTitle>
        <DialogDescription>
          请选择最符合的举报原因，平台将依据社区规范尽快核实处理。
        </DialogDescription>

        <div className="mt-4 space-y-2.5" role="radiogroup" aria-label="举报原因">
          {REVIEW_REPORT_REASONS.map((reason) => {
            const active = reasonCode === reason.code
            return (
              <label
                key={reason.code}
                className={`flex items-start gap-2.5 rounded-xl border p-3 cursor-pointer transition-colors ${
                  active
                    ? reason.urgent
                      ? 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)]'
                      : 'border-[var(--color-primary)] bg-[var(--color-primary-tint)]'
                    : 'border-[var(--color-border)] bg-[var(--color-surface)] hover:border-[var(--color-primary-border-subtle)]'
                }`}
              >
                <input
                  type="radio"
                  name="review-report-reason"
                  value={reason.code}
                  checked={active}
                  onChange={() => setReasonCode(reason.code)}
                  data-testid={`report-reason-${reason.code}`}
                  className="mt-0.5 accent-[var(--color-primary)]"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--color-text)]">
                    {reason.urgent && <AlertTriangle className="w-3.5 h-3.5 text-[var(--color-danger)] shrink-0" aria-hidden="true" />}
                    <span>{reason.label}</span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-[var(--color-text-muted)]">{reason.hint}</p>
                </div>
              </label>
            )
          })}
        </div>

        <div className="mt-4">
          <textarea
            className="input min-h-[76px] resize-y w-full text-xs"
            placeholder="补充说明（可选，最多 200 字，请勿复制粘贴卡密或隐私原文）..."
            value={note}
            onChange={(e) => setNote(clampReviewCodePoints(e.target.value, MAX_REVIEW_NOTE_LENGTH))}
            data-testid="report-note-input"
          />
          <div className="mt-1 text-right text-[11px] tabular-nums text-[var(--color-text-muted)]">
            {charCount}/{MAX_REVIEW_NOTE_LENGTH}
          </div>
        </div>

        <div className="mt-5 flex justify-end gap-3">
          <button type="button" onClick={onClose} disabled={submitting} className="btn-secondary btn-sm px-4 py-2 text-xs">
            取消
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={submitting}
            className="btn-primary btn-sm px-4 py-2 text-xs"
            data-testid="report-submit"
          >
            {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : '提交举报'}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
