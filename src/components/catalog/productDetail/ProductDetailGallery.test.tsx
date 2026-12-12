import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ThemeProvider } from '../../../lib/ThemeProvider'
import ProductDetailGallery from './ProductDetailGallery'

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

function dispatchPointer(
  target: Element,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel' | 'lostpointercapture',
  clientX: number,
  clientY: number,
  options: { pointerId?: number; isPrimary?: boolean; pointerType?: string } = {},
) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button: 0 })
  Object.defineProperties(event, {
    pointerId: { value: options.pointerId ?? 1 },
    isPrimary: { value: options.isPrimary ?? true },
    pointerType: { value: options.pointerType ?? 'touch' },
  })
  fireEvent(target, event)
}

const IMAGES = ['https://cdn.test/1.png', 'https://cdn.test/2.png', 'https://cdn.test/3.png']

describe('ProductDetailGallery mobile drag-follow and blur-bg optimization', () => {
  const originalMatchMedia = window.matchMedia

  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    Object.defineProperty(window, 'matchMedia', { value: originalMatchMedia, configurable: true, writable: true })
    vi.restoreAllMocks()
  })

  it('omits duplicate full-size blur-2xl backdrop img on mobile (<768px) while preserving it on desktop', () => {
    mockMobileMatchMedia(true)
    const { unmount } = render(
      <ProductDetailGallery
        productName="测试商品"
        images={IMAGES}
        activeImage={0}
        videoActive={false}
        onVideoActiveChange={vi.fn()}
        onShowImage={vi.fn()}
        onMove={vi.fn()}
        onOpenLightbox={vi.fn()}
      />,
    )
    expect(screen.queryByTestId('product-gallery-blur-bg')).toBeNull()
    unmount()

    mockMobileMatchMedia(false)
    render(
      <ProductDetailGallery
        productName="测试商品"
        images={IMAGES}
        activeImage={0}
        videoActive={false}
        onVideoActiveChange={vi.fn()}
        onShowImage={vi.fn()}
        onMove={vi.fn()}
        onOpenLightbox={vi.fn()}
      />,
    )
    expect(screen.getByTestId('product-gallery-blur-bg')).toBeInTheDocument()
  })

  it('follows horizontal drag 1:1, advances on >=48px swipe, and suppresses trailing lightbox click', () => {
    mockMobileMatchMedia(true)
    const onMove = vi.fn()
    const onOpenLightbox = vi.fn()
    render(
      <ProductDetailGallery
        productName="测试商品"
        images={IMAGES}
        activeImage={0}
        videoActive={false}
        onVideoActiveChange={vi.fn()}
        onShowImage={vi.fn()}
        onMove={onMove}
        onOpenLightbox={onOpenLightbox}
      />,
    )

    const stage = screen.getByTestId('product-gallery-stage')
    const mainImg = screen.getByTestId('product-gallery-main')

    dispatchPointer(stage, 'pointerdown', 240, 120)
    dispatchPointer(stage, 'pointermove', 85, 122)
    // True 1:1 follow even beyond 140px
    expect(mainImg.style.transform).toBe('translate3d(-155px, 0, 0)')

    dispatchPointer(stage, 'pointerup', 85, 122)
    expect(onMove).toHaveBeenCalledWith(1)
    expect(mainImg.style.transform).toBe('')

    // Trailing click after swipe must not open lightbox
    fireEvent.click(stage)
    expect(onOpenLightbox).not.toHaveBeenCalled()

    // Dragging out 30px and returning within 2px of start still suppresses trailing lightbox click
    dispatchPointer(stage, 'pointerdown', 200, 120)
    dispatchPointer(stage, 'pointermove', 170, 120)
    dispatchPointer(stage, 'pointermove', 198, 120)
    dispatchPointer(stage, 'pointerup', 198, 120)
    fireEvent.click(stage)
    expect(onMove).toHaveBeenCalledTimes(1)
    expect(onOpenLightbox).not.toHaveBeenCalled()

    // Plain tap opens lightbox
    fireEvent.click(stage)
    expect(onOpenLightbox).toHaveBeenCalledTimes(1)
  })

  it('does not apply mobile translate3d drag-follow or settle transitions on desktop (>=768px)', () => {
    mockMobileMatchMedia(false)
    const onMove = vi.fn()
    render(
      <ProductDetailGallery
        productName="测试商品"
        images={IMAGES}
        activeImage={0}
        videoActive={false}
        onVideoActiveChange={vi.fn()}
        onShowImage={vi.fn()}
        onMove={onMove}
        onOpenLightbox={vi.fn()}
      />,
    )

    const stage = screen.getByTestId('product-gallery-stage')
    const mainImg = screen.getByTestId('product-gallery-main')

    dispatchPointer(stage, 'pointerdown', 240, 120, { pointerType: 'mouse' })
    dispatchPointer(stage, 'pointermove', 210, 120, { pointerType: 'mouse' })
    expect(mainImg.style.transform).toBe('')
    dispatchPointer(stage, 'pointerup', 210, 120, { pointerType: 'mouse' })
    expect(mainImg.style.transition).toBe('')
    expect(onMove).not.toHaveBeenCalled()

    // Desktop drag >= 48px still advances image without visual drag-follow
    dispatchPointer(stage, 'pointerdown', 240, 120, { pointerType: 'mouse' })
    dispatchPointer(stage, 'pointermove', 160, 120, { pointerType: 'mouse' })
    expect(mainImg.style.transform).toBe('')
    dispatchPointer(stage, 'pointerup', 160, 120, { pointerType: 'mouse' })
    expect(onMove).toHaveBeenCalledWith(1)

    // Desktop drag that starts slightly vertical (-3, +12) before moving horizontally (-60, +12)
    // preserves release-displacement swipe semantics: advances image and suppresses lightbox click
    const onOpenLightbox = vi.fn()
    render(
      <ProductDetailGallery
        productName="测试商品2"
        images={IMAGES}
        activeImage={0}
        videoActive={false}
        onVideoActiveChange={vi.fn()}
        onShowImage={vi.fn()}
        onMove={onMove}
        onOpenLightbox={onOpenLightbox}
      />,
    )
    const stages = screen.getAllByTestId('product-gallery-stage')
    const stage2 = stages[1]
    const mainImgs = screen.getAllByTestId('product-gallery-main')
    const mainImg2 = mainImgs[1]

    dispatchPointer(stage2, 'pointerdown', 240, 120, { pointerType: 'mouse' })
    dispatchPointer(stage2, 'pointermove', 237, 132, { pointerType: 'mouse' })
    dispatchPointer(stage2, 'pointermove', 180, 132, { pointerType: 'mouse' })
    expect(mainImg2.style.transform).toBe('')
    dispatchPointer(stage2, 'pointerup', 180, 132, { pointerType: 'mouse' })
    fireEvent.click(stage2)
    expect(onMove).toHaveBeenCalledTimes(2)
    expect(onMove).toHaveBeenLastCalledWith(1)
    expect(onOpenLightbox).not.toHaveBeenCalled()

    // Desktop drag out 30px and return within 2px still suppresses trailing lightbox click
    dispatchPointer(stage2, 'pointerdown', 240, 120, { pointerType: 'mouse' })
    dispatchPointer(stage2, 'pointermove', 210, 120, { pointerType: 'mouse' })
    dispatchPointer(stage2, 'pointermove', 238, 120, { pointerType: 'mouse' })
    dispatchPointer(stage2, 'pointerup', 238, 120, { pointerType: 'mouse' })
    fireEvent.click(stage2)
    expect(onMove).toHaveBeenCalledTimes(2)
    expect(onOpenLightbox).not.toHaveBeenCalled()

    // Desktop drag crossing outside the stage edge (moves arrive on window, not stage)
    // and returning within 2px before releasing inside stage also suppresses lightbox click
    dispatchPointer(stage2, 'pointerdown', 112, 120, { pointerType: 'mouse' })
    const outMove1 = new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: 97, clientY: 120, button: 0 })
    Object.defineProperties(outMove1, { pointerId: { value: 1 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
    window.dispatchEvent(outMove1)
    const outMove2 = new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: 82, clientY: 120, button: 0 })
    Object.defineProperties(outMove2, { pointerId: { value: 1 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
    window.dispatchEvent(outMove2)
    dispatchPointer(stage2, 'pointermove', 110, 120, { pointerType: 'mouse' })
    dispatchPointer(stage2, 'pointerup', 110, 120, { pointerType: 'mouse' })
    fireEvent.click(stage2)
    expect(onMove).toHaveBeenCalledTimes(2)
    expect(onOpenLightbox).not.toHaveBeenCalled()

    // Subsequent ordinary click still opens lightbox
    dispatchPointer(stage2, 'pointerdown', 112, 120, { pointerType: 'mouse' })
    dispatchPointer(stage2, 'pointerup', 112, 120, { pointerType: 'mouse' })
    fireEvent.click(stage2)
    expect(onOpenLightbox).toHaveBeenCalledTimes(1)
  })

  it('settles smoothly without swiping on short drag, pointercancel, or vertical scroll, and ignores secondary lostpointercapture', () => {
    mockMobileMatchMedia(true)
    const onMove = vi.fn()
    render(
      <ProductDetailGallery
        productName="测试商品"
        images={IMAGES}
        activeImage={1}
        videoActive={false}
        onVideoActiveChange={vi.fn()}
        onShowImage={vi.fn()}
        onMove={onMove}
        onOpenLightbox={vi.fn()}
      />,
    )

    const stage = screen.getByTestId('product-gallery-stage')
    const mainImg = screen.getByTestId('product-gallery-main')

    // 1. Short horizontal drag (< 48px) settles back without moving
    dispatchPointer(stage, 'pointerdown', 200, 120)
    dispatchPointer(stage, 'pointermove', 170, 122)
    expect(mainImg.style.transform).toBe('translate3d(-30px, 0, 0)')
    dispatchPointer(stage, 'pointerup', 170, 122)
    expect(onMove).not.toHaveBeenCalled()
    expect(mainImg.style.transition).toContain('transform 220ms')
    act(() => {
      vi.advanceTimersByTime(250)
    })
    expect(mainImg.style.transform).toBe('')

    // 2. pointercancel mid-swipe (> 48px) never triggers onMove
    dispatchPointer(stage, 'pointerdown', 240, 120)
    dispatchPointer(stage, 'pointermove', 140, 120)
    dispatchPointer(stage, 'pointercancel', 140, 120)
    expect(onMove).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(250)
    })

    // 3. Vertical scroll yields cleanly without horizontal transform
    dispatchPointer(stage, 'pointerdown', 200, 100)
    dispatchPointer(stage, 'pointermove', 205, 160)
    expect(mainImg.style.transform).toBe('')
    dispatchPointer(stage, 'pointerup', 260, 160)
    expect(onMove).not.toHaveBeenCalled()

    // 4. Secondary finger lostpointercapture does not cancel primary drag
    dispatchPointer(stage, 'pointerdown', 120, 120, { pointerId: 1, isPrimary: true })
    dispatchPointer(stage, 'pointermove', 160, 120, { pointerId: 1, isPrimary: true })
    dispatchPointer(stage, 'lostpointercapture', 160, 120, { pointerId: 2, isPrimary: false })
    dispatchPointer(stage, 'pointermove', 200, 120, { pointerId: 1, isPrimary: true })
    dispatchPointer(stage, 'pointerup', 200, 120, { pointerId: 1, isPrimary: true })
    expect(onMove).toHaveBeenCalledWith(-1)
  })
})

