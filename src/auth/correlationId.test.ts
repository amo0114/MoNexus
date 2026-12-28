import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateAuthCorrelationId } from './correlationId'

describe('generateAuthCorrelationId', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('uses crypto.randomUUID when available and never calls Math.random', () => {
    const mathRandomSpy = vi.spyOn(Math, 'random')
    const uuid = '11111111-2222-4333-8444-555555555555'
    vi.stubGlobal('crypto', { randomUUID: () => uuid })

    expect(generateAuthCorrelationId()).toBe(uuid)
    expect(generateAuthCorrelationId('attempt')).toBe(`attempt-${uuid}`)
    expect(mathRandomSpy).not.toHaveBeenCalled()
  })

  it('falls back to crypto.getRandomValues formatted as RFC 4122 UUID v4', () => {
    const mathRandomSpy = vi.spyOn(Math, 'random')
    vi.stubGlobal('crypto', {
      getRandomValues: (arr: Uint8Array) => {
        for (let i = 0; i < arr.length; i += 1) arr[i] = i + 1
        return arr
      },
    })

    const id = generateAuthCorrelationId('tx')
    expect(id).toMatch(/^tx-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(mathRandomSpy).not.toHaveBeenCalled()
  })

  it('uses a monotonic non-random fallback when Web Crypto is absent', () => {
    const mathRandomSpy = vi.spyOn(Math, 'random')
    vi.stubGlobal('crypto', undefined)

    const first = generateAuthCorrelationId('event')
    const second = generateAuthCorrelationId('event')

    expect(first).toMatch(/^event-[a-z0-9]+-[a-z0-9]+$/)
    expect(second).toMatch(/^event-[a-z0-9]+-[a-z0-9]+$/)
    expect(second).not.toBe(first)
    expect(mathRandomSpy).not.toHaveBeenCalled()
  })
})
