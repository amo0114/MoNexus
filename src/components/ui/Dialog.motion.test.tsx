import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './Dialog'
import SideSheet from './SideSheet'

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
      matches: query.includes('not all and (min-width: 768px)') ? matches : false,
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
          return query.includes('not all and (min-width: 768px)') ? mobileMatches : false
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

  it('samples exact live slideUp translateY in memory and applies --sheet-drag-y only on committed close', async () => {
    const rafQueue: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})

    render(
      <Dialog open onOpenChange={vi.fn()}>
        <DialogContent data-testid="interrupt-dialog">
          <DialogTitle>进场中断</DialogTitle>
          <DialogDescription>描述</DialogDescription>
        </DialogContent>
      </Dialog>,
    )

    const dialog = screen.getByTestId('interrupt-dialog')
    dialog.getAnimations = () => [{ playState: 'running', animationName: 'slideUp' }] as unknown as Animation[]
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      transform: 'matrix(1, 0, 0, 1, 0, 169.43)',
    } as CSSStyleDeclaration)

    // rAF samples exact live offset in memory without mutating --sheet-drag-y while open
    act(() => {
      const cb = rafQueue.shift()
      cb?.(16)
    })
    expect(dialog.style.getPropertyValue('--sheet-drag-y')).toBe('')

    // Only once close commits (data-state="closed") is the exact live offset written
    await act(async () => {
      dialog.setAttribute('data-state', 'closed')
      await Promise.resolve()
    })
    expect(dialog.style.getPropertyValue('--sheet-drag-y')).toBe('169.43px')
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

  it('captures exact live translateY on controlled close after desktop-to-mobile resize starts slideUp', async () => {
    const listeners = new Set<(e: MediaQueryListEvent) => void>()
    let mobileMatches = false
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        get matches() {
          return query.includes('not all and (min-width: 768px)') ? mobileMatches : false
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

    const rafQueue: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})

    render(
      <Dialog open onOpenChange={vi.fn()}>
        <DialogContent data-testid="desktop-to-mobile-dialog">
          <DialogTitle>切换视口弹窗</DialogTitle>
          <DialogDescription>描述</DialogDescription>
        </DialogContent>
      </Dialog>,
    )

    const dialog = screen.getByTestId('desktop-to-mobile-dialog')
    dialog.getAnimations = () => [{ playState: 'running', animationName: 'slideUp' }] as unknown as Animation[]
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      transform: 'matrix(1, 0, 0, 1, 0, 169.7)',
    } as CSSStyleDeclaration)

    // Resize desktop -> mobile so slideUp starts fresh and rAF sampler records exact live offset
    act(() => {
      mobileMatches = true
      listeners.forEach((cb) => cb({ matches: true } as MediaQueryListEvent))
    })
    expect(dialog).toHaveAttribute('data-exit-mode', 'sheet')
    act(() => {
      const cb = rafQueue.shift()
      cb?.(32)
    })
    expect(dialog.style.getPropertyValue('--sheet-drag-y')).toBe('')

    // Controlled close commits -> writes exact live 169.7px offset before slideDown starts
    await act(async () => {
      dialog.setAttribute('data-state', 'closed')
      await Promise.resolve()
    })
    expect(dialog.style.getPropertyValue('--sheet-drag-y')).toBe('169.7px')
  })
})