describe('ProductDetailGallery mobile mixed video+image controls', () => {
  const originalMatchMedia = window.matchMedia
  const PROMO_VIDEO = { assetId: 'vid-1', durationMs: 12000, width: 1280, height: 720, hasAudio: true }

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', { value: originalMatchMedia, configurable: true, writable: true })
    vi.restoreAllMocks()
  })

  it('merges thumbnails and media pager into one compact row on mobile mixed gallery and keeps cover on video thumb', () => {
    mockMobileMatchMedia(true)
    const onVideoActiveChange = vi.fn()
    const onShowImage = vi.fn()
    const onMove = vi.fn()
    const onOpenLightbox = vi.fn()

    const { rerender } = render(
      <ProductDetailGallery
        productId={42}
        promoVideo={PROMO_VIDEO}
        productName="混合媒体商品"
        images={IMAGES}
        activeImage={0}
        videoActive={true}
        onVideoActiveChange={onVideoActiveChange}
        onShowImage={onShowImage}
        onMove={onMove}
        onOpenLightbox={onOpenLightbox}
      />,
    )

    const gallery = screen.getByTestId('product-gallery')
    expect(gallery).toHaveAttribute('data-has-video', 'true')
    expect(gallery).toHaveAttribute('data-mobile-mixed', 'true')
    expect(screen.getByTestId('product-gallery-mobile-controls')).toBeInTheDocument()
    expect(screen.getByTestId('product-gallery-media-counter')).toHaveTextContent('1 / 4')

    // Video thumbnail renders cover image with play overlay and preserves aria contract
    const videoThumb = screen.getByTestId('product-gallery-thumb-video')
    expect(videoThumb).toHaveAttribute('aria-label', '查看商品视频')
    expect(videoThumb).toHaveAttribute('aria-pressed', 'true')
    expect(videoThumb.querySelector('img')).toHaveAttribute('src', IMAGES[0])

    // Mobile video player runs in flat mode without blur-2xl or rounded-lg
    const videoFrame = screen.getByTestId('product-video-player')
    expect(videoFrame.className).not.toContain('rounded-lg')
    expect(screen.queryByTestId('product-video-blur-bg')).toBeNull()

    // Single set of prev/next buttons (no internal 44px bar inside video stage)
    expect(screen.getAllByRole('button', { name: '查看下一项商品媒体' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '查看下一项商品媒体' }))
    expect(onVideoActiveChange).toHaveBeenCalledWith(false)
    expect(onShowImage).toHaveBeenCalledWith(0)

    // Keyboard navigation on controls pager moves media
    fireEvent.keyDown(screen.getByTestId('product-gallery-media-pager'), { key: 'ArrowLeft' })
    expect(onShowImage).toHaveBeenLastCalledWith(2)

    // Switch to image state in mobile mixed mode: counter updates, overlay arrows/pill stay hidden, tap opens lightbox
    rerender(
      <ProductDetailGallery
        productId={42}
        promoVideo={PROMO_VIDEO}
        productName="混合媒体商品"
        images={IMAGES}
        activeImage={0}
        videoActive={false}
        onVideoActiveChange={onVideoActiveChange}
        onShowImage={onShowImage}
        onMove={onMove}
        onOpenLightbox={onOpenLightbox}
      />,
    )
    expect(screen.getByTestId('product-gallery-media-counter')).toHaveTextContent('2 / 4')
    expect(screen.queryByTestId('product-gallery-prev')).toBeNull()
    expect(screen.queryByTestId('product-gallery-next')).toBeNull()
    expect(screen.queryByRole('button', { name: '全屏查看图片' })).toBeNull()
    fireEvent.click(screen.getByTestId('product-gallery-stage'))
    expect(onOpenLightbox).toHaveBeenCalledTimes(1)
  })

  it('omits the entire switcher row when a product has only a single promo video and zero images', () => {
    mockMobileMatchMedia(true)
    render(
      <ProductDetailGallery
        productId={42}
        promoVideo={PROMO_VIDEO}
        productName="纯视频商品"
        images={[]}
        activeImage={0}
        videoActive={true}
        onVideoActiveChange={vi.fn()}
        onShowImage={vi.fn()}
        onMove={vi.fn()}
        onOpenLightbox={vi.fn()}
      />,
    )

    expect(screen.queryByTestId('product-gallery-mobile-controls')).toBeNull()
    expect(screen.queryByTestId('product-gallery-thumb-video')).toBeNull()
    expect(screen.queryByRole('button', { name: '查看下一项商品媒体' })).toBeNull()
  })

  it('falls back cleanly to a dark video thumbnail when cover image[0] is empty on mobile', () => {
    mockMobileMatchMedia(true)
    render(
      <ProductDetailGallery
        productId={42}
        promoVideo={PROMO_VIDEO}
        productName="无封面混合商品"
        images={['', IMAGES[1]]}
        activeImage={0}
        videoActive={true}
        onVideoActiveChange={vi.fn()}
        onShowImage={vi.fn()}
        onMove={vi.fn()}
        onOpenLightbox={vi.fn()}
      />,
    )

    const videoThumb = screen.getByTestId('product-gallery-thumb-video')
    expect(videoThumb).toHaveAttribute('aria-label', '查看商品视频')
    expect(videoThumb.querySelector('img')).toBeNull()
    expect(videoThumb).toHaveTextContent('视频')
  })

  it('preserves desktop vertical rail, baseline video thumb button, internal switcher, and image overlays unchanged', () => {
    mockMobileMatchMedia(false)
    const { rerender } = render(
      <ProductDetailGallery
        productId={42}
        promoVideo={PROMO_VIDEO}
        productName="桌面混合商品"
        images={IMAGES}
        activeImage={0}
        videoActive={true}
        onVideoActiveChange={vi.fn()}
        onShowImage={vi.fn()}
        onMove={vi.fn()}
        onOpenLightbox={vi.fn()}
      />,
    )

    const gallery = screen.getByTestId('product-gallery')
    expect(gallery).not.toHaveAttribute('data-mobile-mixed')
    expect(screen.queryByTestId('product-gallery-mobile-controls')).toBeNull()
    const desktopVideoThumb = screen.getByTestId('product-gallery-thumb-video')
    expect(desktopVideoThumb).toHaveTextContent('▶ 视频')
    expect(desktopVideoThumb.querySelector('img')).toBeNull()
    expect(screen.getByRole('button', { name: '查看下一项商品媒体' })).toBeInTheDocument()
    expect(screen.getByTestId('product-video-player').className).toContain('rounded-lg')

    rerender(
      <ProductDetailGallery
        productId={42}
        promoVideo={PROMO_VIDEO}
        productName="桌面混合商品"
        images={IMAGES}
        activeImage={0}
        videoActive={false}
        onVideoActiveChange={vi.fn()}
        onShowImage={vi.fn()}
        onMove={vi.fn()}
        onOpenLightbox={vi.fn()}
      />,
    )
    expect(screen.getByTestId('product-gallery-prev')).toBeInTheDocument()
    expect(screen.getByTestId('product-gallery-next')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '全屏查看图片' })).toBeInTheDocument()
    expect(screen.getByTestId('product-gallery-blur-bg')).toBeInTheDocument()
  })
})

