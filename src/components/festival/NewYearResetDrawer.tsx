import { useState } from 'react'
import { AlertCircle, CheckCircle2, Gift, Loader2, RefreshCw } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/Dialog'
import type { NewYear2027ResetStatusResponse } from '../../api/festivalReset'
import { formatDate } from '../../utils/datetime'

interface NewYearResetDrawerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  status: NewYear2027ResetStatusResponse | null
  loading: boolean
  submitting: boolean
  polling: boolean
  errorMessage: string | null
  onRefresh: () => void
  onExecuteReset: () => Promise<void>
}

const BYTES_PER_GB = 1024 * 1024 * 1024

function formatBytesToGb(rawBytes: string | undefined): string {
  if (!rawBytes) return '0 GB'
  try {
    const num = Number(BigInt(rawBytes))
    if (!Number.isFinite(num) || num <= 0) return '0 GB'
    const gb = num / BYTES_PER_GB
    if (gb < 0.01) return '<0.01 GB'
    return `${gb.toFixed(gb >= 100 ? 0 : 1)} GB`
  } catch {
    return '0 GB'
  }
}

function usagePercent(usedRaw: string | undefined, totalRaw: string | undefined): number {
  if (!usedRaw || !totalRaw) return 0
  try {
    const used = Number(BigInt(usedRaw))
    const total = Number(BigInt(totalRaw))
    if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) return 0
    return Math.min(100, Math.max(0, (used / total) * 100))
  } catch {
    return 0
  }
}

