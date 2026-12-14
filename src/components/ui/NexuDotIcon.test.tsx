import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import NexuDotIcon from './NexuDotIcon'
import { UI_ICON_MANIFEST } from '../../data/uiIcons'

describe('NexuDotIcon (纽粒品牌币种图标)', () => {
  it('renders the versioned transparent WebP and falls back cleanly on load error', () => {
    render(<NexuDotIcon size={18} />)

    const img = screen.getByTestId('ui-spot-icon-nexudot')
    const prefix = `/assets/ui-icons/${UI_ICON_MANIFEST.version}`
    expect(img).toHaveAttribute('src', `${prefix}/96/nexudot.webp`)
    expect(img).toHaveAttribute('srcset', `${prefix}/96/nexudot.webp 96w, ${prefix}/192/nexudot.webp 192w`)
    expect(img).toHaveAttribute('width', '18')
    expect(img).toHaveAttribute('height', '18')

    fireEvent.error(img)
    expect(screen.queryByTestId('ui-spot-icon-nexudot')).not.toBeInTheDocument()
    expect(screen.getByTestId('ui-spot-icon-fallback-nexudot')).toBeInTheDocument()
  })
})
