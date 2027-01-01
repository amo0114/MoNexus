import { useCallback, useEffect, useState } from 'react'
import { Bot, Link2Off } from 'lucide-react'
import api from '../api/client'
import { useAppStore } from '../stores/appStore'
import { getApiErrorMessage } from '../api/error'

/**
 * SPEC-CHAT-BOT-001 — QQ 机器人绑定状态卡片。
 *
 * 注意这里**不提供「生成绑定码」按钮**。绑定主路径在 QQ 群内完成：
 * `/绑定 <注册邮箱>` → 收邮箱验证码 → `/确认 <码>`。要求用户先打开网站
 * 再抄码，等于用「来网站」解决「不来网站」的问题，属于循环依赖。
 *
 * 本卡片只承担两件事：
 * 1. 展示是否已绑定（很多用户不记得自己绑过没有）
 * 2. 提供解绑入口
 */

interface PlatformBinding {
  bound: boolean
  platform: string | null
  platformId: string | null
  boundAt: string | null
}

interface BindStatus extends PlatformBinding {
  bindings?: {
    qq: PlatformBinding
    telegram: PlatformBinding
  }
}

export default function ChatBindCard() {
  const showToast = useAppStore((s) => s.showToast)
  const [status, setStatus] = useState<BindStatus | null>(null)
  const [busyPlatform, setBusyPlatform] = useState<string | null>(null)

  const loadStatus = useCallback(() => {
    api
      .get('/points/chat-bind/status')
      .then(({ data }) => setStatus(data))
      .catch(() => setStatus({ bound: false, platform: null, platformId: null, boundAt: null }))
  }, [])

  useEffect(() => {
    loadStatus()
  }, [loadStatus])

  const qqBinding: PlatformBinding = status?.bindings?.qq ?? {
    bound: Boolean(status?.bound),
    platform: status?.platform ?? 'qq',
    platformId: status?.platformId ?? null,
    boundAt: status?.boundAt ?? null,
  }
  const tgBinding: PlatformBinding = status?.bindings?.telegram ?? {
    bound: false,
    platform: 'telegram',
    platformId: null,
    boundAt: null,
  }

  async function handleUnbind(platform: 'qq' | 'telegram') {
    const label = platform === 'telegram' ? 'Telegram' : 'QQ'
    const tip = platform === 'telegram'
      ? '解绑后将无法在 Telegram 机器人签到与存片（你的 Emby 账号与云盘文件不受影响），确定解绑？'
      : '解绑后将无法在 QQ 侧签到与查询，确定解绑？'
    if (!window.confirm(tip)) return
    setBusyPlatform(platform)
    try {
      await api.delete(`/points/chat-bind?platform=${platform}`)
      showToast(`已解除 ${label} 绑定`)
      loadStatus()
    } catch (err) {
      showToast(getApiErrorMessage(err, '解绑失败'), 'error')
    } finally {
      setBusyPlatform(null)
    }
  }

  return (
    <div
      className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 space-y-4"
      data-testid="chat-bind-card"
    >
      <div className="flex items-start gap-3">
        <div className="shrink-0 w-9 h-9 rounded-lg bg-[var(--color-primary-tint)] flex items-center justify-center">
          <Bot className="w-5 h-5 text-[var(--color-primary)]" />
        </div>
        <div className="min-w-0 flex-1">
          <h4 className="font-sans font-bold text-[var(--color-text)] text-sm sm:text-base">
            机器人账号绑定（QQ / Telegram）
          </h4>
          <p className="text-xs text-[var(--color-text-muted)] mt-0.5 leading-relaxed">
            支持同时绑定 QQ 签到机器人与 Telegram 媒体存片助手，随时自助解绑。
          </p>
        </div>
      </div>

      {/* QQ 绑定 */}
      <div className="space-y-2">
        <div className="text-xs font-semibold text-[var(--color-text)]">QQ 机器人</div>
        {qqBinding.bound ? (
          <>
            <div className="flex items-center justify-between rounded-lg bg-[var(--color-background)] px-3 py-2 text-xs">
              <span className="text-[var(--color-text-muted)]">已绑定 QQ</span>
              <span className="font-mono font-bold text-[var(--color-text)]">
                {qqBinding.platformId}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleUnbind('qq')}
              disabled={busyPlatform !== null}
              data-testid="chat-bind-unbind"
              className="max-md:min-h-10 w-full inline-flex items-center justify-center gap-1.5 btn-secondary px-3 py-1.5 text-xs disabled:opacity-60"
            >
              <Link2Off className="w-3.5 h-3.5" />
              {busyPlatform === 'qq' ? '处理中…' : '解除 QQ 绑定'}
            </button>
          </>
        ) : (
          <div className="rounded-lg border border-dashed border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2 text-xs flex items-center justify-between gap-2">
            <span className="text-[11px] text-[var(--color-text-muted)] shrink-0">群内命令:</span>
            <code className="font-mono text-xs text-[var(--color-text)] truncate">
              /绑定 邮箱 → /确认 验证码
            </code>
          </div>
        )}
      </div>

      {/* Telegram 绑定 */}
      <div className="space-y-2 pt-2 border-t border-[var(--color-border)]">
        <div className="text-xs font-semibold text-[var(--color-text)]">Telegram 媒体助手</div>
        {tgBinding.bound ? (
          <>
            <div className="flex items-center justify-between rounded-lg bg-[var(--color-background)] px-3 py-2 text-xs">
              <span className="text-[var(--color-text-muted)]">已绑定 Telegram ID</span>
              <span className="font-mono font-bold text-[var(--color-text)]">
                {tgBinding.platformId}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleUnbind('telegram')}
              disabled={busyPlatform !== null}
              data-testid="chat-bind-unbind-telegram"
              className="max-md:min-h-10 w-full inline-flex items-center justify-center gap-1.5 btn-secondary px-3 py-1.5 text-xs disabled:opacity-60"
            >
              <Link2Off className="w-3.5 h-3.5" />
              {busyPlatform === 'telegram' ? '处理中…' : '解除 Telegram 绑定'}
            </button>
          </>
        ) : (
          <div className="rounded-lg border border-dashed border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2 text-xs text-[var(--color-text-muted)]">
            在 Telegram 私聊媒体机器人，点「🔗 绑定 MoNexus 账号」输入注册邮箱与验证码即可完成绑定。
          </div>
        )}
      </div>

      <div className="flex justify-end">
        <button
          type="button"
          onClick={loadStatus}
          data-testid="chat-bind-refresh"
          className="max-md:min-h-10 px-2 text-xs font-semibold text-[var(--color-primary)] hover:underline shrink-0 cursor-pointer"
        >
          刷新绑定状态
        </button>
      </div>
    </div>
  )
}
