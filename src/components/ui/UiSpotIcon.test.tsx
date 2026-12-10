import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Trophy } from 'lucide-react'
import UiSpotIcon from './UiSpotIcon'
import { UI_ICON_MANIFEST } from '../../data/uiIcons'

describe('UiSpotIcon & uiIcons manifest', () => {
  it('exports all 5 Batch C UI spot icons with valid versioned WebP paths', () => {
    const keys = UI_ICON_MANIFEST.icons.map((i) => i.key)
    expect(keys).toEqual([
      'checkin-calendar',
      'leaderboard-trophy',
      'empty-search',
      'empty-box',
      'empty-login',
    ])
    for (const item of UI_ICON_MANIFEST.icons) {
      expect(item.src192).toMatch(/^\/assets\/ui-icons\/v\d+(?:\.\d+)*\/192\/[a-z0-9-]+\.webp$/)
      expect(item.src96).toMatch(/^\/assets\/ui-icons\/v\d+(?:\.\d+)*\/96\/[a-z0-9-]+\.webp$/)
    }
  })

  it('renders transparent 3D spot icon and falls back cleanly on image load error', () => {
    render(<UiSpotIcon name="leaderboard-trophy" size={48} fallbackIcon={Trophy} />)

    const img = screen.getByTestId('ui-spot-icon-leaderboard-trophy')
    expect(img).toHaveAttribute('src', `/assets/ui-icons/${UI_ICON_MANIFEST.version}/192/leaderboard-trophy.webp`)

    fireEvent.error(img)
    expect(screen.queryByTestId('ui-spot-icon-leaderboard-trophy')).not.toBeInTheDocument()
    expect(screen.getByTestId('ui-spot-icon-fallback-leaderboard-trophy')).toBeInTheDocument()
  })
})
