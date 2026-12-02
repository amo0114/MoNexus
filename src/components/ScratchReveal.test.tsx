import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ScratchReveal from './ScratchReveal'

function Controlled({ onReveal = () => {} }: { onReveal?: () => void }) {
  const [revealed, setRevealed] = useState(false)
  return (
    <ScratchReveal
      revealed={revealed}
      onReveal={() => {
        onReveal()
        setRevealed(true)
      }}
    >
      <div data-testid="secret">CARD-1234-ABCD</div>
    </ScratchReveal>
  )
}

describe('ScratchReveal', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('hides the secret from assistive tech and focus until revealed', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    render(<Controlled />)

    const content = screen.getByTestId('secret').parentElement!
    expect(content).toHaveAttribute('aria-hidden', 'true')
    expect(content).toHaveAttribute('inert')
    expect(screen.getByRole('button', { name: '直接揭示' })).toBeVisible()
  })

  it('reveals through the button when no 2D canvas is available', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    const onReveal = vi.fn()
    render(<Controlled onReveal={onReveal} />)

    fireEvent.click(screen.getByRole('button', { name: '直接揭示' }))

    expect(onReveal).toHaveBeenCalledTimes(1)
    const content = screen.getByTestId('secret').parentElement!
    expect(content).toHaveAttribute('aria-hidden', 'false')
    expect(content).not.toHaveAttribute('inert')
    expect(screen.queryByRole('button', { name: '直接揭示' })).not.toBeInTheDocument()
    expect(screen.getByTestId('scratch-reveal')).toHaveAttribute('data-revealed', 'true')
  })

  it('starts revealed when the parent already revealed it', () => {
    render(
      <ScratchReveal revealed onReveal={() => {}}>
        <div data-testid="secret">CARD</div>
      </ScratchReveal>,
    )

    expect(screen.getByTestId('secret').parentElement).not.toHaveAttribute('inert')
    expect(screen.queryByRole('button', { name: '直接揭示' })).not.toBeInTheDocument()
  })

  it.each(['pointerup', 'pointercancel'])('handles %s after enough of the coat is scratched away', (endEvent) => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    const ctx = {
      setTransform: vi.fn(),
      createLinearGradient: () => ({ addColorStop: vi.fn() }),
      fillRect: vi.fn(),
      fillText: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      // Every sampled pixel transparent = fully scratched.
      getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) })),
    }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
    const onReveal = vi.fn()
    const { container } = render(<Controlled onReveal={onReveal} />)
    const canvas = container.querySelector('canvas')!
    let captured = false
    const releasePointerCapture = vi.fn(() => { captured = false })
    Object.assign(canvas, {
      setPointerCapture: () => { captured = true },
      hasPointerCapture: () => captured,
      releasePointerCapture,
    })
    const dispatchPointer = (type: string, clientX: number) => {
      const event = new MouseEvent(type, { bubbles: true, clientX, clientY: 10 })
      fireEvent(canvas, Object.assign(event, { pointerId: 7, pointerType: 'touch' }))
    }

    dispatchPointer('pointerdown', 10)
    dispatchPointer('pointermove', 80)
    expect(onReveal).not.toHaveBeenCalled()
    expect(screen.getByTestId('scratch-reveal')).toHaveAttribute('data-scratching', 'true')
    dispatchPointer(endEvent, 80)

    expect(ctx.stroke).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId('scratch-reveal')).not.toHaveAttribute('data-scratching')
    const content = screen.getByTestId('secret').parentElement
    if (endEvent === 'pointercancel') {
      expect(releasePointerCapture).toHaveBeenCalledWith(7)
      expect(ctx.getImageData).not.toHaveBeenCalled()
      expect(onReveal).not.toHaveBeenCalled()
      expect(content).toHaveAttribute('aria-hidden', 'true')
      expect(content).toHaveAttribute('inert')
      dispatchPointer('pointermove', 95)
      expect(ctx.stroke).toHaveBeenCalledTimes(2)
    } else {
      expect(onReveal).toHaveBeenCalledTimes(1)
      // Debris is cleared with the reveal rather than left animating.
      expect(ctx.clearRect).toHaveBeenCalled()
      expect(content).toHaveAttribute('aria-hidden', 'false')
    }
  })
})
