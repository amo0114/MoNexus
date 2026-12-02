import { afterEach, expect, it, vi } from 'vitest'
import { beginCheckoutIntent, checkoutIntentExpired, updateCheckoutIntent } from './checkoutIntent'

const DAY_MS = 24 * 60 * 60 * 1000

afterEach(() => vi.restoreAllMocks())

it.each([
  ['wall clock when the monotonic clock pauses', false],
  ['monotonic clock when the wall clock moves backward', true],
] as const)('expires a replay by the %s', (_clock, advanceMonotonic) => {
  const startedWallAt = 1_800_000_000_000
  const startedAt = 1_000
  const wallClock = vi.spyOn(Date, 'now').mockReturnValue(startedWallAt)
  const monotonicClock = vi.spyOn(performance, 'now').mockReturnValue(startedAt)
  const intent = beginCheckoutIntent('test-session', 42, { id: 7, name: '测试套餐' }, {
    expectedPrice: 100,
    idempotencyKey: 'test-key',
    expectedProductContentVersion: 1,
    expectedAssuranceGrantId: null,
  }, false)!

  try {
    if (advanceMonotonic) {
      wallClock.mockReturnValue(startedWallAt - 1)
      monotonicClock.mockReturnValue(startedAt + DAY_MS - 1)
    } else {
      wallClock.mockReturnValue(startedWallAt + DAY_MS - 1)
    }
    expect(checkoutIntentExpired(intent)).toBe(false)

    if (advanceMonotonic) monotonicClock.mockReturnValue(startedAt + DAY_MS)
    else wallClock.mockReturnValue(startedWallAt + DAY_MS)
    expect(checkoutIntentExpired(intent)).toBe(true)
  } finally {
    updateCheckoutIntent(intent, 'clear')
  }
})
