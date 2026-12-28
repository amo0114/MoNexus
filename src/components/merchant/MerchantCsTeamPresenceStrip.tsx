import { AlertTriangle, MonitorSmartphone, Radio, WifiOff } from 'lucide-react'
import { CHAT_MUTED_TEXT_CLASS } from '../support/chatStyles'
import type {
  CsPresenceState,
  MerchantShopPresenceView,
  ShopCsStatusValue,
} from '../../types/support'

export const CS_PRESENCE_STATE_LABELS: Record<CsPresenceState, string> = {
  online: '在线接待',
  away: '值班中（离线）',
  paused: '暂离挂起（在线）',
  standby: '工作台在线（未开接待）',
  offline: '离线',
  unknown: '在线状态未知',
}

export const CS_PRESENCE_STATE_TONES: Record<CsPresenceState, string> = {
  online:
    'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[color-mix(in_srgb,var(--color-success)_30%,transparent)]',
  away:
    'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)]',
  paused:
    'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)]',
  standby:
    'bg-[color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))] text-[var(--color-chat-action)] border-[color-mix(in_srgb,var(--color-primary)_28%,transparent)]',
  offline:
    'bg-[var(--color-surface)] text-[var(--color-chat-muted)] border-[var(--color-border)]',
  unknown:
    'bg-[var(--color-surface)] text-[var(--color-chat-muted)] border-[var(--color-border)]',
}

const PRESENCE_DOT_TONES: Record<CsPresenceState, string> = {
  online: 'bg-[var(--color-success)]',
  away: 'bg-[var(--color-warning)]',
  paused: 'bg-[var(--color-warning)]',
  standby: 'bg-[var(--color-primary)]',
  offline: 'bg-[var(--color-text-muted)]',
  unknown: 'bg-[var(--color-text-muted)]',
}

const SHOP_STATUS_LABELS: Record<ShopCsStatusValue, string> = {
  human_online: '人工在线',
  human_away: '人工暂离',
  human_offline: '人工未在线',
  unknown: '在线状态暂不可用',
}

const SHOP_STATUS_TONES: Record<ShopCsStatusValue, string> = {
  human_online:
    'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[color-mix(in_srgb,var(--color-success)_30%,transparent)]',
  human_away:
    'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)]',
  human_offline:
    'bg-[var(--color-surface)] text-[var(--color-chat-muted)] border-[var(--color-border)]',
  unknown:
    'bg-[var(--color-surface)] text-[var(--color-chat-muted)] border-[var(--color-border)]',
}

