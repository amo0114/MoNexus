import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Copy, ExternalLink, Film, KeyRound, RefreshCw, ShieldAlert } from 'lucide-react'
import { getMediaMe, setMediaEmbyPassword, type MediaMeResponse } from '../api/mediaPass'
import { getApiErrorMessage } from '../api/error'
import { useAppStore } from '../stores/appStore'
import { formatDateTime } from '../utils/datetime'

const GIB = 1024 ** 3

function fmtGiB(bytesStr: string | null | undefined): string {
  if (!bytesStr) return '0 GB'
  const n = Number(bytesStr)
  if (!Number.isFinite(n) || n <= 0) return '0 GB'
  const gib = n / GIB
  return gib >= 100 ? `${Math.round(gib)} GB` : `${gib.toFixed(1)} GB`
}

const STATE_LABELS: Record<string, { text: string; tone: string }> = {
  active: { text: '有效', tone: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' },
  expiring_soon: { text: '即将到期', tone: 'bg-amber-500/15 text-amber-600 dark:text-amber-400' },
  grace_expired: { text: '已到期（14天保留宽限中）', tone: 'bg-rose-500/15 text-rose-600 dark:text-rose-400' },
  pending_purge: { text: '待清理保留期', tone: 'bg-rose-500/15 text-rose-600 dark:text-rose-400' },
  purging: { text: '清理锁定中', tone: 'bg-rose-500/15 text-rose-600 dark:text-rose-400' },
  purged: { text: '已清理', tone: 'bg-zinc-500/15 text-zinc-500' },
  inactive: { text: '未开通', tone: 'bg-zinc-500/15 text-zinc-500' },
}

export default function MediaPassCard() {
  const navigate = useNavigate()
  const showToast = useAppStore(s => s.showToast)
  const [data, setData] = useState<MediaMeResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [pwOpen, setPwOpen] = useState(false)
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const load = useCallback(() => {
    setLoading(true)
    getMediaMe()
      .then(res => setData(res))
      .catch(() => setData(null))
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => {
    load()
  }, [load])

  if (loading && !data) {
    return (
      <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 text-xs text-[var(--color-text-muted)]">
        正在加载我的媒体服务…
      </div>
    )
  }
  if (!data || (!data.configured && !data.pass.hasPass)) {
    return null
  }

  const provState = data.pass.provisioningState ?? 'ready'
  const isReady = provState === 'ready'
  const isAllowed = Boolean(data.pass.allowed)
  const badge =
    !isAllowed
      ? STATE_LABELS[data.pass.lifecycleState] ?? STATE_LABELS.inactive
      : provState === 'awaiting_username'
        ? { text: '待设置 Emby 用户名', tone: 'bg-amber-500/15 text-amber-600 dark:text-amber-400' }
        : provState === 'provisioning' || provState === 'retrying'
          ? { text: '开通准备中', tone: 'bg-amber-500/15 text-amber-600 dark:text-amber-400' }
          : provState === 'needs_manual'
            ? { text: '开通异常（处理中）', tone: 'bg-rose-500/15 text-rose-600 dark:text-rose-400' }
            : STATE_LABELS[data.pass.lifecycleState] ?? STATE_LABELS.inactive
  const displayUsername = data.principal.embyUsername ?? data.pass.embyUsername ?? null
  const passOffer = data.shopOffers.find(o => o.sku?.startsWith('media_pass_')) ?? data.shopOffers[0]
  const quotaOffer = data.shopOffers.find(o => o.sku?.startsWith('media_quota_'))
  const usedNum = Number(data.principal.usedBytes ?? '0')
  const quotaNum = Math.max(1, Number(data.pass.effectiveQuotaBytes || '1'))
  const usagePct = Math.min(100, Math.round((usedNum / quotaNum) * 100))

  function copyText(val: string, label: string) {
    navigator.clipboard?.writeText(val).then(
      () => showToast(`已复制${label}`),
      () => showToast('复制失败，请手动选中复制', 'error'),
    )
  }

  function closePasswordForm() {
    setPwOpen(false)
    setCurrentPassword('')
    setNewPassword('')
    setConfirmPassword('')
  }

  async function handlePasswordSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (newPassword.length < 8 || newPassword.length > 64) {
      showToast('Emby 密码长度需在 8–64 位之间', 'error')
      return
    }
    if (newPassword !== confirmPassword) {
      showToast('两次输入的新 Emby 密码不一致', 'error')
      return
    }
    if (newPassword === currentPassword) {
      showToast('Emby 密码不能与 MoNexus 登录密码相同', 'error')
      return
    }
    setSubmitting(true)
    try {
      const reply = await setMediaEmbyPassword({ currentPassword, newPassword })
      showToast(
        reply.sessionsRevoked === false
          ? 'Emby 密码已更新，部分旧设备注销待生效，请用新密码重新登录'
          : 'Emby 密码已更新，旧设备需使用新密码重新登录',
      )
      closePasswordForm()
      load()
    } catch (err) {
      showToast(getApiErrorMessage(err, '设置 Emby 密码失败'), 'error')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      id="media"
      data-testid="media-pass-card"
      className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="shrink-0 w-9 h-9 rounded-lg bg-[var(--color-primary-tint)] flex items-center justify-center">
            <Film className="w-5 h-5 text-[var(--color-primary)]" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h4 className="font-sans font-bold text-[var(--color-text)] text-sm sm:text-base">
                我的媒体服务（Emby / 云盘）
              </h4>
              <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${badge.tone}`}>
                {badge.text}
              </span>
            </div>
            <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
              Emby 账号与私人片库绑定至当前 MoNexus 账号，换绑 Telegram 不丢数据。
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={load}
          title="刷新状态"
          className="p-1.5 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-background)] cursor-pointer"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {data.pass.hasPass ? (
        <div className="space-y-3 text-xs">
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="rounded-lg bg-[var(--color-background)] px-3 py-2 flex items-center justify-between gap-2">
              <span className="text-[var(--color-text-muted)] shrink-0">Emby 地址</span>
              <button
                type="button"
                onClick={() => copyText(data.embyPublicUrl, 'Emby 地址')}
                className="inline-flex items-center gap-1 font-mono text-[var(--color-text)] hover:text-[var(--color-primary)] truncate cursor-pointer"
              >
                <span className="truncate">{data.embyPublicUrl}</span>
                <Copy className="w-3 h-3 shrink-0" />
              </button>
            </div>
            <div className="rounded-lg bg-[var(--color-background)] px-3 py-2 flex items-center justify-between gap-2">
              <span className="text-[var(--color-text-muted)] shrink-0">Emby 账号</span>
              {displayUsername ? (
                <button
                  type="button"
                  onClick={() => copyText(displayUsername, 'Emby 用户名')}
                  className="inline-flex items-center gap-1 font-mono font-bold text-[var(--color-text)] hover:text-[var(--color-primary)] cursor-pointer"
                >
                  <span>{displayUsername}</span>
                  <Copy className="w-3 h-3 shrink-0" />
                </button>
              ) : !isAllowed ? (
                <span className="text-[var(--color-text-muted)]">通行证已到期，请续费后使用</span>
              ) : provState === 'awaiting_username' ? (
                <span className="text-amber-600 dark:text-amber-400">请在 TG 机器人选择用户名</span>
              ) : provState === 'needs_manual' ? (
                <span className="text-rose-600 dark:text-rose-400">开通异常，管理员处理中</span>
              ) : isReady ? (
                <span className="text-[var(--color-text-muted)]">暂时无法获取服务状态</span>
              ) : (
                <span className="text-[var(--color-text-muted)]">开通准备中</span>
              )}
            </div>
            <div className="rounded-lg bg-[var(--color-background)] px-3 py-2 flex items-center justify-between gap-2">
              <span className="text-[var(--color-text-muted)]">到期时间</span>
              <span className="font-mono text-[var(--color-text)]">
                {data.pass.expiresAt ? formatDateTime(data.pass.expiresAt) : '—'}
              </span>
            </div>
            <div className="rounded-lg bg-[var(--color-background)] px-3 py-2 flex items-center justify-between gap-2">
              <span className="text-[var(--color-text-muted)]">Telegram 存片助手</span>
              <span className="font-medium text-[var(--color-text)]">
                {data.telegramBound ? `已绑定 (${data.telegramId})` : '未绑定'}
              </span>
            </div>
          </div>

          <div className="rounded-lg bg-[var(--color-background)] px-3 py-2.5 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[var(--color-text-muted)]">云盘空间</span>
              <span className="font-mono text-[var(--color-text)]">
                {data.principal.available
                  ? `${fmtGiB(data.principal.usedBytes)} / ${fmtGiB(data.pass.effectiveQuotaBytes)} (${usagePct}%)`
                  : `配额 ${fmtGiB(data.pass.effectiveQuotaBytes)}`}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-[var(--color-border)] overflow-hidden">
              <div
                className={`h-full rounded-full ${usagePct >= 95 ? 'bg-rose-500' : 'bg-[var(--color-primary)]'}`}
                style={{ width: `${data.principal.available ? usagePct : 0}%` }}
              />
            </div>
            {data.pass.activeQuotaPacks.length > 0 && (
              <p className="text-[11px] text-[var(--color-text-muted)]">
                含 {data.pass.activeQuotaPacks.length} 个独立扩容包（最近到期：{data.pass.activeQuotaPacks[0].endsAt ? formatDateTime(data.pass.activeQuotaPacks[0].endsAt) : '—'}）
              </p>
            )}
          </div>

          {!data.pass.allowed && data.pass.graceUntil && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 flex items-start gap-2 text-rose-600 dark:text-rose-400">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                通行证已到期，Emby 登录与新增存片已暂停；云盘文件将保留至{' '}
                <b>{formatDateTime(data.pass.graceUntil)}</b>，续费后立即自动恢复。
              </span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {data.pass.allowed && isReady && (
              <button
                type="button"
                onClick={() => (pwOpen ? closePasswordForm() : setPwOpen(true))}
                data-testid="media-pass-password-toggle"
                className="btn-secondary text-xs px-3 py-1.5 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5" />
                {pwOpen ? '收起改密' : '设置 / 重置 Emby 密码'}
              </button>
            )}
            {passOffer && (
              <button
                type="button"
                onClick={() => navigate(`/product/${passOffer.productId}?offerId=${passOffer.offerId}`)}
                className="btn-primary text-xs px-3 py-1.5 inline-flex items-center gap-1.5 cursor-pointer"
              >
                续费通行证
              </button>
            )}
            {data.pass.allowed && isReady && quotaOffer && (
              <button
                type="button"
                onClick={() => navigate(`/product/${quotaOffer.productId}?offerId=${quotaOffer.offerId}`)}
                className="btn-secondary text-xs px-3 py-1.5 inline-flex items-center gap-1.5 cursor-pointer"
              >
                云盘扩容 (+500 GB)
              </button>
            )}
            <a
              href={`https://t.me/${data.tgBotUsername.replace(/^@/, '')}`}
              target="_blank"
              rel="noreferrer"
              className="btn-secondary text-xs px-3 py-1.5 inline-flex items-center gap-1"
            >
              打开 TG 存片助手
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>

          {pwOpen && (
            <form
              onSubmit={e => void handlePasswordSubmit(e)}
              className="rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] p-3 space-y-2.5"
            >
              <p className="text-[11px] text-[var(--color-text-muted)]">
                为保护安全，Emby 独立密码不会保存在数据库或订单详情中，且不可与 MoNexus 登录密码相同。
              </p>
              <input
                type="password"
                value={currentPassword}
                onChange={e => setCurrentPassword(e.target.value)}
                placeholder="当前 MoNexus 登录密码"
                required
                autoComplete="current-password"
                className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-xs text-[var(--color-text)]"
              />
              <input
                type="password"
                value={newPassword}
                onChange={e => setNewPassword(e.target.value)}
                placeholder="新 Emby 密码（8–64 位，勿与登录密码相同）"
                required
                minLength={8}
                maxLength={64}
                autoComplete="new-password"
                className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-xs text-[var(--color-text)]"
              />
              <input
                type="password"
                value={confirmPassword}
                onChange={e => setConfirmPassword(e.target.value)}
                placeholder="再次输入新 Emby 密码"
                required
                minLength={8}
                maxLength={64}
                autoComplete="new-password"
                className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-xs text-[var(--color-text)]"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={closePasswordForm}
                  className="btn-secondary text-xs px-3 py-1.5 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="btn-primary text-xs px-3 py-1.5 cursor-pointer disabled:opacity-60"
                >
                  {submitting ? '提交中…' : '确认更新 Emby 密码'}
                </button>
              </div>
            </form>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-[var(--color-background)] px-3 py-2.5 text-xs">
          <span className="text-[var(--color-text-muted)]">
            尚未开通媒体通行证；兑换后即可自动获得 Emby 账号与 500 GB 私人云盘空间。
          </span>
          {passOffer && (
            <button
              type="button"
              onClick={() => navigate(`/product/${passOffer.productId}?offerId=${passOffer.offerId}`)}
              className="btn-primary text-xs px-3 py-1.5 shrink-0 cursor-pointer"
            >
              前往开通
            </button>
          )}
        </div>
      )}
    </div>
  )
}
