import { describe, expect, it } from 'vitest'
import {
  computeCheckinDeductCap,
  computeCheckoutPointSplit,
  computeExpiringSoonCutoffUtc,
  computeGraceExpiryUtc,
  computeMaxAffordablePrice,
  computeRollingExpiryUtc,
} from './pointBuckets.js'

describe('pointBuckets pure math & Shanghai expiry helpers', () => {
  it('computes floor deduction caps for integer prices and bps', () => {
    expect(computeCheckinDeductCap(100, 2000)).toBe(20)
    expect(computeCheckinDeductCap(99, 2000)).toBe(19) // floor(19.8) = 19
    expect(computeCheckinDeductCap(4, 2000)).toBe(0) // floor(0.8) = 0
    expect(computeCheckinDeductCap(5, 2000)).toBe(1)
    expect(computeCheckinDeductCap(100, 0)).toBe(0)
    expect(computeCheckinDeductCap(0, 2000)).toBe(0)
    expect(computeCheckinDeductCap(2_000_000_000, 5000)).toBe(1_000_000_000)
  })

  it('computes checkout split and general shortfall accurately', () => {
    // 100pt item, 20% cap -> max 20 checkin, 80 general required
    const sufficient = computeCheckoutPointSplit({
      price: 100,
      generalBalance: 80,
      checkinBalance: 50,
      capBps: 2000,
    })
    expect(sufficient).toMatchObject({
      checkinCapBps: 2000,
      maxCheckinDeductible: 20,
      checkinPointsUsed: 20,
      generalPointsUsed: 80,
      generalShortfall: 0,
      sufficient: true,
      generalBalanceAfter: 0,
      checkinBalanceAfter: 30,
    })

    // User has 200 checkin + 50 general -> total 250 > 100, still 30 general short!
    const shortfall = computeCheckoutPointSplit({
      price: 100,
      generalBalance: 50,
      checkinBalance: 200,
      capBps: 2000,
    })
    expect(shortfall).toMatchObject({
      maxCheckinDeductible: 20,
      checkinPointsUsed: 20,
      generalPointsUsed: 80,
      generalShortfall: 30,
      sufficient: false,
      generalBalanceAfter: 50,
      checkinBalanceAfter: 200,
    })

    // Opt-out of checkin deduction
    const optOut = computeCheckoutPointSplit({
      price: 100,
      generalBalance: 90,
      checkinBalance: 50,
      capBps: 2000,
      useCheckinPoints: false,
    })
    expect(optOut).toMatchObject({
      maxCheckinDeductible: 20,
      checkinPointsUsed: 0,
      generalPointsUsed: 100,
      generalShortfall: 10,
      sufficient: false,
      useCheckinPoints: false,
    })
  })

  it('matches exact brute-force max affordable price across grid of C, P, bps', () => {
    const bpsList = [0, 1, 500, 1999, 2000, 3333, 5000]
    for (const bps of bpsList) {
      for (const general of [0, 1, 4, 5, 7, 19, 20, 79, 80, 100]) {
        for (const checkin of [0, 1, 3, 10, 25, 100, 500]) {
          const maxPrice = computeMaxAffordablePrice(general, checkin, bps)
          // maxPrice itself MUST be affordable
          const atMax = computeCheckoutPointSplit({
            price: maxPrice,
            generalBalance: general,
            checkinBalance: checkin,
            capBps: bps,
          })
          expect(atMax.sufficient).toBe(true)

          // maxPrice + 1 MUST NOT be affordable
          const aboveMax = computeCheckoutPointSplit({
            price: maxPrice + 1,
            generalBalance: general,
            checkinBalance: checkin,
            capBps: bps,
          })
          expect(aboveMax.sufficient).toBe(false)
        }
      }
    }

    // Large integer boundary near hard cap
    expect(computeMaxAffordablePrice(1_600_000_000, 500_000_000, 2000)).toBe(2_000_000_000)
  })

  it('computes Shanghai rolling expiry and grace expiry boundaries accurately', () => {
    // 2026-06-01 23:30 Asia/Shanghai = 2026-06-01T15:30:00Z -> grantDay is 2026-06-01
    const granted = new Date('2026-06-01T15:30:00.000Z')
    expect(computeRollingExpiryUtc(granted, 0)).toBeNull()

    // 1 day TTL: valid through 2026-06-02 Shanghai, expires 2026-06-03T00:00:00+08:00 (2026-06-02T16:00:00Z)
    expect(computeRollingExpiryUtc(granted, 1)?.toISOString()).toBe('2026-06-02T16:00:00.000Z')

    // 180 days TTL from 2026-06-01 -> 2026-06-01 + 181 = 2026-11-29T00:00:00+08:00 = 2026-11-28T16:00:00Z
    expect(computeRollingExpiryUtc(granted, 180)?.toISOString()).toBe('2026-11-28T16:00:00.000Z')

    // 2026-06-02 00:30 Asia/Shanghai = 2026-06-01T16:30:00Z -> grantDay is 2026-06-02
    const nextShanghaiDay = new Date('2026-06-01T16:30:00.000Z')
    expect(computeGraceExpiryUtc(nextShanghaiDay, 7).toISOString()).toBe('2026-06-09T16:00:00.000Z')
    expect(computeExpiringSoonCutoffUtc(nextShanghaiDay, 30).toISOString()).toBe('2026-07-02T16:00:00.000Z')
  })
})
