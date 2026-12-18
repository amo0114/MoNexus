import { useRef, useState } from 'react'
import { CalendarCheck, CalendarDays, Check, ChevronDown, Flame, Gift, Plus } from 'lucide-react'
import { hasStreakDetails, type CheckinStatus } from '../../api/checkin'
import { formatCapBpsPercent } from '../../lib/pointBuckets'
import { useAuthStore } from '../../stores/authStore'
import ConfirmDialog from '../ui/ConfirmDialog'
import NexuDotIcon from '../ui/NexuDotIcon'
import UiSpotIcon from '../ui/UiSpotIcon'
import type { useCheckin } from '../../hooks/useCheckin'
import CheckinHeatmapWall from './CheckinHeatmap'
import ProfileCheckinSkeleton from '../profile/ProfileCheckinSkeleton'

type CheckinState = ReturnType<typeof useCheckin>

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']

export function streakHint(status: CheckinStatus) {
  if (status.streakState === 'pending') return `已连签 ${status.streak} 天，今天签到不断签`
  if (status.streakState === 'broken') return '今天开始新的连签'
  return `已连续签到 ${status.streak} 天`
}

function nextMilestoneHint(status: CheckinStatus) {
  const next = status.nextMilestone
  if (!next) return null
  const remaining = next.days - status.streak
  return `再签 ${remaining} 天，连签 ${next.days} 天可领 ${next.reward} 纽粒`
}

function rewardLabel(kind: string, milestone: number) {
  return kind === 'monthly' ? '月度全勤奖励' : `连签 ${milestone} 天奖励`
}

export function CheckinButton({ state, className = '' }: { state: CheckinState; className?: string }) {
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin')
  if (isAdmin || state.status?.canEarnRewards === false) return null
  const done = state.status?.hasCheckedIn ?? false
  return (
    <button
      type="button"
      onClick={() => void state.checkin()}
      disabled={!state.status || done || state.busy === 'checkin'}
      data-testid="checkin-button"
      className={`min-h-11 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl font-semibold text-sm transition ${
        done
          ? 'bg-[var(--color-surface)] text-[var(--color-text-muted)] border border-[var(--color-border)] cursor-not-allowed'
          : 'bg-[var(--color-primary)] text-[var(--color-on-primary)] hover:bg-[var(--color-primary-hover)] active:scale-95 cursor-pointer disabled:opacity-60 shadow-xs'
      } ${className}`}
    >
      <CalendarCheck className="w-4 h-4 shrink-0" />
      {done ? '今日已签到' : state.busy === 'checkin' ? '签到中…' : '立即签到'}
    </button>
  )
}

function ClaimList({ state }: { state: CheckinState }) {
  const claimable = hasStreakDetails(state.status) ? state.status.claimable : []
  if (claimable.length === 0) return null
  return (
    <ul className="space-y-2" data-testid="checkin-claimable">
      {claimable.map(reward => (
        <li
          key={reward.id}
          className="flex items-center justify-between gap-3 rounded-xl border border-[var(--color-primary-border-subtle)] bg-[var(--color-primary-tint)] px-3.5 py-2.5"
        >
          <span className="flex items-center gap-2 text-sm min-w-0">
            <Gift className="w-4 h-4 text-[var(--color-primary)] shrink-0" />
            <span className="truncate font-medium text-[var(--color-text)]">{rewardLabel(reward.kind, reward.milestone)}</span>
            <span className="inline-flex items-center gap-1 font-bold text-[var(--color-primary)] tabular-nums shrink-0">
              <NexuDotIcon size={16} />+{reward.amount} 纽粒
            </span>
          </span>
          <button
            type="button"
            onClick={() => void state.claim(reward.id)}
            disabled={state.busy !== null}
            data-testid={`checkin-claim-${reward.id}`}
            className="shrink-0 min-h-10 px-3.5 rounded-lg text-xs font-semibold bg-[var(--color-primary)] text-[var(--color-on-primary)] hover:bg-[var(--color-primary-hover)] active:scale-95 disabled:opacity-60 cursor-pointer"
          >
            {state.busy === `claim:${reward.id}` ? '领取中…' : '领取'}
          </button>
        </li>
      ))}
    </ul>
  )
}