function formatUnixDate(unixSec: number | null | undefined): string {
  if (!unixSec || !Number.isFinite(unixSec)) return '—'
  return formatDate(unixSec * 1000, { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\//g, '-')
}

/**
 * Dual-form modal (>=md centered) / bottom sheet (<md) for the Web-only
 * 2027 New Year traffic reset benefit ("战斗老母鸡套餐").
 */
export default function NewYearResetDrawer({
  open,
  onOpenChange,
  status,
  loading,
  submitting,
  polling,
  errorMessage,
  onRefresh,
  onExecuteReset,
}: NewYearResetDrawerProps) {
  const [armedConfirm, setArmedConfirm] = useState(false)

  const handleOpenChange = (next: boolean) => {
    if (!next) setArmedConfirm(false)
    onOpenChange(next)
  }

  const state = status?.state ?? 'service_unavailable'
  const sub = status?.subscription ?? null
  const grant = status?.grant ?? null
  const pct = usagePercent(sub?.usedBytes, sub?.totalBytes)
  const usedLabel = formatBytesToGb(sub?.usedBytes)
  const totalLabel = formatBytesToGb(sub?.totalBytes)

  const statusBadge = state === 'consumed'
    ? { label: '已使用', bg: 'var(--color-primary-tint)', color: 'var(--color-primary)' }
    : state === 'subscription_expired'
      ? { label: '套餐已过期', bg: 'var(--color-warning-bg)', color: 'var(--color-warning-text)' }
      : state === 'subscription_changed'
        ? { label: '状态同步中', bg: 'var(--color-warning-bg)', color: 'var(--color-warning-text)' }
        : state === 'service_unavailable'
          ? { label: '状态待刷新', bg: 'var(--color-warning-bg)', color: 'var(--color-warning-text)' }
          : state === 'expired'
            ? { label: '权益已截止', bg: 'var(--color-danger-bg)', color: 'var(--color-danger-text)' }
            : { label: '有效期内', bg: 'var(--color-success-bg)', color: 'var(--color-success-text)' }

  const canConfirm = state === 'ready' && !submitting && !polling && !loading

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        data-testid="newyear-reset-drawer"
        className="w-full max-w-md bg-[var(--color-surface)] border border-[var(--color-border)] rounded-2xl p-5 shadow-xl"
      >
        <div className="pr-8">
          <div className="flex items-center gap-2 flex-wrap">
            <DialogTitle className="text-base font-bold text-[var(--color-text)]">
              新年流量重置
            </DialogTitle>
            <span
              className="inline-flex items-center rounded-full border border-[var(--color-primary-border-subtle)] bg-[var(--color-primary-tint)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-primary)]"
            >
              仅限站内 Web
            </span>
          </div>
          <DialogDescription className="sr-only">
            2027 新年专享战斗老母鸡套餐 1 次免费流量重置权益详情与站内核销入口
          </DialogDescription>
        </div>

        <div className="mt-4 space-y-3.5">
          {/* Subscription & Live Usage Card */}
          <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-[var(--color-text)]">
                🐔 战斗老母鸡套餐
              </span>
              <span
                className="inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                style={{ backgroundColor: statusBadge.bg, color: statusBadge.color }}
              >
                {statusBadge.label}
              </span>
            </div>

            {sub && (
              <>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div>
                    <div className="text-[var(--color-text-muted)]">套餐到期日</div>
                    <div className="mt-0.5 font-semibold text-[var(--color-text)]">
                      {formatUnixDate(sub.expiresAtUnix)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[var(--color-text-muted)]">下次自动重置</div>
                    <div className="mt-0.5 font-semibold text-[var(--color-text)]">
                      {formatUnixDate(sub.nextResetAtUnix)}
                    </div>
                  </div>
                </div>

                <div className="pt-1">
                  <div className="flex items-center justify-between text-xs mb-1.5">
                    <span className="text-[var(--color-text-muted)]">本月已用流量</span>
                    <span className="font-semibold text-[var(--color-text)]" data-testid="newyear-reset-usage-text">
                      {usedLabel} / {totalLabel}
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-[var(--color-border)] overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${pct}%`,
                        backgroundColor: 'var(--color-cta)',
                      }}
                    />
                  </div>
                </div>
              </>
            )}

            {!sub && loading && (
              <div className="flex items-center gap-2 py-2 text-xs text-[var(--color-text-muted)]">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>正在获取套餐实时流量状态…</span>
              </div>
            )}
          </div>

          {/* Grant Balance & State-Aware Rules Card */}
          <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3.5 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-sm font-semibold text-[var(--color-text)]">
                <Gift className="w-4 h-4 shrink-0" style={{ color: '#A9262E' }} aria-hidden="true" />
                <span>
                  {state === 'consumed'
                    ? '新年赠送：已使用（1 / 1）'
                    : state === 'expired'
                      ? '新年赠送：已过截止时间'
                      : `新年赠送：可用 ${grant?.available ?? 1} 次`}
                </span>
              </div>
              <button
                type="button"
                onClick={onRefresh}
                disabled={loading}
                aria-label="刷新实时流量状态"
                className="inline-flex items-center gap-1 text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text)] cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>刷新</span>
              </button>
            </div>

            <p className="text-xs text-[var(--color-text-muted)]">
              有效期至 2027-02-20（含当天，北京时间）
            </p>

            {state === 'zero_usage' && (
              <p className="text-xs leading-relaxed text-[var(--color-text)] pt-1" data-testid="newyear-reset-zero-note">
                本月刚自动重置，当前已用流量为 0 GB。赠送次数已为你安全保留，用过流量后再来使用即可。
              </p>
            )}

            {state === 'ready' && (
              <p className="text-xs leading-relaxed text-[var(--color-text)] pt-1">
                重置后，本月已用流量将从 {usedLabel} 清零；套餐总额度和到期日保持不变。
              </p>
            )}

            {state === 'subscription_expired' && (
              <p className="text-xs leading-relaxed text-[var(--color-text)] pt-1" data-testid="newyear-reset-sub-expired-note">
                你的 1 次免费重置仍为你保留。请在 2027 年 2 月 20 日（含当天）前续费战斗老母鸡套餐，续费后即可继续使用。
              </p>
            )}

            {state === 'subscription_changed' && (
              <p className="text-xs leading-relaxed text-[var(--color-text)] pt-1" data-testid="newyear-reset-sub-changed-note">
                套餐正等待系统周期重置或状态同步完成，赠送次数为你安全保留。请稍后点击右上角「刷新」再查看。
              </p>
            )}

            {state === 'in_progress' && (
              <div className="flex items-center gap-2 text-xs text-[var(--color-primary)] pt-1">
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                <span>已提交重置请求，正在与节点面板同步并核验结果，请稍候…</span>
              </div>
            )}

            {state === 'consumed' && (
              <div className="flex items-center gap-2 text-xs pt-1" style={{ color: 'var(--color-points)' }}>
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>你的 2027 新年免费流量重置已完成并清零当期已用流量。</span>
              </div>
            )}

            {state === 'service_unavailable' && (
              <p className="text-xs leading-relaxed text-[var(--color-text-muted)] pt-1">
                暂时无法获取套餐实时用量，请点击右上角「刷新」重试；你的赠送次数不受影响。
              </p>
            )}

            {state !== 'consumed' && state !== 'expired' && state !== 'subscription_expired' && (
              <p className="text-[11px] leading-relaxed text-[var(--color-text-muted)] pt-1">
                套餐过期期间暂不可用；有效期内续费回原套餐，未使用的次数仍会保留。本福利不支持 QQ 机器人兑换。
              </p>
            )}
          </div>

          {errorMessage && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3 py-2.5 text-xs text-[var(--color-danger-text)]"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Action Footer */}
          <div className="pt-1 space-y-2">
            {state === 'ready' ? (
              armedConfirm ? (
                <div className="space-y-2">
                  <div className="rounded-xl border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-3 py-2 text-xs text-[var(--color-warning-text)]">
                    确认立即清零本月已用 {usedLabel} 流量并消耗本次新年赠送的 1 次重置机会？确认后不可撤销。
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      await onExecuteReset()
                      setArmedConfirm(false)
                    }}
                    disabled={!canConfirm}
                    data-testid="newyear-reset-confirm-final-btn"
                    className="w-full min-h-[44px] rounded-xl bg-[var(--color-cta)] hover:bg-[var(--color-cta-hover)] text-[var(--color-on-cta)] text-sm font-semibold transition-colors cursor-pointer disabled:opacity-50 inline-flex items-center justify-center gap-2"
                  >
                    {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>{submitting ? '正在提交重置…' : '确认立即清零流量（消耗 1 次）'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setArmedConfirm(false)}
                    disabled={submitting}
                    className="w-full min-h-[38px] rounded-xl text-xs font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text)] cursor-pointer"
                  >
                    返回上一步
                  </button>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setArmedConfirm(true)}
                    disabled={!canConfirm}
                    data-testid="newyear-reset-arm-btn"
                    className="w-full min-h-[44px] rounded-xl bg-[var(--color-cta)] hover:bg-[var(--color-cta-hover)] text-[var(--color-on-cta)] text-sm font-semibold transition-colors cursor-pointer disabled:opacity-50"
                  >
                    确认重置流量，使用 1 次
                  </button>
                  <button
                    type="button"
                    onClick={() => handleOpenChange(false)}
                    className="w-full min-h-[38px] rounded-xl text-xs font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text)] cursor-pointer"
                  >
                    暂不重置
                  </button>
                </>
              )
            ) : (
              <>
                {state === 'zero_usage' && (
                  <button
                    type="button"
                    disabled
                    data-testid="newyear-reset-disabled-btn"
                    className="w-full min-h-[44px] rounded-xl bg-[var(--color-border)] text-[var(--color-text-muted)] text-sm font-semibold cursor-not-allowed opacity-80"
                  >
                    当前暂无可重置流量
                  </button>
                )}
                {state === 'in_progress' && (
                  <button
                    type="button"
                    disabled
                    className="w-full min-h-[44px] rounded-xl bg-[var(--color-primary-tint)] text-[var(--color-primary)] text-sm font-semibold cursor-wait inline-flex items-center justify-center gap-2"
                  >
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>正在执行重置…</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleOpenChange(false)}
                  className="w-full min-h-[42px] rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-background)] text-sm font-medium text-[var(--color-text)] transition-colors cursor-pointer"
                >
                  知道了
                </button>
              </>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
