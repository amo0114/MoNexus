import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ThemeProvider } from '../../lib/ThemeProvider'
import SafeImage from './SafeImage'

afterEach(() => {
  cleanup()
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
