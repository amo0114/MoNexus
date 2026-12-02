import { render, cleanup } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import FluidOrb from './FluidOrb'

function createFakeGl(): WebGLRenderingContext {
  return {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    BLEND: 0x0be2,
    SRC_ALPHA: 0x0302,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    TRIANGLE_STRIP: 0x0005,
    createProgram: vi.fn(() => ({})),
    createShader: vi.fn(() => ({})),
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    getShaderParameter: vi.fn(() => true),
    deleteShader: vi.fn(),
    attachShader: vi.fn(),
    linkProgram: vi.fn(),
    getProgramParameter: vi.fn(() => true),
    useProgram: vi.fn(),
    createBuffer: vi.fn(() => ({})),
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    getAttribLocation: vi.fn(() => 0),
    enableVertexAttribArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    getUniformLocation: vi.fn(() => ({})),
    viewport: vi.fn(),
    uniform2f: vi.fn(),
    uniform3f: vi.fn(),
    uniform1f: vi.fn(),
    enable: vi.fn(),
    blendFunc: vi.fn(),
    drawArrays: vi.fn(),
    deleteBuffer: vi.fn(),
    deleteProgram: vi.fn(),
  } as unknown as WebGLRenderingContext
}

describe('FluidOrb', () => {
  const originalWebGL = window.WebGLRenderingContext
  const originalIO = window.IntersectionObserver
  const originalMatchMedia = window.matchMedia
  let ioCallback: ((entries: IntersectionObserverEntry[]) => void) | null = null
  let rafSpy: ReturnType<typeof vi.spyOn>
  let cafSpy: ReturnType<typeof vi.spyOn>
  let fakeGl: WebGLRenderingContext

  beforeEach(() => {
    ioCallback = null
    fakeGl = createFakeGl()
    ;(window as unknown as { WebGLRenderingContext: unknown }).WebGLRenderingContext = function FakeWebGL() {}
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeGl as unknown as RenderingContext)
    let nextId = 1
    rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => nextId++)
    cafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
    ;(window as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
      constructor(cb: (entries: IntersectionObserverEntry[]) => void) {
        ioCallback = cb
      }
      observe = vi.fn()
      disconnect = vi.fn()
    }
    window.matchMedia = vi.fn().mockReturnValue({
      matches: false,
      media: '(prefers-reduced-motion: reduce)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as typeof window.matchMedia
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    ;(window as unknown as { WebGLRenderingContext: unknown }).WebGLRenderingContext = originalWebGL
    ;(window as unknown as { IntersectionObserver: unknown }).IntersectionObserver = originalIO
    window.matchMedia = originalMatchMedia
  })

  it('draws a single static frame without scheduling rAF under prefers-reduced-motion', () => {
    window.matchMedia = vi.fn().mockReturnValue({
      matches: true,
      media: '(prefers-reduced-motion: reduce)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as typeof window.matchMedia

    render(<FluidOrb size={44} />)

    expect(fakeGl.drawArrays).toHaveBeenCalledTimes(1)
    expect(rafSpy).not.toHaveBeenCalled()
  })

  it('pauses WebGL rAF when scrolled offscreen and resumes when visible again', () => {
    render(<FluidOrb size={44} />)

    expect(fakeGl.drawArrays).toHaveBeenCalledTimes(1)
    expect(rafSpy).toHaveBeenCalledTimes(1)

    ioCallback?.([{ isIntersecting: false } as IntersectionObserverEntry])
    expect(cafSpy).toHaveBeenCalledTimes(1)

    ioCallback?.([{ isIntersecting: true } as IntersectionObserverEntry])
    expect(rafSpy).toHaveBeenCalledTimes(2)
  })

  it('uses the latest entry when IntersectionObserver delivers batched transitions', () => {
    render(<FluidOrb size={44} />)

    expect(rafSpy).toHaveBeenCalledTimes(1)
    ioCallback?.([
      { isIntersecting: true } as IntersectionObserverEntry,
      { isIntersecting: false } as IntersectionObserverEntry,
    ])
    expect(cafSpy).toHaveBeenCalledTimes(1)
  })
})
