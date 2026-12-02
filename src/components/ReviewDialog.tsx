import { useRef, useState } from 'react'
import { EyeOff, Loader2, ShieldAlert } from 'lucide-react'
import { useAppStore } from '../stores/appStore'
import { createOrderReview, updateOrderReview, type OwnReview } from '../api/reviews'
import {
  clampReviewCodePoints,
  countReviewCodePoints,
  getReviewErrorMessage,
  MAX_REVIEW_TAGS,
  MAX_REVIEW_TEXT_LENGTH,
  REVIEW_RATING_LABELS,
  REVIEW_TAGS,
  type ReviewTagCode,
} from '../domain/reviews'
import StarRating from './ui/StarRating'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from './ui/Dialog'
import { showCompletionToast } from '../lib/completionFeedback'
import { useAuthStore } from '../stores/authStore'
import { getAuthSessionContext, matchesAuthSessionContext } from '../auth/sessionContext'

interface Props {
  open: boolean
  orderId: number
  mode: 'create' | 'edit'
  initial?: {
    rating: number
    comment: string | null
    isAnonymous?: boolean
    tagCodes?: ReviewTagCode[]
  }
  /** True when another tab/device published a review for this order while composing a new review. */
  externalReviewPublished?: boolean
  onClose: () => void
  onSaved: (review: OwnReview) => void
}

