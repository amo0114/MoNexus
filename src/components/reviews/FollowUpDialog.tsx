import { useState } from 'react'
import { Loader2, ShieldAlert } from 'lucide-react'
import { createOrderReviewFollowUp, type OwnReview } from '../../api/reviews'
import {
  clampReviewCodePoints,
  countReviewCodePoints,
  getReviewErrorMessage,
  MAX_REVIEW_TEXT_LENGTH,
} from '../../domain/reviews'
import { useAppStore } from '../../stores/appStore'
import { useAuthStore } from '../../stores/authStore'
import { getAuthSessionContext, matchesAuthSessionContext } from '../../auth/sessionContext'
import { showCompletionToast } from '../../lib/completionFeedback'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/Dialog'

interface Props {
  open: boolean
  orderId: number
  onClose: () => void
  onSaved: (review: OwnReview) => void
}

export default function FollowUpDialog({ open, orderId, onClose, onSaved }: Props) {
  const showToast = useAppStore((s) => s.showToast)
  const [text, setText] = useState('')
  const [saving, setSaving] = useState(false)

  const trimmed = text.trim()
  const charCount = countReviewCodePoints(text)

  async function handleSubmit() {
    if (!trimmed) {
      showToast('请输入追评内容', 'error')
      return
    }
    if (countReviewCodePoints(trimmed) > MAX_REVIEW_TEXT_LENGTH) {
      showToast(`追评内容不能超过 ${MAX_REVIEW_TEXT_LENGTH} 字`, 'error')
      return
    }
    const owner = getAuthSessionContext(useAuthStore.getState())
    if (!owner) return
    setSaving(true)
    try {
      const saved = await createOrderReviewFollowUp(orderId, trimmed)
      if (!matchesAuthSessionContext(owner, getAuthSessionContext(useAuthStore.getState()))) return
      onSaved(saved)
      showCompletionToast('追评已发布')
    } catch (e: unknown) {
      if (matchesAuthSessionContext(owner, getAuthSessionContext(useAuthStore.getState()))) {
        showToast(getReviewErrorMessage(e, '发布追评失败'), 'error')
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !saving) onClose() }}>
      <DialogContent className="!z-[120] max-w-lg" data-testid="followup-dialog">
        <DialogTitle>发布追评</DialogTitle>
        <DialogDescription>
          追评仅可发布一次（1–500 字），不修改原星级评分，也不消耗初评修改机会。
        </DialogDescription>
        <div className="mt-4 space-y-2">
          <textarea
            className="input min-h-[112px] resize-y w-full"
            placeholder="补充使用一段时间后的真实体验与稳定性反馈..."
            value={text}
            onChange={(e) => setText(clampReviewCodePoints(e.target.value, MAX_REVIEW_TEXT_LENGTH))}
            data-testid="followup-text-input"
          />
          <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--color-text-muted)]">
            <span className="inline-flex items-center gap-1">
              <ShieldAlert className="w-3.5 h-3.5 shrink-0 text-[var(--color-warning)]" aria-hidden="true" />
              请勿粘贴卡密、密码或订阅链接等敏感内容
            </span>
            <span className="tabular-nums shrink-0">{charCount}/{MAX_REVIEW_TEXT_LENGTH}</span>
          </div>
        </div>
        <div className="mt-5 flex justify-end gap-3">
          <button type="button" onClick={onClose} disabled={saving} className="btn-secondary btn-sm px-5 py-2 text-sm">
            取消
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={saving || !trimmed}
            className="btn-primary btn-sm px-5 py-2 text-sm"
            data-testid="followup-submit"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : '发布追评'}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
