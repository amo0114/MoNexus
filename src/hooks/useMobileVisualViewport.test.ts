import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useMobileVisualViewport, useMobileVisualViewportRaw } from './useMobileVisualViewport'

interface MockVisualViewport {
  height: number
  offsetTop: number
  scale: number
  addEventListener: ReturnType<typeof vi.fn>
  removeEventListener: ReturnType<typeof vi.fn>
  dispatch: (type: 'resize' | 'scroll') => void
}

function createMockVisualViewport(height: number, offsetTop = 0, scale = 1): MockVisualViewport {
  const listeners = new Map<string, Set<() => void>>()
  return {
    height,
    offsetTop,
    scale,
    addEventListener: vi.fn((type: string, fn: () => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type)!.add(fn)
    }),
    removeEventListener: vi.fn((type: string, fn: () => void) => {
      listeners.get(type)?.delete(fn)
    }),
    dispatch(type: 'resize' | 'scroll') {
      listeners.get(type)?.forEach((fn) => fn())
    },
  }
}

function mockMobileMatchMedia(matches: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
}

describe('useMobileVisualViewport', () => {
  const originalInnerHeight = window.innerHeight
  const originalVisualViewport = window.visualViewport
  const originalMatchMedia = window.matchMedia
  const originalRaf = window.requestAnimationFrame
  const originalCaf = window.cancelAnimationFrame

  beforeEach(() => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      cb(16)
      return 1
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
    Object.defineProperty(window, 'innerHeight', { value: 844, configurable: true, writable: true })
  })

  afterEach(() => {
    Object.defineProperty(window, 'innerHeight', { value: originalInnerHeight, configurable: true, writable: true })
    Object.defineProperty(window, 'visualViewport', {
      value: originalVisualViewport,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(window, 'matchMedia', { value: originalMatchMedia, configurable: true, writable: true })
    window.requestAnimationFrame = originalRaf
    window.cancelAnimationFrame = originalCaf
    vi.restoreAllMocks()
  })

  it('stays inactive and attaches no visualViewport listeners on desktop', () => {
    mockMobileMatchMedia(false)
    const vv = createMockVisualViewport(400, 0)
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true, writable: true })

    const { result } = renderHook(() => useMobileVisualViewport(true))
    expect(result.current).toEqual({ keyboardOpen: false, maxHeightPx: null, bottomOffsetPx: 0 })
    expect(vv.addEventListener).not.toHaveBeenCalled()
  })

  it('computes maxHeightPx and bottomOffsetPx when mobile soft keyboard shrinks visualViewport', () => {
    mockMobileMatchMedia(true)
    const vv = createMockVisualViewport(844, 0)
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true, writable: true })

    const { result, unmount } = renderHook(() => useMobileVisualViewport(true))
    expect(result.current).toEqual({ keyboardOpen: false, maxHeightPx: null, bottomOffsetPx: 0 })

    act(() => {
      vv.height = 460
      vv.offsetTop = 24
      vv.dispatch('resize')
    })

    expect(result.current).toEqual({
      keyboardOpen: true,
      maxHeightPx: 436, // 460 - 24 gutter
      bottomOffsetPx: 360, // 844 - (460 + 24)
    })

    act(() => {
      vv.height = 844
      vv.offsetTop = 0
      vv.dispatch('resize')
    })

    expect(result.current).toEqual({ keyboardOpen: false, maxHeightPx: null, bottomOffsetPx: 0 })

    unmount()
    expect(vv.removeEventListener).toHaveBeenCalledWith('resize', expect.any(Function))
    expect(vv.removeEventListener).toHaveBeenCalledWith('scroll', expect.any(Function))
  })

  it('never exceeds visibleHeight on short keyboard viewports so sheet headers are never clipped', () => {
    mockMobileMatchMedia(true)
    Object.defineProperty(window, 'innerHeight', { value: 520, configurable: true, writable: true })
    const vv = createMockVisualViewport(190, 35)
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true, writable: true })

    const { result } = renderHook(() => useMobileVisualViewport(true))
    expect(result.current.keyboardOpen).toBe(true)
    expect(result.current.bottomOffsetPx).toBe(295) // 520 - (190 + 35)
    expect(result.current.maxHeightPx).toBe(166) // 190 - 24 gutter, strictly <= 190
    // Sheet top = layoutHeight - bottomOffsetPx - maxHeightPx = 59 >= offsetTop (35)
    expect(520 - result.current.bottomOffsetPx - result.current.maxHeightPx!).toBeGreaterThanOrEqual(35)

    act(() => {
      vv.height = 80
      vv.offsetTop = 20
      vv.dispatch('resize')
    })
    expect(result.current.maxHeightPx).toBeLessThanOrEqual(80)
    expect(520 - result.current.bottomOffsetPx - result.current.maxHeightPx!).toBeGreaterThanOrEqual(20)
  })

  it('useMobileVisualViewportRaw reports raw height/offsetTop/scale, distinguishes pinch-zoom from keyboard, and detects Android resizes-content', () => {
    mockMobileMatchMedia(true)
    const vv = createMockVisualViewport(844, 0, 1)
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true, writable: true })

    const { result } = renderHook(() => useMobileVisualViewportRaw(true))
    expect(result.current).toMatchObject({
      supported: true,
      height: 844,
      offsetTop: 0,
      scale: 1,
      pinchZoomed: false,
      isShortViewport: false,
      keyboardOpen: false,
    })

    // 2x pinch-zoom shrinks vv.height to 422 but MUST NOT trigger keyboardOpen.
    act(() => {
      vv.height = 422
      vv.offsetTop = 60
      vv.scale = 2
      vv.dispatch('resize')
    })
    expect(result.current.pinchZoomed).toBe(true)
    expect(result.current.keyboardOpen).toBe(false)
    expect(result.current.scale).toBe(2)

    // Back to scale=1 with iOS soft keyboard occlusion + scroll offsetTop.
    act(() => {
      vv.height = 460
      vv.offsetTop = 80
      vv.scale = 1
      vv.dispatch('resize')
    })
    expect(result.current).toMatchObject({
      supported: true,
      height: 460,
      offsetTop: 80,
      scale: 1,
      pinchZoomed: false,
      isShortViewport: false,
      keyboardOpen: true,
    })

    // Android resizes-content: layout innerHeight also shrinks alongside vv.height while textarea is focused.
    const textarea = document.createElement('textarea')
    document.body.appendChild(textarea)
    try {
      act(() => {
        textarea.focus()
        Object.defineProperty(window, 'innerHeight', { value: 460, configurable: true, writable: true })
        vv.height = 460
        vv.offsetTop = 0
        vv.dispatch('resize')
      })
      expect(result.current.keyboardOpen).toBe(true)
    } finally {
      act(() => {
        textarea.blur()
      })
      textarea.remove()
    }
  })

  it('useMobileVisualViewportRaw marks short landscape viewports (< 500px) without keyboardOpen and degrades cleanly without visualViewport', () => {
    mockMobileMatchMedia(true)
    Object.defineProperty(window, 'innerHeight', { value: 375, configurable: true, writable: true })
    Object.defineProperty(window, 'visualViewport', { value: undefined, configurable: true, writable: true })

    const { result } = renderHook(() => useMobileVisualViewportRaw(true))
    expect(result.current).toMatchObject({
      supported: false,
      height: null,
      offsetTop: 0,
      scale: 1,
      pinchZoomed: false,
      isShortViewport: true,
      keyboardOpen: false,
    })
  })

  it('useMobileVisualViewportRaw supports optional includeTablet (<1024px) without changing default <768px callers', () => {
    const mockByWidth = (width: number) => {
      Object.defineProperty(window, 'innerWidth', { value: width, configurable: true, writable: true })
      Object.defineProperty(window, 'matchMedia', {
        writable: true,
        configurable: true,
        value: vi.fn().mockImplementation((query: string) => {
          const maxMatch = query.match(/max-width:\s*(\d+)px/)
          const matches = maxMatch ? width <= Number(maxMatch[1]) : false
          return {
            matches,
            media: query,
            onchange: null,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            addListener: vi.fn(),
            removeListener: vi.fn(),
            dispatchEvent: vi.fn(),
          }
        }),
      })
    }

    const vv = createMockVisualViewport(460, 220, 1)
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true, writable: true })
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true, writable: true })

    // On 768px tablet: default hook stays inactive, while includeTablet activates and reports keyboardOpen + offsetTop
    mockByWidth(768)
    const defaultTablet = renderHook(() => useMobileVisualViewportRaw(true))
    expect(defaultTablet.result.current.supported).toBe(false)
    expect(defaultTablet.result.current.keyboardOpen).toBe(false)

    const tabletEnabled = renderHook(() => useMobileVisualViewportRaw(true, { includeTablet: true }))
    expect(tabletEnabled.result.current).toMatchObject({
      supported: true,
      height: 460,
      offsetTop: 220,
      keyboardOpen: true,
    })

    // On 1024px desktop: even includeTablet stays inactive
    mockByWidth(1024)
    const desktopDisabled = renderHook(() => useMobileVisualViewportRaw(true, { includeTablet: true }))
    expect(desktopDisabled.result.current.supported).toBe(false)
    expect(desktopDisabled.result.current.keyboardOpen).toBe(false)
  })
})
