import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ThemeProvider } from '../../lib/ThemeProvider'
import SafeImage from './SafeImage'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('SafeImage themed preset cover resolution', () => {
  it('switches 3D preset covers to darkUrl in dark theme and keeps light URL in light/ink themes', () => {
    localStorage.setItem('theme', 'dark')
    const { unmount } = render(
      <ThemeProvider>
        <SafeImage
          src="/assets/presets/v4/preset_network_node.webp"
          alt="网络节点"
          data-testid="cover"
        />
      </ThemeProvider>,
    )
    expect(screen.getByTestId('cover')).toHaveAttribute('src', '/assets/presets/v4/preset_network_node_dark.webp')
    unmount()

    localStorage.setItem('theme', 'ink')
    render(
      <ThemeProvider>
        <SafeImage
          src="/assets/presets/v4/preset_network_node.webp"
          alt="网络节点"
          data-testid="cover"
        />
      </ThemeProvider>,
    )
    expect(screen.getByTestId('cover')).toHaveAttribute('src', '/assets/presets/v4/preset_network_node.webp')
  })

  it('switches tech-blueprint preset covers to their dark twin in dark theme', () => {
    localStorage.setItem('theme', 'dark')
    render(
      <ThemeProvider>
        <SafeImage
          src="/assets/presets/blueprint-v1/preset_bp_ai_compute.webp"
          alt="AI 算力"
          data-testid="bp-cover"
        />
      </ThemeProvider>,
    )
    expect(screen.getByTestId('bp-cover')).toHaveAttribute(
      'src',
      '/assets/presets/blueprint-v1/preset_bp_ai_compute_dark.webp',
    )
  })

  it('uses the original if the optional phone preview fails, then falls back normally', () => {
    const original = 'https://media.example.invalid/original.jpg'
    const preview = 'https://media.example.invalid/preview.webp'
    vi.spyOn(window, 'matchMedia').mockImplementation((media) => ({
      matches: false, media, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }) as unknown as MediaQueryList)
    render(<ThemeProvider>
      <SafeImage src={original} preferPresetThumbnail mobileCoverPreviewUrl={preview} alt="带缩略图商品" />
    </ThemeProvider>)
    const image = screen.getByRole('img', { name: '带缩略图商品' })
    expect(image).toHaveAttribute('src', preview)
    fireEvent.error(image)
    const fallback = screen.getByRole('img', { name: '带缩略图商品' })
    expect(fallback).toHaveAttribute('src', original)
    fireEvent.error(fallback)
    expect(screen.getByRole('img', { name: '带缩略图商品' }).tagName).toBe('DIV')
  })

  it('leaves custom uploaded images untouched in dark theme and falls back cleanly on error', () => {
    localStorage.setItem('theme', 'dark')
    render(
      <ThemeProvider>
        <SafeImage
          src="/uploads/custom-product.webp"
          alt="自定义商品"
          data-testid="custom-cover"
        />
      </ThemeProvider>,
    )
    const img = screen.getByTestId('custom-cover')
    expect(img).toHaveAttribute('src', '/uploads/custom-product.webp')

    fireEvent.error(img)
    expect(screen.getByRole('img', { name: '自定义商品' }).tagName).toBe('DIV')
  })
})

describe('SafeImage mobile storefront preset thumbnails', () => {
  const preset = '/assets/presets/v4/preset_recharge_card.webp'
  const thumbnail = '/assets/preset-thumbnails/640/v4/preset_recharge_card.webp'

  it('offers a local smaller candidate only when a storefront card opts in', () => {
    const view = render(<SafeImage src={preset} alt="测试封面" />)
    expect(screen.getByRole('img')).toHaveAttribute('src', preset)
    expect(screen.getByRole('img')).not.toHaveAttribute('srcset')
    view.rerender(<SafeImage src={preset} alt="测试封面" preferPresetThumbnail />)
    expect(screen.getByRole('img')).toHaveAttribute('srcset', thumbnail + ' 640w, ' + preset + ' 960w')
  })

  it('keeps the themed preset and its fallback separate from stale upload previews', () => {
    localStorage.setItem('theme', 'dark')
    vi.spyOn(window, 'matchMedia').mockImplementation((media) => ({
      matches: false, media, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }) as unknown as MediaQueryList)
    render(<ThemeProvider>
      <SafeImage src={preset} preferPresetThumbnail mobileCoverPreviewUrl="https://media.example.invalid/stale.webp" alt="预设" />
    </ThemeProvider>)
    const image = screen.getByRole('img')
    expect(image).not.toHaveAttribute('src')
    expect(image.getAttribute('srcset')).toContain(thumbnail.replace('.webp', '_dark.webp'))
    fireEvent.error(image)
    expect(screen.getByRole('img')).toHaveAttribute('src', preset.replace('.webp', '_dark.webp'))
  })

  it('falls back from a missing thumbnail to the original, then the existing placeholder', () => {
    render(<SafeImage src={preset} alt="测试封面" preferPresetThumbnail />)
    const image = screen.getByRole('img')
    expect(image).toHaveAttribute('srcset')
    Object.defineProperty(image, 'currentSrc', { configurable: true, value: new URL(thumbnail, document.baseURI).href })
    fireEvent.error(image)
    const original = screen.getByRole('img')
    expect(original).toHaveAttribute('src', preset)
    expect(original).not.toHaveAttribute('srcset')
    fireEvent.error(original)
    expect(screen.getByRole('img').tagName).toBe('DIV')
  })

  it.each(['/uploads/seller.webp', '/assets/presets/v3/preset_membership.webp', preset + '?variant=1', 'https://outside.test' + preset])(
    'never derives a thumbnail URL from %s',
    (src) => {
      render(<SafeImage src={src} alt="保留原图" preferPresetThumbnail />)
      expect(screen.getByRole('img')).toHaveAttribute('src', src)
      expect(screen.getByRole('img')).not.toHaveAttribute('srcset')
    },
  )
})
