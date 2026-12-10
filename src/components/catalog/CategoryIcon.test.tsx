import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import CategoryIcon from './CategoryIcon'

describe('CategoryIcon', () => {
  it('renders responsive srcSet for storefront 3D assets and falls back cleanly on load error', () => {
    render(<CategoryIcon code="network-node" iconKey={null} size="responsive" />)

    const img = screen.getByTestId('category-icon-img-network-node')
    expect(img).toHaveAttribute('src', '/assets/icons/v1/144/network-node.webp')
    expect(img).toHaveAttribute(
      'srcset',
      '/assets/icons/v1/64/network-node.webp 64w, /assets/icons/v1/144/network-node.webp 144w',
    )

    fireEvent.error(img)
    expect(screen.queryByTestId('category-icon-img-network-node')).not.toBeInTheDocument()
    expect(screen.getByTestId('category-icon-fallback')).toBeInTheDocument()
  })

  it('uses the 64px asset for compact desktop/admin sizes and 144px for large icons', () => {
    const { rerender } = render(<CategoryIcon iconKey="ai-compute" size="sm" />)
    expect(screen.getByTestId('category-icon-img-ai-compute')).toHaveAttribute(
      'src',
      '/assets/icons/v1/64/ai-compute.webp',
    )

    rerender(<CategoryIcon iconKey="ai-compute" size="lg" />)
    expect(screen.getByTestId('category-icon-img-ai-compute')).toHaveAttribute(
      'src',
      '/assets/icons/v1/144/ai-compute.webp',
    )
  })

  it('renders reserved iconUrl override and falls back if it fails to load', () => {
    render(<CategoryIcon code="custom" iconUrl="/uploads/cat-icon.webp" size="md" />)
    const img = screen.getByTestId('category-icon-img-custom')
    expect(img).toHaveAttribute('src', '/uploads/cat-icon.webp')

    fireEvent.error(img)
    expect(screen.getByTestId('category-icon-fallback')).toBeInTheDocument()
  })
})
