import api from './client'

export interface CheckinReward {
  id: number
  kind: 'streak' | 'monthly'
  milestone: number
  amount: number
  expiresAt: string
}

export interface CheckinStatus {
  /** Absent with older API versions. Current API makes this eligibility explicit. */
  canEarnRewards?: boolean
  hasCheckedIn: boolean
  today: string
  streak: number
  /** done = 今日已签；pending = 昨日已签、今天还没签；broken = 已断签 */
  streakState: 'done' | 'pending' | 'broken'
  month: { key: string; daysInMonth: number; checked: Array<{ date: string; makeup: boolean }> }
  /** 补签窗口内（含今天）的签到记录，可跨月；旧版后端不返回。 */
  recent?: Array<{ date: string; makeup: boolean }>
  milestones: Array<{ days: number; reward: number; reached: boolean }>
  repeatEveryDays: number
  nextMilestone: { days: number; reward: number } | null
  monthlyReward: number
  claimable: CheckinReward[]
  makeup: { price: number; monthlyLimit: number; usedThisMonth: number; windowDays: number; eligibleDates: string[] }
}

export interface CheckinResult {
  baseReward: number
  bonusReward: number
  totalReward: number
  balanceAfter: number
  generalBalance?: number
  checkinBalance?: number
  expiresAt?: string | null
  streak: number
  newRewards: CheckinReward[]
}

/**
 * 旧版后端只返回 `{ hasCheckedIn }`（前后端滚动发布窗口期）。连签相关 UI
 * 只在完整响应下渲染，签到按钮仍可用。
 */
export function hasStreakDetails(status: CheckinStatus | null): status is CheckinStatus {
  return Array.isArray(status?.month?.checked) && Array.isArray(status?.claimable)
}

export interface CheckinHeatmapDay {
  date: string
  level: 1 | 2 | 3 | 4
  active: boolean
  checkedIn: boolean
  makeup: boolean
  streak: number
}

export interface CheckinHeatmap {
  today: string
  startDate: string
  weeks: number
  summary: {
    checkinDays: number
    activeDays: number
    longestStreak: number
  }
  days: CheckinHeatmapDay[]
}

export async function getCheckinStatus(): Promise<CheckinStatus> {
  const res = await api.get<CheckinStatus>('/points/checkin/status')
  return res.data
}

export async function getCheckinHeatmap(weeks = 52): Promise<CheckinHeatmap> {
  const res = await api.get<CheckinHeatmap>('/points/checkin/heatmap', { params: { weeks } })
  return res.data
}

export async function postCheckin(): Promise<CheckinResult> {
  const res = await api.post<CheckinResult>('/points/checkin')
  return res.data
}

export async function postMakeup(date: string, expectedPrice: number) {
  const res = await api.post<{
    date: string
    streak: number
    balanceAfter: number
    generalBalance?: number
    checkinBalance?: number
    checkinPointsUsed?: number
    generalPointsUsed?: number
    newRewards: CheckinReward[]
  }>(
    '/points/checkin/makeup',
    { date, expectedPrice },
  )
  return res.data
}

export async function claimCheckinReward(id: number) {
  const res = await api.post<{
    id: number
    amount: number
    balanceAfter: number
    generalBalance?: number
    checkinBalance?: number
    expiresAt?: string | null
    alreadyClaimed: boolean
  }>(
    `/points/checkin/rewards/${id}/claim`,
  )
  return res.data
}
