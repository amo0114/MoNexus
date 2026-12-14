import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockCheckin, mockGetAccountSummary, mockGetCheckinStatus } = vi.hoisted(() => ({
  mockCheckin: vi.fn(),
  mockGetAccountSummary: vi.fn(),
  mockGetCheckinStatus: vi.fn(),
}))

vi.mock('../points/service.js', () => ({
  checkin: mockCheckin,
  getAccountSummary: mockGetAccountSummary,
  getCheckinStatus: mockGetCheckinStatus,
}))

import { checkinForBot } from './checkinBridge.js'

describe('checkinForBot', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('returns dual balances, NexuDot unit, expiry, streak, and milestone message on first check-in', async () => {
    mockCheckin.mockResolvedValue({
      baseReward: 10,
      bonusReward: 2,
      totalReward: 12,
      tier: 'silver',
      balanceAfter: 150,
      generalBalance: 100,
      checkinBalance: 50,
      expiresAt: '2026-12-31T15:59:59.999Z',
      streak: 7,
      newRewards: [
        { id: 1, kind: 'streak', milestone: 7, amount: 20, expiresAt: '2027-01-07T15:59:59.999Z' },
      ],
    })

    const res = await checkinForBot(42, 'qq')

    expect(res).toEqual({
      ok: true,
      alreadyCheckedIn: false,
      totalReward: 12,
      baseReward: 10,
      bonusReward: 2,
      rewardBucket: 'checkin',
      rewardUnit: '纽粒',
      tier: 'silver',
      balanceAfter: 150,
      generalBalanceAfter: 100,
      checkinBalanceAfter: 50,
      expiresAt: '2026-12-31T15:59:59.999Z',
      streak: 7,
      newRewards: [
        { id: 1, kind: 'streak', milestone: 7, amount: 20, expiresAt: '2027-01-07T15:59:59.999Z' },
      ],
      message: '今日签到成功，获得 12 纽粒（基础 10 + 会员加成 2） · 连签 7 天，解锁 20 纽粒里程碑奖励（请前往网站领取）',
    })
    expect(res.message).not.toContain('通用积分')
    expect(res.message).not.toContain('100')
    expect(res.message).not.toContain('50')
  })

  it('returns real dual balances, tier, and streak on duplicate check-in instead of zeros', async () => {
    mockCheckin.mockRejectedValue({ status: 400, message: '今日已签到' })
    mockGetAccountSummary.mockResolvedValue({
      balance: 150,
      generalBalance: 100,
      checkinBalance: 50,
      tier: { tier: 'silver' },
    })
    mockGetCheckinStatus.mockResolvedValue({
      streak: 7,
    })

    const res = await checkinForBot(42, 'qq')

    expect(mockGetAccountSummary).toHaveBeenCalledWith(42)
    expect(mockGetCheckinStatus).toHaveBeenCalledWith(42)
    expect(res).toEqual({
      ok: true,
      alreadyCheckedIn: true,
      totalReward: 0,
      baseReward: 0,
      bonusReward: 0,
      rewardBucket: 'checkin',
      rewardUnit: '纽粒',
      tier: 'silver',
      balanceAfter: 150,
      generalBalanceAfter: 100,
      checkinBalanceAfter: 50,
      expiresAt: null,
      streak: 7,
      newRewards: [],
      message: '今日已签到，明天再来领取纽粒吧',
    })
  })

  it('returns expiresAt: null when totalReward is 0', async () => {
    mockCheckin.mockResolvedValue({
      baseReward: 0,
      bonusReward: 0,
      totalReward: 0,
      tier: 'bronze',
      balanceAfter: 100,
      generalBalance: 100,
      checkinBalance: 0,
      expiresAt: '2026-12-31T15:59:59.999Z',
      streak: 1,
      newRewards: [],
    })

    const res = await checkinForBot(42, 'qq')

    expect(res.expiresAt).toBeNull()
    expect(res.totalReward).toBe(0)
  })

  it('rethrows non-duplicate errors without swallowing them', async () => {
    const dbErr = new Error('DB connection lost')
    mockCheckin.mockRejectedValue(dbErr)

    await expect(checkinForBot(42, 'qq')).rejects.toThrow('DB connection lost')
    expect(mockGetAccountSummary).not.toHaveBeenCalled()
    expect(mockGetCheckinStatus).not.toHaveBeenCalled()
  })
})
