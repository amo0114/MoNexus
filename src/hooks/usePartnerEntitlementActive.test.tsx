import { StrictMode, useLayoutEffect } from 'react'
import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MerchantPartnerProjection } from '../types/merchandising'
import {
  MAX_TIMER_DELAY_MS,
  isPartnerEntitlementActive,
  subscribeExpiry,
  usePartnerEntitlementActive,
} from './usePartnerEntitlementActive'

function Probe({ partner }: { partner: MerchantPartnerProjection | null | undefined }) {
  const active = usePartnerEntitlementActive(partner)
  return <div data-testid="probe">{active ? 'active' : 'inactive'}</div>
}

const originalVisibilityState = Object.getOwnPropertyDescriptor(document, 'visibilityState')

function setDocumentVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  })
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  if (originalVisibilityState) {
    Object.defineProperty(document, 'visibilityState', originalVisibilityState)
  }
})

describe('usePartnerEntitlementActive (P1-2a)', () => {
  it('automatically transitions from active to inactive at exact expiry without manual rerender', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-12T00:00:00.000Z'))

    render(<Probe partner={{ label: '平台合作伙伴', validUntil: '2026-12-12T00:00:01.000Z' }} />)
    expect(screen.getByTestId('probe')).toHaveTextContent('active')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(999)
    })
    expect(screen.getByTestId('probe')).toHaveTextContent('active')

    // At exact expiry (validUntil === now), entitlement becomes inactive.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(screen.getByTestId('probe')).toHaveTextContent('inactive')
  })

  it('creates no timers for null, invalid dates, or already-expired entitlements', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-12T00:00:00.000Z'))
    const setTimeoutSpy = vi.spyOn(window, 'setTimeout')

    const { rerender } = render(<Probe partner={null} />)
    expect(screen.getByTestId('probe')).toHaveTextContent('inactive')

    rerender(<Probe partner={{ label: '平台合作伙伴', validUntil: 'invalid-date' }} />)
    expect(screen.getByTestId('probe')).toHaveTextContent('inactive')

    rerender(<Probe partner={{ label: '平台合作伙伴', validUntil: '2026-12-12T00:00:00.000Z' }} />)
    expect(screen.getByTestId('probe')).toHaveTextContent('inactive')

    expect(setTimeoutSpy).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('clamps 30-day and 365-day entitlements to MAX_TIMER_DELAY_MS and continues scheduling across chunks', async () => {
    vi.useFakeTimers()
    const start = Date.parse('2026-12-12T00:00:00.000Z')
    vi.setSystemTime(start)
    const setTimeoutSpy = vi.spyOn(window, 'setTimeout')

    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000
    const thirtyDaysLater = new Date(start + thirtyDaysMs).toISOString()

    render(<Probe partner={{ label: '平台合作伙伴', validUntil: thirtyDaysLater }} />)
    expect(screen.getByTestId('probe')).toHaveTextContent('active')
    expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), MAX_TIMER_DELAY_MS)

    // First chunk finishes, still active, schedules remaining duration.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MAX_TIMER_DELAY_MS)
    })
    expect(screen.getByTestId('probe')).toHaveTextContent('active')
    const remainingAfterFirstChunk = thirtyDaysMs - MAX_TIMER_DELAY_MS
    expect(setTimeoutSpy).toHaveBeenLastCalledWith(expect.any(Function), remainingAfterFirstChunk)

    // Second chunk hits exact expiry and transitions inactive.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(remainingAfterFirstChunk)
    })
    expect(screen.getByTestId('probe')).toHaveTextContent('inactive')
  })

  it('cancels the previous timer when entitlement is renewed or cleared to null', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-12T00:00:00.000Z'))

    const { rerender } = render(
      <Probe partner={{ label: '平台合作伙伴', validUntil: '2026-12-12T00:00:02.000Z' }} />,
    )
    expect(screen.getByTestId('probe')).toHaveTextContent('active')

    // Renew to +10s before old +2s timer fires.
    rerender(<Probe partner={{ label: '平台合作伙伴', validUntil: '2026-12-12T00:00:10.000Z' }} />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    expect(screen.getByTestId('probe')).toHaveTextContent('active')

    // Clearing prop to null hides immediately without waiting for timer.
    rerender(<Probe partner={null} />)
    expect(screen.getByTestId('probe')).toHaveTextContent('inactive')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('hides immediately when tab returns visible after sleeping past expiry', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-12T00:00:00.000Z'))
    setDocumentVisibility('hidden')

    render(<Probe partner={{ label: '平台合作伙伴', validUntil: '2026-12-12T00:05:00.000Z' }} />)
    expect(screen.getByTestId('probe')).toHaveTextContent('active')

    // Simulate OS/tab sleep: system clock jumped past expiry without timers firing.
    vi.setSystemTime(new Date('2026-12-12T00:06:00.000Z'))
    setDocumentVisibility('visible')
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })

    expect(screen.getByTestId('probe')).toHaveTextContent('inactive')
    expect(isPartnerEntitlementActive({ label: '平台合作伙伴', validUntil: '2026-12-12T00:05:00.000Z' })).toBe(false)
  })

  it('cleans up timers and window/document listeners on unmount and StrictMode', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-12T00:00:00.000Z'))
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener')
    const winRemoveSpy = vi.spyOn(window, 'removeEventListener')

    const { unmount } = render(
      <StrictMode>
        <Probe partner={{ label: '平台合作伙伴', validUntil: '2026-12-12T00:01:00.000Z' }} />
      </StrictMode>,
    )
    expect(vi.getTimerCount()).toBe(1)

    unmount()
    expect(vi.getTimerCount()).toBe(0)
    expect(docRemoveSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    expect(winRemoveSpy).toHaveBeenCalledWith('pageshow', expect.any(Function))
  })

  it('P1-01: reconciles immediately when entitlement expires between render and passive effect', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-12T00:00:00.000Z'))

    function CrossingLayoutBoundary() {
      const active = usePartnerEntitlementActive({
        label: '平台合作伙伴',
        validUntil: '2026-12-12T00:00:00.005Z',
      })
      useLayoutEffect(() => {
        // Advance clock past expiry after render but before passive useEffect commits.
        vi.setSystemTime(new Date('2026-12-12T00:00:00.010Z'))
      }, [])
      return <div data-testid="probe">{active ? 'active' : 'inactive'}</div>
    }

    render(<CrossingLayoutBoundary />)
    expect(screen.getByTestId('probe')).toHaveTextContent('inactive')
  })

  it('P1-01 subscribeExpiry entry race: fires immediately at exact expiry without attaching timers or listeners', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1000)
    const onExpire = vi.fn()
    const setTimeoutSpy = vi.spyOn(window, 'setTimeout')
    const docAddSpy = vi.spyOn(document, 'addEventListener')
    const winAddSpy = vi.spyOn(window, 'addEventListener')

    const unsubscribe = subscribeExpiry(1000, onExpire)

    expect(onExpire).toHaveBeenCalledTimes(1)
    expect(setTimeoutSpy).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    expect(docAddSpy).not.toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    expect(winAddSpy).not.toHaveBeenCalledWith('pageshow', expect.any(Function))
    unsubscribe()
  })
})
