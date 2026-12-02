import { fireEvent, render, screen } from '@testing-library/react'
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
})
