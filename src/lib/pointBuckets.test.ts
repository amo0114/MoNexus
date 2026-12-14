import { describe, expect, it } from 'vitest'
import {
  computeCheckinDeductCap,
  computeCheckoutPointSplit,
  computeMaxAffordablePrice,
  formatCapBpsPercent,
  formatCheckinLastValidDate,
} from './pointBuckets'

describe('frontend pointBuckets math', () => {
  it('computes floor integer check-in deduction cap', () => {
    expect(computeCheckinDeductCap(100, 2000)).toBe(20)
    expect(computeCheckinDeductCap(99, 2000)).toBe(19)
    expect(computeCheckinDeductCap(4, 2000)).toBe(0)
    expect(computeCheckinDeductCap(5, 2000)).toBe(1)
    expect(computeCheckinDeductCap(100, 0)).toBe(0)
    expect(computeCheckinDeductCap(100, 5000)).toBe(50)
  })

  it('computes exact checkout split and general shortfall even when total >= price', () => {
    // 50 general + 200 checkin vs 100 price at 20% cap -> max 20 checkin, needs 80 general -> shortfall 30
    const split = computeCheckoutPointSplit({
      price: 100,
      generalBalance: 50,
      checkinBalance: 200,
      checkinCapBps: 2000,
    })
    expect(split).toMatchObject({
      maxCheckinDeductible: 20,
      checkinPointsUsed: 20,
      generalPointsUsed: 80,
      generalShortfall: 30,
      sufficient: false,
    })

    // Opting out of check-in points uses 0 checkin and 100 general
    const optOut = computeCheckoutPointSplit({
      price: 100,
      generalBalance: 120,
      checkinBalance: 200,
      checkinCapBps: 2000,
      useCheckinPoints: false,
    })
    expect(optOut).toMatchObject({
      checkinPointsUsed: 0,
      generalPointsUsed: 100,
      generalShortfall: 0,
      sufficient: true,
      generalBalanceAfter: 20,
      checkinBalanceAfter: 200,
    })
  })

  it('matches brute-force affordability boundary across cap tiers', () => {
    for (const capBps of [0, 1000, 2000, 3333, 5000]) {
      for (const g of [0, 1, 7, 80]) {
        for (const c of [0, 5, 50, 200]) {
          const maxP = computeMaxAffordablePrice(g, c, capBps)
          expect(computeCheckoutPointSplit({ price: maxP, generalBalance: g, checkinBalance: c, checkinCapBps: capBps }).sufficient).toBe(true)
          expect(computeCheckoutPointSplit({ price: maxP + 1, generalBalance: g, checkinBalance: c, checkinCapBps: capBps }).sufficient).toBe(false)
        }
      }
    }
  })

  it('formats cap percentages and Shanghai last valid date', () => {
    expect(formatCapBpsPercent(2000)).toBe('20%')
    expect(formatCapBpsPercent(1250)).toBe('12.5%')
    expect(formatCapBpsPercent(0)).toBe('0%')
    // 2027-06-12T16:00:00.000Z == 2027-06-13 00:00:00 Asia/Shanghai -> last valid day is 2027/6/12
    expect(formatCheckinLastValidDate('2027-06-12T16:00:00.000Z')).toMatch(/2027\/0?6\/12/)
    expect(formatCheckinLastValidDate(null)).toBeNull()
  })
})