describe('ProductDetailGallery themed preset URL unification (P2-2)', () => {
  const originalMatchMedia = window.matchMedia
  const THEME_IMAGES = [
    '/assets/presets/v4/preset_network_node.webp',
    '/assets/presets/blueprint-v1/preset_bp_ai_compute.webp',
    '/assets/presets/v3/preset_membership.webp',
    '/assets/presets/preset_ai_token.webp',
    '/uploads/custom-photo.webp',
  ]

  afterEach(() => {
    window.localStorage.removeItem('theme')
    Object.defineProperty(window, 'matchMedia', { value: originalMatchMedia, configurable: true, writable: true })
    vi.restoreAllMocks()
  })

  it('uses matching dark preset URLs across main image, thumbs, and desktop blur-bg without mutating source array', () => {
    mockMobileMatchMedia(false)
    window.localStorage.setItem('theme', 'dark')
    const inputImages = [...THEME_IMAGES]

    render(
      <ThemeProvider>
        <ProductDetailGallery
          productName="深色主题商品"
          images={inputImages}
          activeImage={1}
          videoActive={false}
          onVideoActiveChange={vi.fn()}
          onShowImage={vi.fn()}
          onMove={vi.fn()}
          onOpenLightbox={vi.fn()}
        />
      </ThemeProvider>,
    )

    // Active image = blueprint-v1 preset -> both main and blur-bg use dark twin (no double _dark suffix).
    expect(screen.getByTestId('product-gallery-main')).toHaveAttribute(
      'src',
      '/assets/presets/blueprint-v1/preset_bp_ai_compute_dark.webp',
    )
    expect(screen.getByTestId('product-gallery-blur-bg')).toHaveAttribute(
      'src',
      '/assets/presets/blueprint-v1/preset_bp_ai_compute_dark.webp',
    )

    // All thumbnails match dark variants for v4, blueprint-v1, and legacy v3, while tech-dark and uploads pass through.
    expect(screen.getByTestId('product-gallery-thumb-0').querySelector('img')).toHaveAttribute(
      'src',
      '/assets/presets/v4/preset_network_node_dark.webp',
    )
    expect(screen.getByTestId('product-gallery-thumb-1').querySelector('img')).toHaveAttribute(
      'src',
      '/assets/presets/blueprint-v1/preset_bp_ai_compute_dark.webp',
    )
    expect(screen.getByTestId('product-gallery-thumb-2').querySelector('img')).toHaveAttribute(
      'src',
      '/assets/presets/v4/preset_membership_dark.webp',
    )
    expect(screen.getByTestId('product-gallery-thumb-3').querySelector('img')).toHaveAttribute(
      'src',
      '/assets/presets/preset_ai_token.webp',
    )
    expect(screen.getByTestId('product-gallery-thumb-4').querySelector('img')).toHaveAttribute(
      'src',
      '/uploads/custom-photo.webp',
    )
    // Original persisted URLs array was never mutated.
    expect(inputImages).toEqual(THEME_IMAGES)
  })

  it('uses themed dark cover on mobile video thumbnail and falls back to light URL in light/ink themes', () => {
    mockMobileMatchMedia(true)
    window.localStorage.setItem('theme', 'dark')
    const promoVideo = {
      assetId: 'vid-dark-1',
      durationMs: 12000,
      width: 1280,
      height: 720,
      hasAudio: false,
      moderation: 'approved' as const,
    }

    const { unmount } = render(
      <ThemeProvider>
        <ProductDetailGallery
          productId={99}
          promoVideo={promoVideo}
          productName="移动视频商品"
          images={['/assets/presets/v4/preset_network_node.webp']}
          activeImage={0}
          videoActive={false}
          onVideoActiveChange={vi.fn()}
          onShowImage={vi.fn()}
          onMove={vi.fn()}
          onOpenLightbox={vi.fn()}
        />
      </ThemeProvider>,
    )

    expect(screen.getByTestId('product-gallery-thumb-video').querySelector('img')).toHaveAttribute(
      'src',
      '/assets/presets/v4/preset_network_node_dark.webp',
    )
    unmount()

    window.localStorage.setItem('theme', 'ink')
    render(
      <ThemeProvider>
        <ProductDetailGallery
          productId={99}
          promoVideo={promoVideo}
          productName="墨色主题商品"
          images={['/assets/presets/v4/preset_network_node.webp']}
          activeImage={0}
          videoActive={false}
          onVideoActiveChange={vi.fn()}
          onShowImage={vi.fn()}
          onMove={vi.fn()}
          onOpenLightbox={vi.fn()}
        />
      </ThemeProvider>,
    )

    expect(screen.getByTestId('product-gallery-thumb-video').querySelector('img')).toHaveAttribute(
      'src',
      '/assets/presets/v4/preset_network_node.webp',
    )
  })
})