export default function ReviewDialog({
  open,
  orderId,
  mode,
  initial,
  externalReviewPublished = false,
  onClose,
  onSaved,
}: Props) {
  const showToast = useAppStore((s) => s.showToast)
  const [rating, setRating] = useState(initial?.rating ?? 5)
  const [comment, setComment] = useState(initial?.comment ?? '')
  const [tagCodes, setTagCodes] = useState<ReviewTagCode[]>(() => initial?.tagCodes ? [...initial.tagCodes] : [])
  const [initiallyAnonymous] = useState(() => initial?.isAnonymous === true)
  const [isAnonymous, setIsAnonymous] = useState(initiallyAnonymous)
  const [saving, setSaving] = useState(false)
  const submittingRef = useRef(false)

  const charCount = countReviewCodePoints(comment)
  const createBlockedByExisting = mode === 'create' && externalReviewPublished

  function toggleTag(code: ReviewTagCode) {
    setTagCodes((prev) => {
      if (prev.includes(code)) return prev.filter((item) => item !== code)
      if (prev.length >= MAX_REVIEW_TAGS) {
        showToast(`最多选择 ${MAX_REVIEW_TAGS} 个体验标签`, 'info')
        return prev
      }
      return [...prev, code]
    })
  }

  async function handleSubmit() {
    if (submittingRef.current) return
    if (createBlockedByExisting) {
      showToast('该订单已在其他页面发布评价，请复制草稿后关闭并按需进入修改评价', 'info')
      return
    }
    const trimmed = comment.trim()
    if (countReviewCodePoints(trimmed) > MAX_REVIEW_TEXT_LENGTH) {
      showToast(`评价内容不能超过 ${MAX_REVIEW_TEXT_LENGTH} 字`, 'error')
      return
    }
    const owner = getAuthSessionContext(useAuthStore.getState())
    if (!owner) return
    submittingRef.current = true
    setSaving(true)
    try {
      const body = {
        rating,
        comment: trimmed || undefined,
        tagCodes,
        ...(mode === 'create'
          ? { isAnonymous }
          : initiallyAnonymous
            ? {}
            : isAnonymous
              ? { isAnonymous: true }
              : {}),
      }
      const saved = mode === 'create'
        ? await createOrderReview(orderId, body)
        : await updateOrderReview(orderId, body)
      if (!matchesAuthSessionContext(owner, getAuthSessionContext(useAuthStore.getState()))) return
      onSaved(saved)
      showCompletionToast(mode === 'create' ? '评价已提交' : '评价已修改')
    } catch (e: unknown) {
      if (matchesAuthSessionContext(owner, getAuthSessionContext(useAuthStore.getState()))) {
        showToast(getReviewErrorMessage(e, '操作失败'), 'error')
      }
    } finally {
      submittingRef.current = false
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !saving && !submittingRef.current) onClose() }}>
      <DialogContent className="!z-[120] max-w-lg" data-testid="review-dialog">
        <DialogTitle>{mode === 'create' ? '评价商品' : '修改评价'}</DialogTitle>
        <DialogDescription>
          {mode === 'edit' ? '修改机会仅一次，提交后不可再改。' : '评分必填，体验标签与评价内容可选（500 字内）。'}
        </DialogDescription>

        <div className="mt-4 space-y-4">
          {createBlockedByExisting && (
            <div
              role="alert"
              data-testid="review-conflict-banner"
              className="rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--color-danger-text)]"
            >
              该订单已在其他页面发布评价。为避免覆盖已有评价并消耗唯一一次修改机会，当前首评草稿已保留但不可直接提交；请复制草稿后关闭弹窗，再按需显式点击「修改评价」。
            </div>
          )}

          <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] px-3.5 py-2.5">
            <StarRating value={rating} onChange={setRating} size="md" />
            <span className="text-xs font-semibold text-[var(--color-primary)]" data-testid="review-rating-label">
              {rating} 星 · {REVIEW_RATING_LABELS[rating]}
            </span>
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-semibold text-[var(--color-text)]">体验标签（可选）</span>
              <span className="tabular-nums text-[var(--color-text-muted)]">
                已选 {tagCodes.length}/{MAX_REVIEW_TAGS}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="体验标签">
              {REVIEW_TAGS.map((tag) => {
                const selected = tagCodes.includes(tag.code)
                const isNegative = tag.polarity === 'negative'
                return (
                  <button
                    key={tag.code}
                    type="button"
                    aria-pressed={selected}
                    data-testid={`review-tag-${tag.code}`}
                    onClick={() => toggleTag(tag.code)}
                    className={`rounded-full border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                      selected
                        ? isNegative
                          ? 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] font-semibold'
                          : 'border-[var(--color-primary)] bg-[var(--color-primary-tint-strong)] text-[var(--color-primary)] font-semibold'
                        : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-muted)] hover:border-[var(--color-primary-border-subtle)] hover:text-[var(--color-text)]'
                    }`}
                  >
                    {tag.label}
                  </button>
                )
              })}
            </div>
          </div>

          <div>
            <textarea
              className="input min-h-[96px] resize-y w-full"
              placeholder="说说你的使用体验、交付速度或稳定性（可选）..."
              value={comment}
              onChange={(e) => setComment(clampReviewCodePoints(e.target.value, MAX_REVIEW_TEXT_LENGTH))}
              data-testid="review-comment-input"
            />
            <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-[var(--color-text-muted)]">
              <span className="inline-flex items-center gap-1">
                <ShieldAlert className="w-3.5 h-3.5 shrink-0 text-[var(--color-warning)]" aria-hidden="true" />
                请勿填写卡密、密码、密钥或订阅链接等敏感交付内容
              </span>
              <span className="tabular-nums shrink-0">{charCount}/{MAX_REVIEW_TEXT_LENGTH}</span>
            </div>
          </div>

          <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] px-3.5 py-2.5">
            {mode === 'edit' && initiallyAnonymous ? (
              <div className="flex items-center gap-2 text-xs text-[var(--color-text-muted)]" data-testid="review-anonymous-locked">
                <EyeOff className="w-4 h-4 shrink-0 text-[var(--color-primary)]" aria-hidden="true" />
                <span>已匿名发布（匿名后不可恢复实名展示）</span>
              </div>
            ) : (
              <label className="flex items-start gap-2.5 text-xs text-[var(--color-text)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={isAnonymous}
                  onChange={(e) => setIsAnonymous(e.target.checked)}
                  data-testid="review-anonymous-toggle"
                  className="mt-0.5 h-4 w-4 rounded border-[var(--color-border)] accent-[var(--color-primary)] cursor-pointer"
                />
                <span>
                  <span className="font-semibold">匿名评价</span>
                  <span className="block text-[11px] text-[var(--color-text-muted)] mt-0.5">
                    {mode === 'edit'
                      ? '隐藏昵称、规格与交付天数；切换为匿名后不可恢复实名。'
                      : '对外展示为「匿名用户」，隐藏昵称、规格与交付天数，提交后不可取消匿名。'}
                  </span>
                </span>
              </label>
            )}
          </div>
        </div>

        <div className="mt-5 flex justify-end gap-3">
          <button type="button" onClick={onClose} disabled={saving} className="btn-secondary btn-sm px-5 py-2 text-sm">
            取消
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={saving || createBlockedByExisting}
            className="btn-primary btn-sm px-5 py-2 text-sm disabled:opacity-50"
            data-testid="review-submit"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : '提交'}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
