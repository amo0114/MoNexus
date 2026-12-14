import { checkin, getAccountSummary, getCheckinStatus, type CheckinSource } from '../points/service.js'

/**
 * SPEC-CHAT-BOT-001 — 机器人签到桥接。
 *
 * 网页端「今日已签到」是 400 错误，适合前端弹 toast。但机器人场景里，
 * 用户重复发「签到」是高频且无害的操作，把它变成错误会让机器人回一堆
 * 异常文案，体验很差。这里把该特定错误翻译成结构化结果，让插件能回
 * 「今天已经签过啦，明天再来」这种正常语气。
 *
 * 只吞掉「今日已签到」这一种冲突，其余错误（账户不存在、数据库故障）
 * 一律继续抛出，避免把真实故障伪装成成功。
 */
export interface BotCheckinRewardItem {
  id: number
  kind: string
  milestone: number
  amount: number
  expiresAt: string
}

export interface BotCheckinResult {
  ok: boolean
  alreadyCheckedIn: boolean
  totalReward: number
  baseReward: number
  bonusReward: number
  rewardBucket: 'checkin'
  rewardUnit: '纽粒'
  tier: string
  balanceAfter: number
  generalBalanceAfter: number
  checkinBalanceAfter: number
  expiresAt: string | null
  streak: number
  newRewards: BotCheckinRewardItem[]
  message: string
}

export async function checkinForBot(
  userId: number,
  source: CheckinSource = 'qq'
): Promise<BotCheckinResult> {
  try {
    const r = await checkin(userId, source)
    const rewardPart = r.bonusReward > 0
      ? `获得 ${r.totalReward} 纽粒（基础 ${r.baseReward} + 会员加成 ${r.bonusReward}）`
      : `获得 ${r.totalReward} 纽粒`
    const milestonePart = r.newRewards.length > 0
      ? `，解锁 ${r.newRewards.reduce((sum, item) => sum + item.amount, 0)} 纽粒里程碑奖励（请前往网站领取）`
      : ''
    return {
      ok: true,
      alreadyCheckedIn: false,
      totalReward: r.totalReward,
      baseReward: r.baseReward,
      bonusReward: r.bonusReward,
      rewardBucket: 'checkin',
      rewardUnit: '纽粒',
      tier: r.tier,
      balanceAfter: r.balanceAfter,
      generalBalanceAfter: r.generalBalance,
      checkinBalanceAfter: r.checkinBalance,
      expiresAt: r.totalReward > 0 ? r.expiresAt : null,
      streak: r.streak,
      newRewards: r.newRewards,
      message: `今日签到成功，${rewardPart}${milestonePart}；当前通用积分 ${r.generalBalance} · 纽粒 ${r.checkinBalance}`,
    }
  } catch (error) {
    if (isAlreadyCheckedInError(error)) {
      const [summary, status] = await Promise.all([
        getAccountSummary(userId),
        getCheckinStatus(userId),
      ])
      return {
        ok: true,
        alreadyCheckedIn: true,
        totalReward: 0,
        baseReward: 0,
        bonusReward: 0,
        rewardBucket: 'checkin',
        rewardUnit: '纽粒',
        tier: summary.tier.tier,
        balanceAfter: summary.balance,
        generalBalanceAfter: summary.generalBalance,
        checkinBalanceAfter: summary.checkinBalance,
        expiresAt: null,
        streak: status.streak,
        newRewards: [],
        message: '今日已签到，明天再来领取纽粒吧',
      }
    }
    throw error
  }
}

/**
 * points.service.checkin 在唯一约束冲突时抛 badRequest('今日已签到')。
 * 这里按 HTTP 状态 + 文案双重判定，而不是只看 message 子串——避免将来
 * 文案改动导致静默失效，也避免误吞其它 400。
 */
function isAlreadyCheckedInError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const e = error as { status?: number; statusCode?: number; message?: string }
  const status = e.status ?? e.statusCode
  return status === 400 && typeof e.message === 'string' && e.message.includes('今日已签到')
}