/** 紧凑签到摘要（单测与轻嵌入场景复用）。 */
export function CheckinCompact({ state }: { state: CheckinState }) {
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin')
  const status = state.status
  if (!status || isAdmin || status.canEarnRewards === false) return null
  if (!hasStreakDetails(status)) {
    return <div className="flex justify-end" data-testid="checkin-compact"><CheckinButton state={state} /></div>
  }
  const hint = nextMilestoneHint(status)
  return (
    <div className="space-y-3" data-testid="checkin-compact">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 font-semibold text-[var(--color-text)]">
            <Flame className="w-4 h-4 text-[var(--color-warning)] shrink-0" />
            <span className="truncate">{streakHint(status)}</span>
          </div>
          {hint && <p className="text-xs text-[var(--color-text-muted)] mt-0.5 truncate">{hint}</p>}
        </div>
        <CheckinButton state={state} />
      </div>
      <ClaimList state={state} />
    </div>
  )
}

// 纯日期字符串按 UTC 运算，与宿主时区无关。
function addDays(date: string, n: number) {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/** 周一 = 0 */
function weekdayIndex(date: string) {
  return (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7
}

type DayState = 'checked' | 'makeup' | 'eligible' | 'today' | 'missed' | 'future'

function dayStateResolver(status: CheckinStatus) {
  const checked = new Map([...status.month.checked, ...(status.recent ?? [])].map(c => [c.date, c.makeup]))
  const eligible = new Set(status.makeup.eligibleDates)
  return (date: string): DayState => {
    if (checked.has(date)) return checked.get(date) ? 'makeup' : 'checked'
    if (eligible.has(date)) return 'eligible'
    if (date === status.today) return 'today'
    return date > status.today ? 'future' : 'missed'
  }
}

const DAY_TONE: Record<DayState, string> = {
  checked: 'bg-[var(--color-primary-tint)] text-[var(--color-primary)] border border-[color-mix(in_srgb,var(--color-primary)_20%,transparent)]',
  makeup: 'bg-[color-mix(in_srgb,var(--color-primary)_6%,var(--color-background))] text-[var(--color-primary)] border border-[color-mix(in_srgb,var(--color-primary)_18%,transparent)]',
  eligible: 'bg-[var(--color-background)] text-[var(--color-text)] border border-transparent hover:border-[var(--color-primary-border-subtle)] hover:bg-[var(--color-primary-tint)] active:scale-[0.97] cursor-pointer transition-all group',
  today: 'bg-[color-mix(in_srgb,var(--color-primary)_6%,var(--color-surface))] text-[var(--color-text)] border border-[var(--color-primary-border-subtle)]',
  missed: 'bg-[color-mix(in_srgb,var(--color-background)_65%,transparent)] text-[var(--color-text-muted)] border border-transparent opacity-70',
  future: 'bg-transparent text-[var(--color-text-muted)] border border-transparent opacity-40',
}

/** 正常签到实心勾，补签空心勾。 */
function CheckMark({ makeup, small, pop }: { makeup: boolean; small?: boolean; pop?: boolean }) {
  return (
    <span
      className={`inline-flex items-center justify-center rounded-full shrink-0 ${small ? 'w-4 h-4' : 'w-5 h-5'} ${
        makeup
          ? 'border-[1.5px] border-[var(--color-primary)] bg-[var(--color-surface)] text-[var(--color-primary)]'
          : 'bg-[var(--color-primary)] text-[var(--color-on-primary)] shadow-2xs'
      } ${pop ? 'animate-[numberPopIn_0.35s_cubic-bezier(0.22,1,0.36,1)]' : ''}`}
      aria-hidden="true"
    >
      <Check className={small ? 'w-2.5 h-2.5' : 'w-3 h-3'} strokeWidth={3} />
    </span>
  )
}

/** 可补签日期的圆形微交互徽章（替代满屏重复的“补签”字样）。 */
function MakeupBadge({ small }: { small?: boolean }) {
  return (
    <span
      className={`inline-flex items-center justify-center rounded-full border border-dashed border-[color-mix(in_srgb,var(--color-primary)_45%,var(--color-border))] text-[var(--color-text-muted)] transition-colors group-hover:border-solid group-hover:border-[var(--color-primary)] group-hover:bg-[var(--color-primary)] group-hover:text-[var(--color-on-primary)] shrink-0 ${
        small ? 'w-4 h-4' : 'w-5 h-5'
      }`}
      aria-hidden="true"
    >
      <Plus className={small ? 'w-2.5 h-2.5' : 'w-3 h-3'} strokeWidth={2.5} />
    </span>
  )
}

function DayCell({ date, state, isToday, compact, pop, onMakeup }: {
  date: string
  state: DayState
  isToday: boolean
  /** 月历格只放日期数字；近几天条额外带星期。 */
  compact?: boolean
  pop?: boolean
  onMakeup: (date: string) => void
}) {
  const isChecked = state === 'checked' || state === 'makeup'
  const [, month, day] = date.split('-').map(Number)
  const className = `relative rounded-xl flex flex-col items-center justify-center ${
    compact ? 'h-12 sm:h-[3.25rem] gap-0.5 text-xs sm:text-sm' : 'h-[4.75rem] gap-1 text-sm'
  } ${DAY_TONE[state]} ${isToday ? 'ring-2 ring-inset ring-[var(--color-primary)]' : ''}`

  const statusIndicator = isChecked ? (
    <CheckMark makeup={state === 'makeup'} small={compact} pop={pop} />
  ) : state === 'eligible' ? (
    <MakeupBadge small={compact} />
  ) : state === 'today' ? (
    <span className={`${compact ? 'w-4 h-4' : 'w-5 h-5'} inline-flex items-center justify-center`} aria-hidden="true">
      <span className="w-2 h-2 rounded-full bg-[var(--color-primary)] animate-pulse" />
    </span>
  ) : !compact ? (
    <span className="w-5 h-5 inline-flex items-center justify-center" aria-hidden="true">
      <span className="w-1.5 h-1.5 rounded-full bg-[var(--color-border)]" />
    </span>
  ) : (
    <span className="h-4" aria-hidden="true" />
  )

  const body = (
    <>
      {!compact && (
        <span className={`text-[11px] leading-none ${isToday ? 'font-semibold text-[var(--color-primary)]' : 'font-normal text-[var(--color-text-muted)]'}`}>
          {isToday ? '今天' : `周${WEEKDAYS[weekdayIndex(date)]}`}
        </span>
      )}
      <span className={`leading-tight tabular-nums ${isToday || isChecked ? 'font-bold' : 'font-medium'}`}>
        {compact ? day : `${month}/${day}`}
      </span>
      {statusIndicator}
      {state === 'makeup' && (
        // 窄屏月历格较窄，空心勾已足够区分。
        <span className={`absolute top-1 right-1.5 text-[9px] leading-none font-semibold text-[var(--color-primary)] opacity-75 ${compact ? 'max-sm:hidden' : ''}`}>
          补
        </span>
      )}
    </>
  )

  if (state === 'eligible') {
    return (
      <button
        type="button"
        onClick={() => onMakeup(date)}
        aria-label={`补签 ${date}`}
        title={`点击补签 ${date}`}
        data-testid={`${compact ? 'checkin-month-makeup' : 'checkin-makeup'}-${date}`}
        className={className}
      >
        {body}
      </button>
    )
  }
  return <span data-checked={isChecked || undefined} className={className}>{body}</span>
}

/** 补签窗口 + 今天。移动端 4×2，宽屏（sm+，含 672px 弹窗与 Profile 宽卡）一行 8 格近 1:1 方格展示。 */
function RecentStrip({
  status,
  pop,
  onMakeup,
}: {
  status: CheckinStatus
  pop: boolean
  onMakeup: (date: string) => void
}) {
  const stateOf = dayStateResolver(status)
  const days = status.makeup.windowDays
  return (
    <div
      className="grid grid-cols-4 sm:grid-cols-8 gap-2"
      data-testid="checkin-recent"
    >
      {Array.from({ length: days + 1 }, (_, i) => {
        const date = addDays(status.today, i - days)
        const isToday = date === status.today
        return <DayCell key={date} date={date} state={stateOf(date)} isToday={isToday} pop={pop && isToday} onMakeup={onMakeup} />
      })}
    </div>
  )
}

function MonthCalendar({ status, onMakeup }: { status: CheckinStatus; onMakeup: (date: string) => void }) {
  const { key, daysInMonth } = status.month
  const stateOf = dayStateResolver(status)
  const firstWeekday = weekdayIndex(`${key}-01`)

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-7 gap-1.5 rounded-lg bg-[var(--color-background)] py-1.5 text-center text-[11px] font-semibold text-[var(--color-text-muted)]">
        {WEEKDAYS.map(d => <span key={d}>周{d}</span>)}
      </div>
      <div className="grid grid-cols-7 gap-1.5" data-testid="checkin-calendar">
        {Array.from({ length: firstWeekday }, (_, i) => <span key={`pad-${i}`} />)}
        {Array.from({ length: daysInMonth }, (_, i) => {
          const date = `${key}-${String(i + 1).padStart(2, '0')}`
          return <DayCell key={date} date={date} state={stateOf(date)} isToday={date === status.today} compact onMakeup={onMakeup} />
        })}
      </div>
    </div>
  )
}

function CalendarLegend({ showMakeup }: { showMakeup: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-[var(--color-text-muted)]">
      <span className="inline-flex items-center gap-1.5">
        <CheckMark makeup={false} small />
        已签到
      </span>
      <span className="inline-flex items-center gap-1.5">
        <CheckMark makeup small />
        已补签
      </span>
      {showMakeup && (
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-dashed border-[color-mix(in_srgb,var(--color-primary)_45%,var(--color-border))] text-[var(--color-text-muted)]">
            <Plus className="h-2.5 w-2.5" strokeWidth={2.5} />
          </span>
          可补签
        </span>
      )}
    </div>
  )
}

function MilestoneLadder({ status }: { status: CheckinStatus }) {
  if (status.milestones.length === 0 && status.monthlyReward === 0) return null
  const hint = nextMilestoneHint(status)
  const nextDays = status.nextMilestone?.days ?? null

  return (
    <div className="rounded-xl border border-[color-mix(in_srgb,var(--color-border)_75%,transparent)] bg-[var(--color-background)] p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className="text-xs font-semibold text-[var(--color-text)]">连签里程碑</span>
        {hint && <p className="text-[11px] font-medium text-[var(--color-primary)]">{hint}</p>}
      </div>
      <div className="flex flex-wrap gap-1.5" data-testid="checkin-milestones">
        {status.milestones.map(m => {
          const isNext = !m.reached && nextDays === m.days
          return (
            <span
              key={m.days}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium border transition-colors ${
                m.reached
                  ? 'bg-[var(--color-primary-tint-strong)] border-[var(--color-primary-border-subtle)] text-[var(--color-primary)] font-semibold'
                  : isNext
                    ? 'bg-[var(--color-surface)] border-[var(--color-primary-border-subtle)] text-[var(--color-primary)]'
                    : 'bg-[var(--color-surface)] border-[var(--color-border)] text-[var(--color-text-muted)] opacity-80'
              }`}
            >
              {m.reached && <Check className="w-3 h-3" strokeWidth={2.5} />}
              <span className="tabular-nums">{m.days} 天</span>
              <span className={m.reached || isNext ? 'font-bold text-[var(--color-points)] tabular-nums' : 'tabular-nums'}>
                +{m.reward}
              </span>
            </span>
          )
        })}
        {status.monthlyReward > 0 && (
          <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-muted)] opacity-85">
            当月全勤 <span className="tabular-nums">+{status.monthlyReward}</span>
          </span>
        )}
      </div>
    </div>
  )
}

/** Profile 页完整签到卡与弹窗内嵌签到面板。 */
export default function CheckinCard({
  state, embedded = false, retrying = false, onRetry,
}: { state: CheckinState; embedded?: boolean; retrying?: boolean; onRetry?: () => void }) {
  const checkinCapBps = useAuthStore((s) => s.user?.checkinDeductMaxBps)
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin')
  const [makeupDate, setMakeupDate] = useState<string | null>(null)
  const [monthOpen, setMonthOpen] = useState(false)
  // 只有在本次会话里亲眼见过「未签」再变成「已签」，才给今天的勾播放弹出动效。
  const sawUnchecked = useRef(false)
  const status = state.status
  if (status?.hasCheckedIn === false) sawUnchecked.current = true
  if (!embedded && (state.loadFailed || !status)) {
    return (
      <section id="checkin" className="card profile-checkin-stable scroll-mt-24" aria-busy={retrying || !state.loadFailed}>
        {state.loadFailed ? (
          <div className="space-y-3">
            <h3 className="font-heading text-base font-bold text-[var(--color-text)]">签到状态暂不可用</h3>
            <p className="text-xs text-[var(--color-text-muted)]">重试只查询状态，不会重复签到。</p>
            <button type="button" className="btn-secondary btn-sm" disabled={retrying} onClick={onRetry ?? (() => void state.refresh())}>
              {retrying ? '正在重试…' : '重试'}
            </button>
          </div>
        ) : (
          <div role="status" aria-label="正在加载签到状态">
            <ProfileCheckinSkeleton />
          </div>
        )}
      </section>
    )
  }
  if (!status) {
    return state.loadFailed ? null : <div className="h-36 rounded-xl bg-[var(--color-background)] animate-pulse" aria-hidden />
  }
  if (!hasStreakDetails(status)) return null
  const canEarn = !isAdmin && status.canEarnRewards !== false
  const makeup = canEarn ? status.makeup : { ...status.makeup, monthlyLimit: 0, eligibleDates: [] }
  const actionStatus = canEarn ? status : { ...status, makeup }
  const makeupLeft = Math.max(0, makeup.monthlyLimit - makeup.usedThisMonth)
  const [year, month] = status.month.key.split('-').map(Number)

  return (
    <section
      id={embedded ? undefined : 'checkin'}
      className={embedded ? 'space-y-3.5' : 'card profile-checkin-stable space-y-4 scroll-mt-24'}
      data-testid={embedded ? 'checkin-modal-card' : 'checkin-card'}
    >
      {!embedded && (
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="font-heading font-bold text-base sm:text-lg text-[var(--color-text)] flex items-center gap-2">
              <UiSpotIcon
                name="checkin-calendar"
                size={32}
                motion={status.hasCheckedIn ? 'none' : 'nudge'}
                fallbackIcon={Flame}
                fallbackClassName="rounded-lg bg-[color-mix(in_srgb,var(--color-warning)_14%,transparent)] text-[var(--color-warning)]"
              />
              <span className="truncate">{canEarn ? streakHint(status) : '签到记录'}</span>
            </h3>
            <p className="text-xs text-[var(--color-text-muted)] mt-1">
              {canEarn ? `纽粒 · 签到与里程碑领奖获得${checkinCapBps != null ? `，下单最高抵 ${formatCapBpsPercent(checkinCapBps)}` : ''}（滚动有效期）；QQ 签到同步计入连签` : '平台管理员不参与签到奖励，已有记录保留。'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setMonthOpen(open => !open)}
            aria-expanded={monthOpen}
            data-testid="checkin-month-toggle"
            className="shrink-0 min-h-10 inline-flex items-center gap-1.5 px-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] text-xs font-medium text-[var(--color-text)] hover:border-[var(--color-primary-border-subtle)] hover:text-[var(--color-primary)] cursor-pointer transition-colors"
          >
            <CalendarDays className="w-3.5 h-3.5" />
            {monthOpen ? '收起月历' : '本月日历'}
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${monthOpen ? 'rotate-180' : ''}`} />
          </button>
        </div>
      )}

      {canEarn && <ClaimList state={state} />}
      {canEarn && <MilestoneLadder status={status} />}

      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[var(--color-text)]">近期签到记录</span>
          {embedded ? (
            <button
              type="button"
              onClick={() => setMonthOpen(open => !open)}
              aria-expanded={monthOpen}
              data-testid="checkin-month-toggle"
              className="shrink-0 min-h-9 inline-flex items-center gap-1 px-2.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] text-xs font-medium text-[var(--color-text-muted)] hover:text-[var(--color-primary)] hover:border-[var(--color-primary-border-subtle)] cursor-pointer transition-colors"
            >
              <CalendarDays className="w-3.5 h-3.5" />
              {monthOpen ? '收起' : `${month}月日历`}
              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${monthOpen ? 'rotate-180' : ''}`} />
            </button>
          ) : (
            <CalendarLegend showMakeup={makeup.monthlyLimit > 0} />
          )}
        </div>

        <RecentStrip status={actionStatus} pop={canEarn && sawUnchecked.current} onMakeup={setMakeupDate} />

        {embedded && <CalendarLegend showMakeup={makeup.monthlyLimit > 0} />}
      </div>

      {monthOpen && (
        <div className="space-y-2.5 border-t border-[var(--color-border)] pt-3.5">
          <div className="flex items-center justify-between">
            <p className="text-sm font-bold text-[var(--color-text)]">{year} 年 {month} 月</p>
            <span className="text-xs text-[var(--color-text-muted)] tabular-nums">
              本月已签 {status.month.checked.length} 天
            </span>
          </div>
          <MonthCalendar status={actionStatus} onMakeup={setMakeupDate} />
        </div>
      )}

      {makeup.monthlyLimit > 0 && (
        <p className="text-[11px] leading-relaxed text-[var(--color-text-muted)]">
          点击带 <span className="font-semibold text-[var(--color-text)]">+</span> 日期可补签（{makeup.price} 积分/次，本月剩余 {makeupLeft} 次，补签仅恢复连签）
          {embedded ? ' · QQ 签到同步计入' : ''}
        </p>
      )}

      {!embedded && (
        <CheckinHeatmapWall
          refreshKey={`${status.today}:${status.hasCheckedIn ? 1 : 0}:${status.streak}:${status.month.checked.length}:${makeup.usedThisMonth}`}
        />
      )}

      <ConfirmDialog
        open={canEarn && makeupDate !== null}
        onOpenChange={open => { if (!open) setMakeupDate(null) }}
        title="使用补签卡"
        description={makeupDate ? `补签 ${makeupDate}，消耗 ${makeup.price} 积分（优先使用纽粒，不足部分由通用积分补足）。补签不发当日签到奖励。` : undefined}
        confirmLabel={`消耗 ${makeup.price} 积分补签`}
        tone="primary"
        loading={makeupDate !== null && state.busy === `makeup:${makeupDate}`}
        onConfirm={async () => {
          if (!makeupDate) return
          await state.makeup(makeupDate)
          setMakeupDate(null)
        }}
        confirmTestId="checkin-makeup-confirm"
      />
    </section>
  )
}
