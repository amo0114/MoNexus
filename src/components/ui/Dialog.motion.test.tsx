import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './Dialog'
import SideSheet from './SideSheet'
import { captureSheetEntranceInterruptOffset } from '../../hooks/useSheetSwipeDismiss'

function dispatchPointer(
  target: Element,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  clientY: number,
) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY, button: 0 })
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    isPrimary: { value: true },
    pointerType: { value: 'touch' },
  })
  fireEvent(target, event)
}

function mockMobileMatchMedia(matches: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('767px') ? matches : false,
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

describe('Dialog & SideSheet mobile motion and stacking contracts', () => {
  const originalMatchMedia = window.matchMedia

  beforeEach(() => {
    mockMobileMatchMedia(true)
  })

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', { value: originalMatchMedia, configurable: true, writable: true })
    vi.restoreAllMocks()
  })

  it('assigns strictly higher depth-paired overlay/content z-index to nested dialogs', () => {
    render(
      <SideSheet open onOpenChange={vi.fn()} title="外层抽屉" testId="outer-sheet">
        <Dialog open onOpenChange={vi.fn()}>
          <DialogContent data-testid="inner-dialog">
            <DialogTitle>内层确认</DialogTitle>
            <DialogDescription>描述</DialogDescription>
          </DialogContent>
        </Dialog>
      </SideSheet>,
    )

    const outer = screen.getByTestId('outer-sheet')
    const inner = screen.getByTestId('inner-dialog')
    const overlays = Array.from(document.querySelectorAll<HTMLElement>('.modal-overlay'))
    expect(overlays).toHaveLength(2)

    const outerZ = Number(outer.style.zIndex || 50)
    const innerOverlayZ = Number(overlays[1].style.zIndex || 45)
    const innerZ = Number(inner.style.zIndex || 50)

    expect(innerOverlayZ).toBeGreaterThan(outerZ)
    expect(innerZ).toBeGreaterThan(innerOverlayZ)
  })

  it('dismisses mobile DialogContent via grab-handle swipe-down unless disabled', () => {
    const onOpenChange = vi.fn()
    render(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent data-testid="swipe-dialog">
          <DialogTitle>测试面板</DialogTitle>
          <DialogDescription>内容</DialogDescription>
        </DialogContent>
      </Dialog>,
    )

    const handle = screen.getByTestId('sheet-grab-handle')
    dispatchPointer(handle, 'pointerdown', 100)
    dispatchPointer(handle, 'pointermove', 220)
    dispatchPointer(handle, 'pointerup', 220)

    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('blocks grab-handle swipe-down on locked SideSheet and respects instantClose on DialogContent', () => {
    const onSheetChange = vi.fn()
    const { rerender } = render(
      <SideSheet open locked onOpenChange={onSheetChange} title="锁定抽屉" testId="locked-sheet">
        <div>处理中</div>
      </SideSheet>,
    )

    const handle = screen.getByTestId('sheet-grab-handle')
    dispatchPointer(handle, 'pointerdown', 100)
    dispatchPointer(handle, 'pointermove', 260)
    dispatchPointer(handle, 'pointerup', 260)
    expect(onSheetChange).not.toHaveBeenCalled()

    rerender(
      <Dialog open onOpenChange={vi.fn()}>
        <DialogContent instantClose data-testid="instant-dialog">
          <DialogTitle>切换面板</DialogTitle>
          <DialogDescription>无退出动画交接</DialogDescription>
        </DialogContent>
      </Dialog>,
    )

    expect(screen.getByTestId('instant-dialog')).toHaveAttribute('data-instant-close', 'true')
    const overlay = document.querySelector<HTMLElement>('.modal-overlay')
    expect(overlay).toHaveAttribute('data-instant-close', 'true')
  })

  it('does not reserve stacking slots for persistent closed DialogContent before SideSheet opens', () => {
    const { rerender } = render(
      <>
        <Dialog open={false} onOpenChange={vi.fn()}>
          <DialogContent data-testid="ban-confirm-dialog">
            <DialogTitle>封禁账号</DialogTitle>
            <DialogDescription>确认封禁</DialogDescription>
          </DialogContent>
        </Dialog>
        <SideSheet open={false} onOpenChange={vi.fn()} title="用户详情" testId="user-detail-sheet">
          <div>详情内容</div>
        </SideSheet>
      </>,
    )

    // Open SideSheet first
    rerender(
      <>
        <Dialog open={false} onOpenChange={vi.fn()}>
          <DialogContent data-testid="ban-confirm-dialog">
            <DialogTitle>封禁账号</DialogTitle>
            <DialogDescription>确认封禁</DialogDescription>
          </DialogContent>
        </Dialog>
        <SideSheet open onOpenChange={vi.fn()} title="用户详情" testId="user-detail-sheet">
          <div>详情内容</div>
        </SideSheet>
      </>,
    )

    // Then open the persistent BanUserDialog
    rerender(
      <>
        <Dialog open onOpenChange={vi.fn()}>
          <DialogContent data-testid="ban-confirm-dialog">
            <DialogTitle>封禁账号</DialogTitle>
            <DialogDescription>确认封禁</DialogDescription>
          </DialogContent>
        </Dialog>
        <SideSheet open onOpenChange={vi.fn()} title="用户详情" testId="user-detail-sheet">
          <div>详情内容</div>
        </SideSheet>
      </>,
    )

    const sheet = screen.getByTestId('user-detail-sheet')
    const banDialog = screen.getByTestId('ban-confirm-dialog')
    const overlays = Array.from(document.querySelectorAll<HTMLElement>('.modal-overlay'))
    expect(overlays).toHaveLength(2)

    const sheetZ = Number(sheet.style.zIndex || 50)
    const banZ = Number(banDialog.style.zIndex || 50)
    const overlayZs = overlays.map((o) => Number(o.style.zIndex || 45))

    expect(banZ).toBeGreaterThan(sheetZ)
    expect(Math.max(...overlayZs)).toBeGreaterThan(sheetZ)
    expect(banZ).toBeGreaterThan(Math.max(...overlayZs))
  })

  it('pairs overlays for explicit !z-[120] callers and stacks nested dialogs above them', () => {
    render(
      <>
        <Dialog open onOpenChange={vi.fn()}>
          <DialogContent className="!z-[120]" data-testid="high-z-dialog">
            <DialogTitle>高优先级弹窗</DialogTitle>
            <DialogDescription>说明</DialogDescription>
          </DialogContent>
        </Dialog>
        <Dialog open onOpenChange={vi.fn()}>
          <DialogContent data-testid="nested-over-high-z">
            <DialogTitle>二次确认</DialogTitle>
            <DialogDescription>说明</DialogDescription>
          </DialogContent>
        </Dialog>
      </>,
    )

    const overlays = Array.from(document.querySelectorAll<HTMLElement>('.modal-overlay'))
    expect(overlays).toHaveLength(2)
    expect(Number(overlays[0].style.zIndex)).toBe(115)
    expect(Number(overlays[1].style.zIndex)).toBe(125)
    expect(Number(screen.getByTestId('nested-over-high-z').style.zIndex)).toBe(130)
  })

  it('resyncs DialogContent data-exit-mode when reopened on desktop after mid-exit resize', async () => {
    const listeners = new Set<(e: MediaQueryListEvent) => void>()
    let mobileMatches = true
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        get matches() {
          return query.includes('767px') ? mobileMatches : false
        },
        media: query,
        onchange: null,
        addEventListener: (_: string, cb: (e: MediaQueryListEvent) => void) => listeners.add(cb),
        removeEventListener: (_: string, cb: (e: MediaQueryListEvent) => void) => listeners.delete(cb),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    })

    render(
      <Dialog open onOpenChange={vi.fn()}>
        <DialogContent data-testid="reopen-dialog">
          <DialogTitle>响应式弹窗</DialogTitle>
          <DialogDescription>描述</DialogDescription>
        </DialogContent>
      </Dialog>,
    )

    const dialog = screen.getByTestId('reopen-dialog')
    expect(dialog).toHaveAttribute('data-exit-mode', 'sheet')

    // Simulate closing mid-exit, then resizing to desktop while closed
    act(() => {
      dialog.setAttribute('data-state', 'closed')
      mobileMatches = false
      listeners.forEach((cb) => cb({ matches: false } as MediaQueryListEvent))
    })
    // Frozen during exit
    expect(dialog).toHaveAttribute('data-exit-mode', 'sheet')

    // Reopen before unmount -> MutationObserver immediately resyncs to desktop modal
    await act(async () => {
      dialog.setAttribute('data-state', 'open')
      await Promise.resolve()
    })
    expect(dialog).toHaveAttribute('data-exit-mode', 'modal')
  })

  it('captures live translateY into --sheet-drag-y when closing mid-slideUp entrance', () => {
    const el = document.createElement('div')
    el.getAnimations = () => [{ playState: 'running', animationName: 'slideUp' }] as unknown as Animation[]
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      transform: 'matrix(1, 0, 0, 1, 0, 457)',
    } as CSSStyleDeclaration)

    captureSheetEntranceInterruptOffset(el, performance.now() - 80)
    expect(el.style.getPropertyValue('--sheet-drag-y')).toBe('457px')

    // Does not overwrite an existing swipe offset
    el.style.setProperty('--sheet-drag-y', '120px')
    captureSheetEntranceInterruptOffset(el, performance.now() - 80)
    expect(el.style.getPropertyValue('--sheet-drag-y')).toBe('120px')

    // Does nothing when slideUpStartedAtMs is null (e.g. entrance already finished)
    el.style.removeProperty('--sheet-drag-y')
    captureSheetEntranceInterruptOffset(el, null)
    expect(el.style.getPropertyValue('--sheet-drag-y')).toBe('')
  })

  it('does not leave a stale --sheet-drag-y on rejected outside right-click during slideUp', () => {
    render(
      <SideSheet open onOpenChange={vi.fn()} title="右击测试" testId="rclick-sheet">
        <div>内容</div>
      </SideSheet>,
    )

    const sheet = screen.getByTestId('rclick-sheet')
    const overlay = document.querySelector<HTMLElement>('.modal-overlay')!

    // Right-click backdrop while slideUp is running -> Radix does not dismiss
    fireEvent.pointerDown(overlay, { button: 2, ctrlKey: false })
    expect(sheet.style.getPropertyValue('--sheet-drag-y')).toBe('')

    // Entrance completes -> subsequent close from rest still has empty --sheet-drag-y
    const animEnd = new Event('animationend', { bubbles: true })
    Object.defineProperty(animEnd, 'animationName', { value: 'slideUp' })
    fireEvent(sheet, animEnd)
    expect(sheet.style.getPropertyValue('--sheet-drag-y')).toBe('')
  })

  it('captures --sheet-drag-y on controlled close after desktop-to-mobile resize starts slideUp', async () => {
    const listeners = new Set<(e: MediaQueryListEvent) => void>()
    let mobileMatches = false
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        get matches() {
          return query.includes('767px') ? mobileMatches : false
        },
        media: query,
        onchange: null,
        addEventListener: (_: string, cb: (e: MediaQueryListEvent) => void) => listeners.add(cb),
        removeEventListener: (_: string, cb: (e: MediaQueryListEvent) => void) => listeners.delete(cb),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    })

    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => now)

    render(
      <Dialog open onOpenChange={vi.fn()}>
        <DialogContent data-testid="desktop-to-mobile-dialog">
          <DialogTitle>切换视口弹窗</DialogTitle>
          <DialogDescription>描述</DialogDescription>
        </DialogContent>
      </Dialog>,
    )

    const dialog = screen.getByTestId('desktop-to-mobile-dialog')
    Object.defineProperty(dialog, 'offsetHeight', { value: 400, configurable: true })

    // Wait > 340ms on desktop, then resize to mobile so slideUp starts fresh
    now = 1600
    act(() => {
      mobileMatches = true
      listeners.forEach((cb) => cb({ matches: true } as MediaQueryListEvent))
    })
    expect(dialog).toHaveAttribute('data-exit-mode', 'sheet')

    // Controlled close 80ms into the newly started mobile slideUp
    now = 1680
    await act(async () => {
      dialog.setAttribute('data-state', 'closed')
      await Promise.resolve()
    })
    const captured = parseInt(dialog.style.getPropertyValue('--sheet-drag-y'), 10)
    expect(captured).toBeGreaterThan(0)
    expect(captured).toBeLessThan(400)
  })
})
