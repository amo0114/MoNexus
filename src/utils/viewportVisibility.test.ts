import { act, renderHook } from '@testing-library/react'
import { useMerchantReadReceiptDwell } from '../hooks/useMerchantReadReceiptDwell'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getElement2DVisibilityState, isDisclosureBannerActuallyVisible } from './viewportVisibility'

const makeRect = (left: number, top: number, width: number, height: number): DOMRect =>
  ({
    x: left,
    y: top,
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    toJSON: () => ({}),
  }) as DOMRect

describe('isDisclosureBannerActuallyVisible', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('returns false for null, detached, CSS-hidden, or background-tab elements', () => {
    expect(isDisclosureBannerActuallyVisible(null)).toBe(false)

    const detached = document.createElement('div')
    expect(isDisclosureBannerActuallyVisible(detached)).toBe(false)

    const el = document.createElement('div')
    document.body.appendChild(el)
    expect(isDisclosureBannerActuallyVisible(el)).toBe(true)

    el.style.display = 'none'
    expect(isDisclosureBannerActuallyVisible(el)).toBe(false)

    el.style.display = ''
    el.style.visibility = 'hidden'
    expect(isDisclosureBannerActuallyVisible(el)).toBe(false)

    el.style.visibility = ''
    el.style.opacity = '0'
    expect(isDisclosureBannerActuallyVisible(el)).toBe(false)

    el.style.opacity = '1'
    el.setAttribute('hidden', '')
    expect(isDisclosureBannerActuallyVisible(el)).toBe(false)

    el.removeAttribute('hidden')
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    expect(isDisclosureBannerActuallyVisible(el)).toBe(false)
  })

  it('enforces 2D visualViewport and ancestor clipping when layout geometry exists', () => {
    const origInnerWidth = window.innerWidth
    const origInnerHeight = window.innerHeight
    const vvDesc = Object.getOwnPropertyDescriptor(window, 'visualViewport')
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })

    const clipParent = document.createElement('div')
    clipParent.style.overflow = 'hidden'
    const banner = document.createElement('div')
    clipParent.appendChild(banner)
    document.body.appendChild(clipParent)

    let bannerRect = makeRect(10, 80, 370, 50)
    let parentRect = makeRect(0, 60, 390, 500)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === document.documentElement) return makeRect(0, 0, 390, 844)
      if (this === clipParent) return parentRect
      if (this === banner) return bannerRect
      return makeRect(0, 0, 390, 844)
    })

    try {
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)

      // Zero height under real layout
      bannerRect = makeRect(10, 80, 370, 0)
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)

      // Clipped outside parent container
      bannerRect = makeRect(10, 0, 370, 50)
      parentRect = makeRect(0, 60, 390, 500)
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)

      // Inside parent container, but panned outside visualViewport horizontally
      bannerRect = makeRect(10, 80, 370, 50)
      Object.defineProperty(window, 'visualViewport', {
        configurable: true,
        value: { offsetLeft: 390, offsetTop: 0, width: 200, height: 400 },
      })
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      if (vvDesc) Object.defineProperty(window, 'visualViewport', vvDesc)
      else delete (window as { visualViewport?: VisualViewport }).visualViewport
    }
  })

  it.each(['translate:0px', 'rotate:0deg', 'scale:1'])(
    'keeps baseline merchant z-order and 800ms receipt under %s while gating disclosure',
    async (transform) => {
      vi.useFakeTimers()
      const ancestor = document.createElement('div')
      ancestor.style.cssText = transform
      const bubble = document.createElement('div')
      bubble.style.cssText = 'position:relative;z-index:20'
      ancestor.appendChild(bubble)
      const overlay = document.createElement('div')
      overlay.style.cssText = 'position:fixed;z-index:10;pointer-events:none;background:white'
      document.body.append(ancestor, overlay)
      bubble.getBoundingClientRect = () => makeRect(20, 60, 300, 40)
      ancestor.getBoundingClientRect = overlay.getBoundingClientRect = () => makeRect(0, 0, 390, 400)
      const hits = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint')
      Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [bubble] })
      const commit = vi.fn().mockResolvedValue('ok')
      const hook = renderHook(() => useMerchantReadReceiptDwell({
        enabled: true, scopeKey: 'merchant:12', candidates: [{ id: 12, eligible: true }],
        scrollContainerRef: { current: ancestor }, onCommitReceipt: commit,
      }))
      try {
        expect(getElement2DVisibilityState(bubble)).toBe('visible')
        expect(isDisclosureBannerActuallyVisible(bubble)).toBe(false)
        hook.result.current.registerMessageElement(12, bubble)
        hook.result.current.recheckVisibility()
        await act(async () => { vi.advanceTimersByTime(799) })
        expect(commit).not.toHaveBeenCalled()
        await act(async () => { vi.advanceTimersByTime(1) })
        expect(commit.mock.calls).toEqual([[12]])
        ancestor.style.cssText = 'transform:translateX(0)'
        expect(getElement2DVisibilityState(bubble)).toBe('occluded')
      } finally {
        hook.unmount()
        vi.useRealTimers()
        if (hits) Object.defineProperty(document, 'elementsFromPoint', hits)
        else Reflect.deleteProperty(document, 'elementsFromPoint')
      }
    },
  )

  it('follows open shadow hosts, their stacking contexts and clipping only for disclosure', () => {
    const banner = document.createElement('div')
    const host = document.createElement('div')
    document.body.append(banner, host)
    const cover = document.createElement('div')
    host.attachShadow({ mode: 'open' }).appendChild(cover)
    banner.getBoundingClientRect = () => makeRect(10, 100, 300, 40)
    host.getBoundingClientRect = cover.getBoundingClientRect = () => makeRect(0, 0, 390, 400)
    cover.style.cssText = 'position:fixed;z-index:100;pointer-events:none;background:white'
    const hits = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint')
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [banner] })
    try {
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      expect(getElement2DVisibilityState(banner)).toBe('visible')
      for (const css of ['opacity:0', 'position:relative;z-index:-1', 'clip-path:inset(100%)',
        'clip-path:inset(0 0 90% 0)', 'mask-image:linear-gradient(transparent, transparent)']) {
        host.style.cssText = css
        expect(isDisclosureBannerActuallyVisible(banner), css).toBe(true)
      }
      host.style.cssText = 'transform:translateX(0);overflow:hidden'
      host.getBoundingClientRect = () => makeRect(0, 0, 390, 50)
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
      host.style.cssText = ''
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      host.remove()
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
    } finally {
      if (hits) Object.defineProperty(document, 'elementsFromPoint', hits)
      else Reflect.deleteProperty(document, 'elementsFromPoint')
    }
  })

  it.each(['popover', 'dialog'])('handles an active %s backdrop independently of its host', (kind) => {
    const banner = document.createElement('div')
    const panel = document.createElement(kind === 'dialog' ? 'dialog' : 'div')
    if (kind === 'popover') panel.setAttribute('popover', 'manual')
    panel.style.cssText = 'display:block;position:fixed;opacity:0;z-index:-1'
    document.body.append(banner, panel)
    banner.getBoundingClientRect = () => makeRect(10, 100, 300, 40)
    panel.getBoundingClientRect = () => makeRect(0, 0, 1, 1)
    const hits = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint')
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [banner] })
    const computed = window.getComputedStyle.bind(window)
    const backdrop = document.createElement('div')
    const activeSelector = kind === 'popover' ? ':popover-open' : ':modal'
    let active = true
    vi.spyOn(panel, 'matches').mockImplementation((selector) => active && selector === activeSelector)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((node, pseudo) => {
      if (node === panel && pseudo === '::backdrop') return backdrop.style
      if (pseudo) return { content: 'none' } as CSSStyleDeclaration
      return computed(node)
    })
    try {
      for (const [css, visible] of [
        ['background:white', false], ['background:white;opacity:0', true],
        ['background:white;clip-path:inset(100%)', true], ['background:white;display:none', true],
        ['background:white;transform:translateY(2000px)', true],
        ['background:white;top:0;left:0;width:1px;height:1px', true],
        ['border-image:linear-gradient(white,white) fill 0', false],
        ['box-shadow:inset 0 0 0 2000px white', false],
      ] as const) {
        backdrop.style.cssText = 'position:fixed;pointer-events:none;' + css
        expect(isDisclosureBannerActuallyVisible(banner), css).toBe(visible)
        expect(getElement2DVisibilityState(banner), css).toBe('visible')
      }
      active = false
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
    } finally {
      if (hits) Object.defineProperty(document, 'elementsFromPoint', hits)
      else Reflect.deleteProperty(document, 'elementsFromPoint')
    }
  })

  it('skips box effects of display:contents ancestors on the banner and covering descendants', () => {
    const banner = document.createElement('div')
    const host = document.createElement('div')
    const cover = document.createElement('div')
    banner.style.cssText = 'position:relative;z-index:1'
    cover.style.cssText = 'position:fixed;z-index:999;pointer-events:none;background:white'
    banner.getBoundingClientRect = () => makeRect(10, 100, 300, 40)
    cover.getBoundingClientRect = () => makeRect(0, 0, 390, 400)
    document.body.append(banner, host)
    const hits = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint')
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [banner] })
    try {
      for (const css of ['opacity:0', 'clip-path:inset(100%)', 'filter:opacity(0)',
        'mask-image:linear-gradient(transparent,transparent)', 'transform:scale(0);overflow:hidden;contain:paint',
        'position:relative;z-index:-1;scale:0']) {
        host.style.cssText = 'display:contents;' + css
        host.append(cover)
        expect(isDisclosureBannerActuallyVisible(banner), css).toBe(false)
        cover.remove()
        expect(isDisclosureBannerActuallyVisible(banner), css).toBe(true)
        host.append(banner)
        expect(isDisclosureBannerActuallyVisible(banner), css).toBe(true)
        document.body.prepend(banner)
      }
      host.append(cover)
      host.style.cssText = ''
      host.hidden = true
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
      host.style.setProperty('display', 'block', 'important')
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      cover.remove()
      host.append(banner)
      host.style.display = 'contents'
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
    } finally {
      if (hits) Object.defineProperty(document, 'elementsFromPoint', hits)
      else Reflect.deleteProperty(document, 'elementsFromPoint')
    }
  })

  it('projects positive mask tiles before applying the banner readability threshold', () => {
    const banner = document.createElement('div')
    const cover = document.createElement('div')
    document.body.append(banner, cover)
    banner.getBoundingClientRect = () => makeRect(10, 100, 300, 40)
    cover.getBoundingClientRect = () => makeRect(0, 0, 390, 400)
    const hits = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint')
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [banner] })
    const mask = 'mask-image:linear-gradient(white,white);mask-repeat:repeat;mask-position:0 0;mask-size:'
    const overlay = 'position:fixed;z-index:999;pointer-events:none;background:white;'
    try {
      for (const [size, paints] of [
        ['100% 0.5px', true], ['100% 0.75px', true], ['100% 0.9px', true],
        ['0.8px 0.8px', true], ['100% 1px', true], ['0.25px 100%;mask-repeat:round', true],
        ['0.5px 0.5px;mask-repeat:space', true], ['0 0', false], ['0px 100%', false],
        ['100% 0px', false], ['100% calc(1px - 1px)', false],
      ] as const) {
        banner.style.cssText = ''
        cover.style.cssText = overlay + mask + size
        expect(isDisclosureBannerActuallyVisible(banner), 'cover ' + size).toBe(!paints)
        cover.style.cssText = ''
        banner.style.cssText = mask + size
        expect(isDisclosureBannerActuallyVisible(banner), 'banner ' + size).toBe(paints)
      }
      banner.style.cssText = ''
      cover.style.cssText = overlay + mask + '100% 0.75px;mask-repeat:no-repeat'
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
      cover.style.cssText = overlay + mask + '100% 0.75px;mask-image:linear-gradient(white 0%,transparent 0%)'
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
      cover.remove()
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
    } finally {
      if (hits) Object.defineProperty(document, 'elementsFromPoint', hits)
      else Reflect.deleteProperty(document, 'elementsFromPoint')
    }
  })

  it('samples repeated mask and background stops at the same physical pixel centers on both axes', () => {
    const banner = document.createElement('div')
    const cover = document.createElement('div')
    document.body.append(banner, cover)
    banner.getBoundingClientRect = () => makeRect(10, 100, 300, 40)
    cover.getBoundingClientRect = () => makeRect(0, 0, 390, 400)
    const hits = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint')
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [banner] })
    // jsdom drops background-image declarations with calc() in gradient stops.
    const computed = window.getComputedStyle.bind(window)
    let calcImage = ''
    vi.spyOn(window, 'getComputedStyle').mockImplementation((node, pseudo) => {
      if (pseudo) return { content: 'none' } as CSSStyleDeclaration
      const style = computed(node)
      if (node === cover && calcImage) Object.defineProperty(style, 'backgroundImage', { value: calcImage })
      return style
    })
    try {
      for (const layer of ['mask', 'background']) {
        for (const horizontal of [true, false]) {
          calcImage = ''
          for (const dir of horizontal ? ['right', 'left'] : ['bottom', 'top']) {
            for (const [stops, visible] of [
              ['transparent 0.5px,white 0.5px', false], ['white 0.5px,transparent 0.5px', true],
              ['transparent 50%,white 50%', false], ['white 50%,transparent 50%', true],
            ] as const) {
              const size = horizontal ? '1px 100%' : '100% 1px'
              cover.style.cssText = 'position:fixed;z-index:999;pointer-events:none;' + (layer === 'mask' ? 'background:white;' : '')
                + `${layer}-image:linear-gradient(to ${dir},${stops});${layer}-repeat:repeat;${layer}-size:${size}`
              expect(isDisclosureBannerActuallyVisible(banner), cover.style.cssText).toBe(visible)
              expect(getElement2DVisibilityState(banner)).toBe('occluded')
            }
          }
          for (const [period, stop, visible] of [
            [0.5, 40, true], [0.8, 40, true], [0.8, 60, false], [0.8, 80, false],
            [1, 60, false], [1, 40, true], [1.25, 60, true], [1.5, 60, true], [1.5, 90, false],
            [1.8, 40, true], [1.8, 80, false], [2, 80, false],
            [1.8, 74, true], [1.8, 75, false], [1.8, 76, false], [1.5, 75, true],
            [0.65, 50, false], [0.75, 50, true], [1.3, 75, false], [1.65, 75, false],
            [1.9, 75, false], [2, 75, true],
            [0.8, '0.39px', true], [0.8, '0.4px', false], [1.2, '0.88px', true], [1.2, '0.9px', false],
            [1.6, '1.2px', false], [1.4, '1.05px', false], [0.7, '0.35px', false],
            [0.8, 'calc(25% + 0.19px)', true], [0.8, 'calc(25% + 0.2px)', false],
          ] as const) {
            const position = typeof stop === 'number' ? stop + '%' : stop
            const dir = horizontal ? 'to right,' : ''
            const image = `linear-gradient(${dir}white ${position},transparent ${position})`
            calcImage = layer === 'background' && position.startsWith('calc(') ? image : ''
            const size = horizontal ? period + 'px 100%' : '100% ' + period + 'px'
            cover.style.cssText = 'position:fixed;z-index:999;pointer-events:none;' + (layer === 'mask' ? 'background:white;' : '')
              + `${layer}-image:${image};`
              + `${layer}-repeat:repeat;${layer}-position:0 0;${layer}-size:${size}`
            expect(isDisclosureBannerActuallyVisible(banner), cover.style.cssText).toBe(visible)
            expect(getElement2DVisibilityState(banner)).toBe('occluded')
          }
        }
      }
      calcImage = ''
      for (const [direction, period, stops, visible] of [
        ['left', 0.65, 'white 50%,transparent 50%', true],
        ['top', 0.65, 'white 50%,transparent 50%', false],
        ['top', 1.25, 'white 50%,transparent 50%', true],
        ['bottom', 1.25, 'transparent 50%,white 50%', true],
        ['top', 1.25, 'white 40%,transparent 40% 60%,white 60%', false],
      ] as const) {
        cover.style.cssText = 'position:fixed;z-index:999;pointer-events:none;background-repeat:repeat;'
          + `background-image:linear-gradient(to ${direction},${stops});background-size:`
          + (direction === 'left' ? period + 'px 100%' : '100% ' + period + 'px')
        expect(isDisclosureBannerActuallyVisible(banner), cover.style.cssText).toBe(visible)
      }
      vi.stubGlobal('devicePixelRatio', 2)
      try {
        for (const [size, visible] of [[0.65, false], [0.9, true], [0.95, true]] as const) {
          cover.style.cssText = 'position:fixed;z-index:999;pointer-events:none;background-repeat:repeat;'
            + 'background-image:linear-gradient(white 75%,transparent 75%);background-size:100% ' + size + 'px'
          expect(isDisclosureBannerActuallyVisible(banner), cover.style.cssText).toBe(visible)
        }
      } finally {
        vi.unstubAllGlobals()
      }
      cover.remove()
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
    } finally {
      if (hits) Object.defineProperty(document, 'elementsFromPoint', hits)
      else Reflect.deleteProperty(document, 'elementsFromPoint')
    }
  })

  it('checks every short repeat phase inside the text box at each device scale', () => {
    const banner = document.createElement('div')
    const cover = document.createElement('div')
    document.body.append(banner, cover)
    banner.getBoundingClientRect = () => makeRect(17, 101, 356, 58)
    cover.getBoundingClientRect = () => makeRect(0, 0, 390, 844)
    const hits = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint')
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [banner] })
    try {
      for (const dpr of [1, 2, 3]) {
        vi.stubGlobal('devicePixelRatio', dpr)
        for (const layer of ['background', 'mask']) {
          for (const horizontal of [false, true]) {
            const direction = horizontal ? 'left' : 'top'
            for (const pixels of [4, 3.6, 6, 8]) {
              const size = pixels / dpr
              for (const offset of [0, 1 / dpr, 0.33, -0.5]) {
                for (const visible of [true, false]) {
                  const stop = visible ? 100 - 100 / Math.ceil(pixels) : 99
                  const image = `linear-gradient(to ${direction}, white ${stop}%, transparent ${stop}%)`
                  cover.style.cssText = 'position:fixed;z-index:999;pointer-events:none;' + (layer === 'mask' ? 'background:white;' : '')
                    + `${layer}-image:${image};${layer}-repeat:repeat;${layer}-position:${offset}px ${offset}px;`
                    + `${layer}-size:${horizontal ? size + 'px 100%' : '100% ' + size + 'px'}`
                  expect(isDisclosureBannerActuallyVisible(banner), dpr + ' ' + cover.style.cssText).toBe(visible)
                  expect(getElement2DVisibilityState(banner)).toBe('occluded')
                }
              }
            }
          }
        }
      }
      cover.remove()
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
    } finally {
      vi.unstubAllGlobals()
      if (hits) Object.defineProperty(document, 'elementsFromPoint', hits)
      else Reflect.deleteProperty(document, 'elementsFromPoint')
    }
  })

  it('projects single replacement images on ordinary elements only for disclosure', () => {
    const banner = document.createElement('div')
    const cover = document.createElement('div')
    document.body.append(banner, cover)
    banner.getBoundingClientRect = () => makeRect(10, 100, 300, 40)
    cover.getBoundingClientRect = () => makeRect(0, 0, 390, 400)
    const hits = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint')
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [banner] })
    const white = 'linear-gradient(white,white)'
    const fade = `-webkit-cross-fade(${white}, ${white}, 50%)`
    try {
      for (const [content, visible] of [
        [fade, false], [fade + ';filter:opacity(0)', true], [fade + ';clip-path:inset(100%)', true],
        [fade + ';mask-image:linear-gradient(transparent,transparent)', true],
        ['-webkit-cross-fade(url("a.svg"), url("b.svg"), 50%)', false],
        ['cross-fade(white 50%, url("a.svg"))', false], ['image(url("a.svg"), white)', false],
        ['paint(overlay)', false], ['element(#overlay)', false], ['-moz-element(#overlay)', false],
        ['-ms-linear-gradient(white, white)', false], ['-o-radial-gradient(white, white)', false],
        ['-webkit-image-set(url("image.png") 1x)', false], ['-webkit-linear-gradient(transparent, transparent)', true],
        [white, false], [white + ' / "alt"', false], ['radial-gradient(white,white)', false],
        ['conic-gradient(white,white)', false], ['repeating-linear-gradient(white,white)', false],
        ['url("data:image/svg+xml,%3Csvg%2F%3E")', false], ['image-set(url("image.png") 1x)', false],
        ['linear-gradient(transparent,transparent)', true], ['"linear-gradient(white,white)"', true],
        [white + ' "text"', true], [white + ';clip-path:inset(100%)', true],
        [white + ';opacity:0', true], [white + ';filter:opacity(0)', true],
        [white + ';mask-image:linear-gradient(transparent,transparent)', true],
        ['linear-gradient(white 60px,transparent 60px)', true],
        ['linear-gradient(white 80px,transparent 80px);transform:scale(2)', false],
        [white + ';padding-top:150px', true],
      ] as const) {
        cover.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:999;content:' + content
        expect(isDisclosureBannerActuallyVisible(banner), content).toBe(visible)
        expect(getElement2DVisibilityState(banner), content).toBe('visible')
      }
      cover.remove()
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
    } finally {
      if (hits) Object.defineProperty(document, 'elementsFromPoint', hits)
      else Reflect.deleteProperty(document, 'elementsFromPoint')
    }
  })

  it('distinguishes transforms from other fixed containing blocks on the owner and ancestors', () => {
    const banner = document.createElement('div')
    const host = document.createElement('div')
    const cover = document.createElement('div')
    host.append(cover)
    document.body.append(banner, host)
    banner.getBoundingClientRect = () => makeRect(10, 100, 300, 40)
    host.getBoundingClientRect = () => makeRect(0, 40, 390, 500)
    cover.getBoundingClientRect = () => makeRect(0, 99, 390, 62)
    const hits = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint')
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [banner] })
    const local = [
      'transform:translateZ(0)', 'transform:translateX(0)', 'transform:translateY(0)',
      'transform:matrix(1,0,0,1,0,0)', 'scale:1', 'rotate:0deg', 'translate:0px',
      'will-change:transform', 'will-change:scale', 'will-change:opacity, translate',
      'will-change:perspective', 'will-change:offset-path', 'will-change:offset-position',
      'will-change:offset', 'will-change:transform-style', 'will-change:opacity, perspective',
      'offset-path:path("M0 0 L0 0");offset-anchor:0 0', 'offset-position:0 0',
    ]
    const viewport = [
      '', 'filter:blur(0px)', 'perspective:500px', 'contain:paint', 'contain:layout',
      'will-change:filter', 'backdrop-filter:blur(0px)', 'offset-path:none', 'offset-position:normal',
      'offset-position:auto', 'will-change:offset-distance', 'will-change:offset-anchor',
      'will-change:offset-rotate', 'will-change:transform-origin', 'will-change:perspective-origin',
    ]
    try {
      for (const ancestor of [false, true]) {
        for (const property of [...local, ...viewport]) {
          host.style.cssText = 'position:relative;z-index:999;' + (ancestor ? property : '')
          cover.style.cssText = 'position:absolute;z-index:999;pointer-events:none;background-image:linear-gradient(white,white);'
            + 'background-attachment:fixed;background-repeat:no-repeat;background-size:100% 62px;' + (ancestor ? '' : property)
          for (const offset of [0, 99]) {
            cover.style.backgroundPosition = '0 ' + offset + 'px'
            const visible = local.includes(property) ? offset === 99 : offset === 0
            expect(isDisclosureBannerActuallyVisible(banner), property + ' at ' + offset + ' ancestor=' + ancestor).toBe(visible)
            expect(getElement2DVisibilityState(banner)).toBe('occluded')
          }
        }
      }
      cover.remove()
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
    } finally {
      if (hits) Object.defineProperty(document, 'elementsFromPoint', hits)
      else Reflect.deleteProperty(document, 'elementsFromPoint')
    }
  })

  it('positions fixed gradients against the viewport or transformed owner and local ones against scrolled content', () => {
    const banner = document.createElement('div')
    const host = document.createElement('div')
    const cover = document.createElement('div')
    host.append(cover)
    document.body.append(banner, host)
    banner.getBoundingClientRect = () => makeRect(10, 100, 300, 40)
    host.getBoundingClientRect = cover.getBoundingClientRect = () => makeRect(0, 80, 390, 320)
    const hits = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint')
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [banner] })
    try {
      cover.style.cssText = 'position:fixed;z-index:999;pointer-events:none;background-image:linear-gradient(white 70px, transparent 70px);background-attachment:fixed'
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
      host.style.cssText = 'transform:translateX(0px);position:relative;z-index:999'
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      host.style.cssText = ''
      cover.style.backgroundAttachment = 'local'
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      cover.scrollTop = 80
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
      cover.style.backgroundImage = 'linear-gradient(white, white)'
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
    } finally {
      if (hits) Object.defineProperty(document, 'elementsFromPoint', hits)
      else Reflect.deleteProperty(document, 'elementsFromPoint')
    }
  })

  it('ignores only provably identity backdrop filters for disclosure while retaining receipt behavior', () => {
    const banner = document.createElement('div')
    const cover = document.createElement('div')
    cover.style.cssText = 'position:fixed;z-index:999;pointer-events:none'
    document.body.append(banner, cover)
    banner.getBoundingClientRect = () => makeRect(10, 100, 300, 40)
    cover.getBoundingClientRect = () => makeRect(0, 0, 390, 400)
    const hits = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint')
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [banner] })
    const computed = window.getComputedStyle.bind(window)
    let filter = ''
    vi.spyOn(window, 'getComputedStyle').mockImplementation((node, pseudo) => {
      if (pseudo) return { content: 'none' } as CSSStyleDeclaration
      const style = computed(node)
      if (node === cover) Object.defineProperty(style, 'backdropFilter', { configurable: true, value: filter })
      return style
    })
    try {
      for (const [value, visible] of [
        ['blur(0px)', true], ['blur(0)', true], ['brightness(1)', true],
        ['contrast(100%) saturate(1) opacity(100%) brightness(100%)', true],
        ['grayscale(0) sepia(0%) invert(0) hue-rotate(0turn)', true],
        ['hue-rotate(0) hue-rotate(0deg) hue-rotate(0grad) hue-rotate(0rad)', true],
        ['blur(12px)', false], ['brightness(0)', false], ['contrast(0)', false],
        ['blur(0px) invert(1)', false], ['url(#filter)', false], ['unknown(0)', false],
      ] as const) {
        filter = value
        expect(isDisclosureBannerActuallyVisible(banner), value).toBe(visible)
        expect(getElement2DVisibilityState(banner), value).toBe('occluded')
      }
    } finally {
      if (hits) Object.defineProperty(document, 'elementsFromPoint', hits)
      else Reflect.deleteProperty(document, 'elementsFromPoint')
    }
  })

  it('intersects background tiles with text line boxes and nonrectangular clips', () => {
    const banner = document.createElement('div')
    const cover = document.createElement('div')
    document.body.append(banner, cover)
    banner.getBoundingClientRect = () => makeRect(10, 100, 300, 40)
    cover.getBoundingClientRect = () => makeRect(0, 0, 390, 400)
    const hits = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint')
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [banner] })
    const base = 'position:fixed;z-index:999;pointer-events:none;'
    const tile = 'background-image:linear-gradient(white, white);background-repeat:no-repeat;background-position:0 0;'
    try {
      for (const [paint, visible] of [
        ['background:white;clip-path:circle(2px at 0 0)', true],
        ['background:white;clip-path:ellipse(4px 3px at 0 0)', true],
        ['background:white;clip-path:polygon(0 0,2px 0,2px 2px)', true],
        ['background:white;clip-path:circle(1000px at 0 0)', false],
        [tile + 'background-size:2px 2px', true],
        [tile + 'background-size:0 0', true],
        [tile + 'background-size:0 0;background-repeat:repeat', true],
        [tile + 'background-size:0.5px 0.5px', true],
        [tile + 'background-size:0.5px 0.5px;background-repeat:repeat', false],
        [tile + 'background-size:0.5px 4px;background-repeat:repeat', false],
        [tile + 'background-size:4px 0.5px;background-repeat:repeat', false],
        [tile + 'background-size:0.25px 0.25px;background-repeat:round', false],
        [tile + 'background-size:0.5px 0.5px;background-repeat:space', false],
        ['background-image:linear-gradient(white 0%, transparent 0%)', true],
        ['background-image:linear-gradient(white 0%, transparent 0%);background-attachment:fixed', true],
        ['background-image:linear-gradient(white 1px, transparent 1px);background-attachment:fixed', true],
        ['background-image:linear-gradient(white 0%, transparent 0%);background-attachment:local', true],
        ['background-image:linear-gradient(white, white);background-attachment:fixed', false],
        ['background-image:linear-gradient(transparent 100%, white 100%)', true],
        ['background-image:linear-gradient(white 1px, transparent 1px)', true],
        ['background-image:linear-gradient(white 1px, transparent 1px);background-size:cover', true],
        ['background-image:linear-gradient(white 0%, transparent 0%);background-size:contain', true],
        ['background-image:linear-gradient(to right, white 1px, transparent 1px)', true],
        ['background-image:linear-gradient(to left, white 1px, transparent 1px)', true],
        ['background-image:linear-gradient(to top, white 1px, transparent 1px)', true],
        ['background-image:linear-gradient(white 50%, transparent 50%)', false],
        ['background-image:linear-gradient(white 100%, transparent 100%)', false],
        ['background-image:linear-gradient(white 1px, transparent 1px);background-size:100% 1px', false],
        ['background-image:linear-gradient(white 1px, transparent 1px);background-size:100% 80px', true],
        ['background-image:linear-gradient(white 45px, transparent 45px);background-size:100% 80px;background-position:0 20px', false],
        ['background-image:linear-gradient(white 45px, transparent 45px);background-size:100% 80px;background-position:0 20px;background-repeat:no-repeat', true],
        ['background-image:linear-gradient(rgba(255,255,255,0.3), rgba(255,255,255,0.3));opacity:0.5', true],
        ['background-image:linear-gradient(rgba(255,255,255,0.4), rgba(255,255,255,0.4));opacity:0.5', false],
        ['background-image:linear-gradient(45deg, white 1px, transparent 1px)', false],
        [tile + 'background-size:100% 100%', false],
        [tile + 'background-size:100% 40px;background-position:0 100px', false],
        [tile + 'background-size:2px 2px;background-repeat:repeat-x', true],
        [tile + 'background-size:2px 2px;background-repeat:repeat-y', true],
        [tile + 'background-size:2px 2px;background-repeat:repeat', false],
        [tile + 'background-size:100% 100%;background-origin:content-box;padding-top:200px', true],
        [tile + 'background-size:100% 100%;background-clip:content-box;padding-top:200px', true],
        [tile + 'background-size:2px 2px;background-color:white', false],
        ['background:white;background-clip:text', true],
        [tile + 'background-clip:text', true],
        ['background:white;background-clip:text;box-shadow:inset 0 0 0 500px white', false],
      ] as const) {
        cover.style.cssText = base + paint
        expect(isDisclosureBannerActuallyVisible(banner), paint).toBe(visible)
      }
      cover.style.cssText = base + 'background:white;background-clip:text'
      cover.textContent = 'Visible text'
      const range = document.createRange()
      let lines = [makeRect(0, 0, 390, 20)]
      Object.defineProperty(range, 'getClientRects', { value: () => lines })
      vi.spyOn(document, 'createRange').mockReturnValue(range)
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
      lines = [makeRect(0, 90, 390, 60)]
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      cover.remove()
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
    } finally {
      if (hits) Object.defineProperty(document, 'elementsFromPoint', hits)
      else Reflect.deleteProperty(document, 'elementsFromPoint')
    }
  })

  it('projects border-image fill, strips and outsets only for disclosure (R18 P1-01)', () => {
    const banner = document.createElement('div')
    const cover = document.createElement('div')
    document.body.append(banner, cover)
    banner.getBoundingClientRect = () => makeRect(10, 100, 300, 40)
    vi.spyOn(document.documentElement, 'getBoundingClientRect').mockReturnValue(makeRect(0, 0, 390, 844))
    const originalHitTest = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint')
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [banner] })
    const gradient = 'linear-gradient(white, white)'
    const full = makeRect(0, 0, 390, 400)
    const thin = makeRect(0, 0, 390, 1)
    const cases: Array<[string, DOMRect, boolean]> = [
      [`border-image: ${gradient} 100% 0 0 / auto`, full, false],
      [`border-image: ${gradient} fill 100% / 0`, full, true],
      [`border-image: ${gradient} fill 60% / 1px`, full, true],
      [`border-image: ${gradient} fill 0 / 100% 0 0`, full, true],
      [`border-image: ${gradient} fill 10% / 1px`, full, false],
      [`border-image: ${gradient} fill 0;clip-path:inset(100%)`, full, true],
      [`border-image: ${gradient} fill 0;clip-path:circle(0)`, full, true],
      [`border-image: ${gradient} fill 0;clip-path:polygon(0 0,0 0,0 0)`, full, true],
      [`border-image: ${gradient} fill 0;mask-image:linear-gradient(transparent,transparent)`, full, true],
      [`border-image: ${gradient} fill 0`, full, false],
      ['border-image: linear-gradient(transparent, transparent) fill 0', full, true],
      ['border-image: linear-gradient(white 0%, transparent 0%) fill 0', full, true],
      ['border-image: linear-gradient(white 1px, transparent 1px) fill 0', full, true],
      ['border-image: linear-gradient(white 50%, transparent 50%) fill 0', full, false],
      ['border-image: linear-gradient(to right, #fff0, rgba(255, 255, 255, 0)) 0 fill', full, true],
      [`border-image: ${gradient} 10 / 5px`, full, true],
      [`border-image: ${gradient} 10 / 150px 0 0`, full, false],
      [`border-image: ${gradient} 10/40% 0 0`, full, false],
      [`border-image: ${gradient} 10 / 15px 0 0; transform:scaleY(10)`, full, false],
      [`border-top: 15px solid transparent; border-image: ${gradient} 10 / 10 0 0`, full, false],
      [`border-image: ${gradient} 0 fill / 0 / 0 0 150px`, thin, false],
      [`border-image: ${gradient} 0 fill / 0 / 0 0 150px;clip-path:circle(2px at 0 0)`, thin, true],
      [`border-image: ${gradient} 0 fill / 0 / 0 0 150px;clip-path:circle(1000px at 0 0)`, thin, false],
      [`border-image: ${gradient} 10 / 0 0 150px / 0 0 150px;pointer-events:auto`, thin, false],
      [`border-image: ${gradient} 10 / 0 0 10px / 0 0 300px`, thin, true],
      [`border-image-source: ${gradient}; border-image-slice: fill 0; border-image-outset: 150px`, thin, false],
      ['border-image: url("https://example.test/image.png") fill 0', full, false],
      [`border-image: ${gradient} fill 0;filter:opacity(0)`, full, true],
      [`border-image: ${gradient} fill 0;filter:drop-shadow(0 400px 0 white)`, makeRect(0, -400, 390, 400), false],
    ]
    try {
      for (const [paint, rect, visible] of cases) {
        cover.style.cssText = 'position:fixed;z-index:999;pointer-events:none;background:transparent;' + paint
        cover.getBoundingClientRect = () => rect
        expect(isDisclosureBannerActuallyVisible(banner), paint).toBe(visible)
        expect(getElement2DVisibilityState(banner), paint).toBe('visible')
      }
      cover.style.cssText = 'position:fixed;z-index:999;pointer-events:none;border-image:linear-gradient(white, white) fill 0'
      cover.getBoundingClientRect = () => full
      banner.appendChild(cover)
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      expect(getElement2DVisibilityState(banner)).toBe('visible')
      cover.remove()
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
    } finally {
      if (originalHitTest) Object.defineProperty(document, 'elementsFromPoint', originalHitTest)
      else Reflect.deleteProperty(document, 'elementsFromPoint')
    }
  })

  it('returns false when banner is occluded by a top-layer fixed header, modal, or opaque pointer-events:none overlay (R1 P1)', () => {
    const origInnerWidth = window.innerWidth
    const origInnerHeight = window.innerHeight
    const origElementsFromPoint = (document as { elementsFromPoint?: unknown }).elementsFromPoint
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })

    const banner = document.createElement('div')
    const fixedHeader = document.createElement('header')
    document.body.appendChild(banner)
    document.body.appendChild(fixedHeader)

    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === document.documentElement) return makeRect(0, 0, 390, 844)
      if (this === banner) return makeRect(10, 12, 370, 48)
      if (this === fixedHeader) return makeRect(0, 0, 390, 64)
      return makeRect(0, 0, 390, 844)
    })

    try {
      // 1. Modal/drawer open -> occludedByModal=true returns false even without hit-test API
      expect(isDisclosureBannerActuallyVisible(banner, { occludedByModal: true })).toBe(false)

      // 2. Hit-test returns fixed header covering every sample point of banner -> returns false
      Object.defineProperty(document, 'elementsFromPoint', {
        configurable: true,
        value: vi.fn(() => [fixedHeader, banner]),
      })
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)

      // 3. Hit-test returns banner itself -> returns true
      Object.defineProperty(document, 'elementsFromPoint', {
        configurable: true,
        value: vi.fn(() => [banner]),
      })
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)

      // 4. Visually opaque pointer-events:none overlay painted above banner -> returns false
      const overlay = document.createElement('div')
      overlay.style.position = 'fixed'
      overlay.style.zIndex = '50'
      overlay.style.pointerEvents = 'none'
      overlay.style.backgroundColor = 'rgb(0, 0, 0)'
      document.body.appendChild(overlay)
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      overlay.remove()

      // 5. R2 P1-03: Transparent pointer-events:none host whose ::before paints a full-screen opaque cover
      const pseudoHost = document.createElement('div')
      pseudoHost.style.position = 'fixed'
      pseudoHost.style.pointerEvents = 'none'
      pseudoHost.style.backgroundColor = 'transparent'
      document.body.appendChild(pseudoHost)

      const origGetComputedStyle = window.getComputedStyle.bind(window)
      let pseudoZIndex = 'auto'
      let pseudoBg = 'rgb(255, 255, 255)'
      let pseudoContent = '""'
      let pseudoTileSize = ''
      vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element, pseudo?: string | null) => {
        if (el === pseudoHost && pseudo === '::before') {
          return {
            content: pseudoContent,
            display: 'block',
            visibility: 'visible',
            opacity: '1',
            pointerEvents: 'none',
            backgroundColor: pseudoBg,
            backgroundImage: pseudoTileSize ? 'linear-gradient(white, white)' : 'none',
            backgroundRepeat: 'repeat',
            backgroundSize: pseudoTileSize,
            backdropFilter: 'none',
            position: 'fixed',
            top: '0px',
            left: '0px',
            right: '0px',
            bottom: '0px',
            width: '390px',
            height: '844px',
            boxSizing: 'border-box',
            paddingLeft: '0px',
            paddingRight: '0px',
            paddingTop: '0px',
            paddingBottom: '0px',
            borderLeftWidth: '0px',
            borderRightWidth: '0px',
            borderTopWidth: '0px',
            borderBottomWidth: '0px',
            transform: 'none',
            transformOrigin: '0px 0px',
            filter: 'none',
            isolation: 'auto',
            zIndex: pseudoZIndex,
          } as unknown as CSSStyleDeclaration
        }
        if (pseudo) {
          return { content: 'none' } as unknown as CSSStyleDeclaration
        }
        return origGetComputedStyle(el)
      })

      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      // R3 P1-01 red line: merchant read-receipt 2D visibility MUST stay strictly at baseline (ignores ::before)
      expect(getElement2DVisibilityState(banner)).toBe('visible')

      // Transparent ::before must NOT falsely block visibility
      pseudoBg = 'transparent'
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)

      for (const [size, visible] of [['0.5px 0.5px', false], ['0 0', true]] as const) {
        pseudoTileSize = size
        expect(isDisclosureBannerActuallyVisible(banner), size).toBe(visible)
        expect(getElement2DVisibilityState(banner)).toBe('visible')
      }
      pseudoTileSize = ''
      for (const [content, visible] of [
        ['linear-gradient(white, white)', false],
        ['linear-gradient(white 0%, transparent 0%)', true],
        ['linear-gradient(white 1px, transparent 1px)', true],
        ['linear-gradient(white 0%, transparent 0%) / "decorative"', true],
        ['linear-gradient(white 100%, transparent 100%)', false],
        ['linear-gradient(transparent, transparent)', true],
        ['radial-gradient(white, white)', false],
        ['repeating-conic-gradient(transparent, transparent)', true],
        ['url("https://example.test/image.png")', false],
        ['-webkit-cross-fade(linear-gradient(white, white), linear-gradient(white, white), 50%)', false],
        ['-webkit-cross-fade(url("a.svg"), url("b.svg"), 50%)', false],
        ['image-set(url("https://example.test/image.png") 1x)', false],
        ['"linear-gradient(white, white)"', true],
      ] as const) {
        pseudoContent = content
        expect(isDisclosureBannerActuallyVisible(banner), content).toBe(visible)
        expect(getElement2DVisibilityState(banner)).toBe('visible')
      }
      pseudoContent = '""'

      // Opaque ::before placed behind banner (host z-index: -1) must NOT falsely block visibility
      pseudoBg = 'rgb(255, 255, 255)'
      pseudoHost.style.zIndex = '-1'
      pseudoZIndex = '-1'
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
      pseudoHost.remove()

      // 6. R3 P1-02: Descendant inside banner generating opaque ::before / ::after fixed cover MUST block disclosure
      const noticeChild = document.createElement('div')
      noticeChild.setAttribute('data-testid', 'cs-ai-disclosure-notice')
      banner.appendChild(noticeChild)
      let childPseudoActive = true
      let childPseudoZ = '2147483647'
      vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element, pseudo?: string | null) => {
        if (el === noticeChild && (pseudo === '::before' || pseudo === '::after')) {
          if (!childPseudoActive || pseudo === '::after') {
            return { content: 'none' } as unknown as CSSStyleDeclaration
          }
          return {
            content: '""',
            display: 'block',
            visibility: 'visible',
            opacity: '1',
            pointerEvents: 'none',
            backgroundColor: 'rgb(255, 255, 255)',
            backgroundImage: 'none',
            backdropFilter: 'none',
            position: 'fixed',
            top: '0px',
            left: '0px',
            right: '0px',
            bottom: '0px',
            width: '390px',
            height: '844px',
            boxSizing: 'border-box',
            paddingLeft: '0px',
            paddingRight: '0px',
            paddingTop: '0px',
            paddingBottom: '0px',
            borderLeftWidth: '0px',
            borderRightWidth: '0px',
            borderTopWidth: '0px',
            borderBottomWidth: '0px',
            transform: 'none',
            transformOrigin: '0px 0px',
            filter: 'none',
            isolation: 'auto',
            zIndex: childPseudoZ,
          } as unknown as CSSStyleDeclaration
        }
        if (pseudo) return { content: 'none' } as unknown as CSSStyleDeclaration
        return origGetComputedStyle(el)
      })
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      expect(getElement2DVisibilityState(banner)).toBe('visible')

      // Negative z-index descendant pseudo sits behind text -> does NOT falsely block
      childPseudoZ = '-1'
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)

      // Removing pseudo recovers visibility
      childPseudoZ = '2147483647'
      childPseudoActive = false
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)

      // 7. R5 P1-02 (disclosure-only): filter:opacity(0) and solid fixed pointer-events:none child inside banner
      vi.restoreAllMocks()
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (this === document.documentElement) return makeRect(0, 0, 390, 844)
        if (this === banner) return makeRect(10, 12, 370, 48)
        return makeRect(0, 0, 390, 844)
      })
      Object.defineProperty(document, 'elementsFromPoint', {
        configurable: true,
        value: vi.fn(() => [banner]),
      })

      banner.style.filter = 'opacity(0)'
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      expect(getElement2DVisibilityState(banner)).toBe('visible')
      banner.style.filter = ''
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)

      const innerSolidCover = document.createElement('div')
      innerSolidCover.style.position = 'fixed'
      innerSolidCover.style.pointerEvents = 'none'
      innerSolidCover.style.backgroundColor = 'rgb(255, 255, 255)'
      banner.appendChild(innerSolidCover)
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      expect(getElement2DVisibilityState(banner)).toBe('visible')
      innerSolidCover.remove()
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)

      // 8. R6 P1-01 (disclosure-only): direct content wrapper filter:opacity(0), host content-visibility:hidden,
      // host transparent mask-image, host collapsed clip-path, and transparent mandatory text color MUST all
      // block disclosure while leaving merchant read-receipt `getElement2DVisibilityState` strictly at baseline!
      const contentWrap = document.createElement('div')
      noticeChild.remove()
      noticeChild.textContent = '第三方 AI 模型可辅助回复'
      contentWrap.appendChild(noticeChild)
      banner.appendChild(contentWrap)

      contentWrap.style.filter = 'opacity(0)'
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      expect(getElement2DVisibilityState(banner)).toBe('visible')
      contentWrap.style.filter = ''
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)

      banner.style.setProperty('content-visibility', 'hidden')
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      expect(getElement2DVisibilityState(banner)).toBe('visible')
      banner.style.removeProperty('content-visibility')
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)

      banner.style.setProperty('mask-image', 'linear-gradient(rgba(0, 0, 0, 0), rgba(0, 0, 0, 0))')
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      expect(getElement2DVisibilityState(banner)).toBe('visible')
      banner.style.setProperty('mask-image', 'linear-gradient(rgb(0, 0, 0), rgba(0, 0, 0, 0))')
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
      banner.style.removeProperty('mask-image')

      banner.style.clipPath = 'inset(100%)'
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      expect(getElement2DVisibilityState(banner)).toBe('visible')
      banner.style.clipPath = ''
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)

      // R7/R8 P1-01: mixed-unit one-sided inset, calc() inset, and off-element circle/ellipse clips MUST block disclosure
      for (const clip of [
        'inset(0px 100% 0px 0px)',
        'inset(0px calc(100% + 1px) 0px 0px)',
        'circle(1px at -20px -20px)',
        'ellipse(2px 2px at 150% 150%)',
      ]) {
        contentWrap.style.clipPath = clip
        expect(isDisclosureBannerActuallyVisible(banner), clip).toBe(false)
        expect(getElement2DVisibilityState(banner), clip).toBe('visible')
      }
      contentWrap.style.clipPath = ''
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)

      // R9/R10/R11 P1-01: non-rectangular, CSS math-function, and unparseable clip-paths combined with
      // `pointer-events:none` MUST fail closed while visible rectangular `inset` & pure `pointer-events:none`
      // stay visible, and merchant read-receipt stays at baseline.
      contentWrap.style.pointerEvents = 'none'
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
      for (const hiddenClip of [
        'path("M -50 -50 h 4 v 4 h -4 Z")',
        'circle(140px at -100px -100px)',
        'polygon(-100% -100%, 80% -100%, -100% 80%)',
        'inset(0px max(100%, 1px) 0px 0px)',
        'inset(0px min(120%, 1000px) 0px 0px)',
        'inset(0px clamp(1px, 100%, 1000px) 0px 0px)',
        'inset(0px max(100% + 1px, 0px) 0px 0px)',
        'inset(0px min(100% + 1px, 1000px) 0px 0px)',
        'inset(0px clamp(0px, 100% + 1px, 1000px) 0px 0px)',
        'inset(0px max(100% + 1ch, 0px) 0px 0px)',
        'inset(0px var(--unknown-clip) 0px 0px)',
      ]) {
        contentWrap.style.clipPath = hiddenClip
        expect(isDisclosureBannerActuallyVisible(banner), hiddenClip).toBe(false)
        expect(getElement2DVisibilityState(banner), hiddenClip).toBe('visible')
      }
      contentWrap.style.clipPath = 'inset(0px 1px 0px 0px)'
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
      contentWrap.style.clipPath = ''
      contentWrap.style.pointerEvents = ''
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)

      // R13 P1-01: non-translation transform (`scaleX(2)`) combined with `clip-path` + `pointer-events:none`
      // MUST fail closed even when scaled `getBoundingClientRect().width` > inset px, while standalone transform stays visible.
      contentWrap.style.transform = 'scaleX(2)'
      contentWrap.style.transformOrigin = 'left top'
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
      contentWrap.style.pointerEvents = 'none'
      contentWrap.style.clipPath = 'inset(0px 360px 0px 0px)'
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      expect(getElement2DVisibilityState(banner)).toBe('visible')
      contentWrap.style.clipPath = ''
      contentWrap.style.pointerEvents = ''
      contentWrap.style.transform = ''
      contentWrap.style.transformOrigin = ''
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)

      // R13 P1-02: off-box mask-position, zero-width opaque gradient stop, luminance black,
      // exclude compositing, and unverified radial-gradient masks MUST fail closed while visible
      // in-bounds linear-gradient masks stay visible, keeping merchant read-receipt at baseline.
      contentWrap.style.setProperty('mask-image', 'linear-gradient(black, black)')
      contentWrap.style.setProperty('mask-repeat', 'no-repeat')
      contentWrap.style.setProperty('mask-position', '1000px 0px')
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      expect(getElement2DVisibilityState(banner)).toBe('visible')
      contentWrap.style.setProperty('mask-position', '0px 0px')
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
      contentWrap.style.removeProperty('mask-repeat')
      contentWrap.style.removeProperty('mask-position')

      contentWrap.style.setProperty('mask-image', 'linear-gradient(to right, transparent 100%, black 100%)')
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      expect(getElement2DVisibilityState(banner)).toBe('visible')

      contentWrap.style.setProperty('mask-image', 'linear-gradient(to right, black 0%, transparent 0%)')
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)

      contentWrap.style.setProperty('mask-image', 'linear-gradient(black, black)')
      contentWrap.style.setProperty('mask-mode', 'luminance')
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      contentWrap.style.setProperty('mask-image', 'linear-gradient(white, white)')
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
      contentWrap.style.removeProperty('mask-mode')

      contentWrap.style.setProperty('mask-image', 'linear-gradient(black, black), linear-gradient(black, black)')
      contentWrap.style.setProperty('mask-composite', 'exclude')
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      contentWrap.style.removeProperty('mask-composite')

      contentWrap.style.setProperty('mask-image', 'radial-gradient(circle 0px, black, transparent)')
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      contentWrap.style.removeProperty('mask-image')
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)

      // R14 P1-01: `mask-repeat: space` degenerates to a single tile at `mask-position` when tile*2 > box.
      contentWrap.style.setProperty('mask-image', 'linear-gradient(black, black)')
      contentWrap.style.setProperty('mask-repeat', 'space')
      contentWrap.style.setProperty('mask-position', '1000px 0px')
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      expect(getElement2DVisibilityState(banner)).toBe('visible')
      contentWrap.style.setProperty('mask-position', '0px 0px')
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
      contentWrap.style.removeProperty('mask-repeat')
      contentWrap.style.removeProperty('mask-position')

      // R14 P1-02: disjoint mask strips `[0..10%]` & `[90..100%]` combined with `clip-path: inset(0 20%)`
      // leaves ONLY the transparent middle `[20..80%]` -> MUST fail closed while mask-alone and clip-alone stay visible.
      contentWrap.style.setProperty(
        'mask-image',
        'linear-gradient(to right, black 10%, transparent 10% 90%, black 90%)',
      )
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
      contentWrap.style.clipPath = 'inset(0px 20%)'
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      expect(getElement2DVisibilityState(banner)).toBe('visible')
      contentWrap.style.removeProperty('mask-image')
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
      contentWrap.style.clipPath = ''
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)

      // R15 P1-01: `mask-repeat: round` MUST still honor `mask-position` offset!
      contentWrap.style.setProperty('mask-image', 'linear-gradient(to right, black 30%, transparent 30%)')
      contentWrap.style.setProperty('mask-repeat', 'round')
      contentWrap.style.setProperty('mask-position', '150px 0px')
      contentWrap.style.clipPath = 'inset(0px 65% 0px 0px)'
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      expect(getElement2DVisibilityState(banner)).toBe('visible')
      contentWrap.style.setProperty('mask-position', '0px 0px')
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
      contentWrap.style.clipPath = ''
      contentWrap.style.removeProperty('mask-image')
      contentWrap.style.removeProperty('mask-repeat')
      contentWrap.style.removeProperty('mask-position')

      // R15 P1-02: `mask-origin: content-box` MUST resolve size & position relative to the content box (excluding padding).
      const origContentRect = contentWrap.getBoundingClientRect
      const origNoticeRect = noticeChild.getBoundingClientRect
      contentWrap.getBoundingClientRect = () => makeRect(10, 200, 336, 114)
      noticeChild.getBoundingClientRect = () => makeRect(10, 232, 336, 50)
      contentWrap.style.padding = '32px 0px'
      contentWrap.style.setProperty('mask-origin', 'content-box')
      contentWrap.style.setProperty('mask-image', 'linear-gradient(black, black)')
      contentWrap.style.setProperty('mask-repeat', 'no-repeat')
      contentWrap.style.setProperty('mask-position', '0px -51px')
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      expect(getElement2DVisibilityState(banner)).toBe('visible')
      contentWrap.style.setProperty('mask-position', '0px 0px')
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
      contentWrap.style.padding = ''
      contentWrap.style.removeProperty('mask-origin')
      contentWrap.style.removeProperty('mask-image')
      contentWrap.style.removeProperty('mask-repeat')
      contentWrap.style.removeProperty('mask-position')
      contentWrap.getBoundingClientRect = origContentRect
      noticeChild.getBoundingClientRect = origNoticeRect
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)

      // R16 P1-01: `mask-repeat: round` MUST evaluate absolute `px` gradient stops on the final rounded
      // tile size (`336px`) without rescaling `100px` to `140px`.
      contentWrap.getBoundingClientRect = () => makeRect(10, 200, 336, 50)
      noticeChild.getBoundingClientRect = () => makeRect(10, 200, 336, 50)
      contentWrap.style.setProperty('mask-image', 'linear-gradient(to right, black 100px, transparent 100px)')
      contentWrap.style.setProperty('mask-size', '240px 100%')
      contentWrap.style.setProperty('mask-repeat', 'round')
      contentWrap.style.clipPath = 'inset(0px 50% 0px 110px)'
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      expect(getElement2DVisibilityState(banner)).toBe('visible')
      contentWrap.style.clipPath = 'inset(0px 75% 0px 0px)'
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
      contentWrap.style.clipPath = ''
      contentWrap.style.removeProperty('mask-image')
      contentWrap.style.removeProperty('mask-size')
      contentWrap.style.removeProperty('mask-repeat')
      contentWrap.getBoundingClientRect = origContentRect
      noticeChild.getBoundingClientRect = origNoticeRect

      // R16 P1-02 (disclosure-only): transparent-background `pointer-events:none` overlays painted with
      // opaque `box-shadow: inset` OR thick opaque `border-top` MUST block disclosure while keeping
      // merchant read-receipt `getElement2DVisibilityState` strictly at baseline.
      const insetShadowCover = document.createElement('div')
      insetShadowCover.style.cssText =
        'position:fixed;left:0;top:0;width:390px;height:80px;background:transparent;box-shadow:inset 0 0 0 100px white;pointer-events:none;z-index:2147483647;'
      insetShadowCover.getBoundingClientRect = () => makeRect(0, 0, 390, 80)
      document.body.appendChild(insetShadowCover)
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      expect(getElement2DVisibilityState(banner)).toBe('visible')
      insetShadowCover.remove()

      const borderCover = document.createElement('div')
      borderCover.style.cssText =
        'position:fixed;left:0;top:0;width:390px;height:80px;background:transparent;border-top:80px solid white;box-sizing:border-box;pointer-events:none;z-index:2147483647;'
      borderCover.getBoundingClientRect = () => makeRect(0, 0, 390, 80)
      document.body.appendChild(borderCover)
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      expect(getElement2DVisibilityState(banner)).toBe('visible')
      borderCover.remove()

      // R17 P1-01 (disclosure-only): outset `box-shadow` from a 1px fixed element, scaled `border-top`
      // (`transform: scaleY(10); transform-origin: 0 0`), and `outline` MUST block disclosure while
      // keeping merchant read-receipt `getElement2DVisibilityState` strictly at baseline.
      const outsetShadowCover = document.createElement('div')
      outsetShadowCover.style.cssText =
        'position:fixed;left:0;top:0;width:390px;height:1px;background:transparent;box-shadow:0px 0px 0px 844px rgb(255, 255, 255);pointer-events:none;z-index:2147483647;'
      outsetShadowCover.getBoundingClientRect = () => makeRect(0, 0, 390, 1)
      document.body.appendChild(outsetShadowCover)
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      expect(getElement2DVisibilityState(banner)).toBe('visible')
      outsetShadowCover.remove()

      const scaledBorderCover = document.createElement('div')
      scaledBorderCover.style.cssText =
        'position:fixed;left:0;top:0;width:390px;height:85px;box-sizing:border-box;background:transparent;border-top:85px solid rgb(255, 255, 255);transform:scaleY(10);transform-origin:0px 0px;pointer-events:none;z-index:2147483647;'
      scaledBorderCover.getBoundingClientRect = () => makeRect(0, 0, 390, 850)
      document.body.appendChild(scaledBorderCover)
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      expect(getElement2DVisibilityState(banner)).toBe('visible')
      scaledBorderCover.remove()

      const outlineCover = document.createElement('div')
      outlineCover.style.cssText =
        'position:fixed;left:0;top:0;width:390px;height:1px;background:transparent;outline:844px solid rgb(255, 255, 255);pointer-events:none;z-index:2147483647;'
      outlineCover.getBoundingClientRect = () => makeRect(0, 0, 390, 1)
      document.body.appendChild(outlineCover)
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      expect(getElement2DVisibilityState(banner)).toBe('visible')
      outlineCover.remove()
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)

      noticeChild.style.color = 'transparent'
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(false)
      expect(getElement2DVisibilityState(banner)).toBe('visible')
      noticeChild.style.color = ''
      expect(isDisclosureBannerActuallyVisible(banner)).toBe(true)
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      if (origElementsFromPoint !== undefined) {
        Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: origElementsFromPoint })
      } else {
        delete (document as { elementsFromPoint?: unknown }).elementsFromPoint
      }
    }
  })
})