export function MerchantMemberPresenceBadge({
  presenceState,
  activeLeaseCount,
  showLeaseCount = false,
  className = '',
  testId,
}: {
  presenceState?: CsPresenceState | null
  activeLeaseCount?: number | null
  showLeaseCount?: boolean
  className?: string
  testId?: string
}) {
  if (!presenceState) return null
  const label = CS_PRESENCE_STATE_LABELS[presenceState]
  const leaseSuffix =
    showLeaseCount && typeof activeLeaseCount === 'number' && activeLeaseCount > 1
      ? ` · ${activeLeaseCount} 端`
      : ''

  return (
    <span
      data-testid={testId}
      data-presence-state={presenceState}
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${CS_PRESENCE_STATE_TONES[presenceState]} ${className}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${PRESENCE_DOT_TONES[presenceState]}`} aria-hidden="true" />
      <span>{label}{leaseSuffix}</span>
    </span>
  )
}

export interface MerchantCsTeamPresenceStripProps {
  shopPresence: MerchantShopPresenceView | null
  rateLimited?: boolean
  networkError?: boolean
}

export default function MerchantCsTeamPresenceStrip({
  shopPresence,
  rateLimited = false,
  networkError = false,
}: MerchantCsTeamPresenceStripProps) {
  if (!shopPresence && !rateLimited && !networkError) {
    return null
  }

  return (
    <div
      className="min-w-0 overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs flex flex-col gap-1"
      data-testid="merchant-cs-team-presence-strip"
      data-presence-mode={shopPresence?.presenceMode ?? 'unavailable'}
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 font-semibold text-[var(--color-text)]">
            <Radio className="w-3.5 h-3.5 text-[var(--color-chat-action)]" aria-hidden="true" />
            店铺实时在线状态：
          </span>
          {shopPresence && (
            <span
              className={`inline-flex items-center rounded-full border px-2 py-0.5 font-semibold ${SHOP_STATUS_TONES[shopPresence.shopStatus]}`}
              data-testid="merchant-cs-shop-status-badge"
              data-shop-status={shopPresence.shopStatus}
            >
              {SHOP_STATUS_LABELS[shopPresence.shopStatus]}
            </span>
          )}
          {shopPresence?.presenceMode === 'redis' && (
            <span className={CHAT_MUTED_TEXT_CLASS} data-testid="merchant-cs-presence-summary">
              在线接待 {shopPresence.summary.onlineActiveCount ?? 0} 人 · 暂离挂起 {shopPresence.summary.onlinePausedCount ?? 0} 人 · 已连线 {shopPresence.summary.connectedCount ?? 0}/{shopPresence.summary.totalMembers} 人
              {(shopPresence.summary.disconnectedActiveCount ?? 0) > 0 && (
                <> · 值班中（离线） {shopPresence.summary.disconnectedActiveCount} 人</>
              )}
            </span>
          )}
          {shopPresence?.presenceMode === 'redis' && (shopPresence.self.activeLeaseCount ?? 0) > 0 && (
            <span
              className={`inline-flex items-center gap-1 ${CHAT_MUTED_TEXT_CLASS}`}
              data-testid="merchant-cs-self-lease-count"
            >
              <MonitorSmartphone className="w-3.5 h-3.5" aria-hidden="true" />
              本人在线设备 {shopPresence.self.activeLeaseCount} 端
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {shopPresence?.presenceMode === 'disabled' && (
            <span
              className={`inline-flex items-center gap-1 ${CHAT_MUTED_TEXT_CLASS}`}
              data-testid="merchant-cs-presence-disabled-notice"
            >
              <WifiOff className="w-3.5 h-3.5" aria-hidden="true" />
              实时在线状态未启用，当前仅展示值班意向状态
            </span>
          )}
          {shopPresence?.presenceMode === 'degraded' && (
            <span
              className="inline-flex items-center gap-1 text-[var(--color-warning-text)]"
              data-testid="merchant-cs-presence-degraded-notice"
            >
              <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
              实时在线服务暂时不可用，当前仅展示值班意向状态
            </span>
          )}
          {rateLimited && (
            <span
              className="inline-flex items-center gap-1 text-[var(--color-warning-text)]"
              data-testid="merchant-cs-presence-ratelimit-notice"
            >
              <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
              心跳同步暂时限流，将自动恢复
            </span>
          )}
          {!rateLimited && networkError && (
            <span
              className={`inline-flex items-center gap-1 ${CHAT_MUTED_TEXT_CLASS}`}
              data-testid="merchant-cs-presence-network-notice"
            >
              <WifiOff className="w-3.5 h-3.5" aria-hidden="true" />
              在线状态同步异常，正在重试
            </span>
          )}
        </div>
      </div>

      {shopPresence && shopPresence.members.length > 0 && (
        <div
          className="flex items-center gap-1 overflow-x-auto whitespace-nowrap pb-0.5 min-w-0 max-w-full"
          data-testid="merchant-cs-team-presence-members"
        >
          {shopPresence.members.map((member) => {
            const displayName = member.nickname ?? member.email ?? `成员 #${member.userId}`
            return (
              <span
                key={member.userId}
                data-testid={`merchant-presence-member-${member.userId}`}
                className="shrink-0 inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] px-2 py-0.5 text-[11px] text-[var(--color-text)]"
              >
                <span className="font-medium truncate max-w-[140px]">
                  {displayName}
                  {member.role === 'owner' ? '（店主）' : ''}
                </span>
                <MerchantMemberPresenceBadge
                  presenceState={member.presenceState}
                  activeLeaseCount={member.activeLeaseCount}
                  showLeaseCount={shopPresence.presenceMode === 'redis'}
                />
              </span>
            )
          })}
        </div>
      )}
    </div>
  )
}
