import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { BarChart3, Bell, Building2, Check, Handshake, Headset, Loader2, Megaphone, ShieldOff, Sparkles, Star, Store, Trophy, Wallet, X } from 'lucide-react'
import UiSpotIcon from './UiSpotIcon'
import { UI_ICON_MANIFEST } from '../../data/uiIcons'

describe('UiSpotIcon & uiIcons manifest', () => {
  it('exports the twenty-one UI spot icons with versioned WebP sizes and animated hourglass assets', () => {
    const keys = UI_ICON_MANIFEST.icons.map((i) => i.key)
    expect(keys).toEqual([
      'checkin-calendar',
      'leaderboard-trophy',
      'empty-search',
      'empty-box',
      'empty-login',
      'empty-notifications',
      'empty-wallet',
      'empty-support',
      'empty-review',
      'empty-analytics',
      'invite-gift',
      'merchant-shop',
      'empty-announcements',
      'order-success',
      'order-provisioning',
      'order-refunded',
      'status-forbidden',
      'recharge-success',
      'seller-platform',
      'seller-partner',
      'nexudot',
    ])
    for (const item of UI_ICON_MANIFEST.icons) {
      expect(item.src192).toMatch(/^\/assets\/ui-icons\/v\d+(?:\.\d+)*\/192\/[a-z0-9-]+\.webp$/)
      expect(item.src96).toMatch(/^\/assets\/ui-icons\/v\d+(?:\.\d+)*\/96\/[a-z0-9-]+\.webp$/)
      for (const src of [item.src96, item.src192]) {
        expect(existsSync(resolve('public', src.slice(1)))).toBe(true)
      }
      if (item.key === 'order-provisioning') {
        expect(item.animatedSrc192).toMatch(/^\/assets\/ui-icons\/v\d+(?:\.\d+)*\/animated\/192\/order-provisioning\.webp$/)
        expect(item.animatedSrc96).toMatch(/^\/assets\/ui-icons\/v\d+(?:\.\d+)*\/animated\/96\/order-provisioning\.webp$/)
        expect(existsSync(resolve('public', item.animatedSrc192!.slice(1)))).toBe(true)
        expect(existsSync(resolve('public', item.animatedSrc96!.slice(1)))).toBe(true)
      }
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

  it.each([
    { name: 'empty-notifications', fallback: Bell },
    { name: 'empty-wallet', fallback: Wallet },
    { name: 'empty-support', fallback: Headset },
    { name: 'empty-review', fallback: Star },
    { name: 'empty-analytics', fallback: BarChart3 },
    { name: 'invite-gift', fallback: Sparkles },
    { name: 'merchant-shop', fallback: Store },
    { name: 'empty-announcements', fallback: Megaphone },
    { name: 'order-success', fallback: Check },
    { name: 'order-refunded', fallback: X },
    { name: 'status-forbidden', fallback: ShieldOff },
    { name: 'recharge-success', fallback: Wallet },
    { name: 'seller-platform', fallback: Building2 },
    { name: 'seller-partner', fallback: Handshake },
    { name: 'nexudot', fallback: Sparkles },
  ] as const)('renders responsive sources and fallback for $name', ({ name, fallback }) => {
    render(<UiSpotIcon name={name} size={36} fallbackIcon={fallback} />)

    const prefix = `/assets/ui-icons/${UI_ICON_MANIFEST.version}`
    const img = screen.getByTestId(`ui-spot-icon-${name}`)
    expect(img).toHaveAttribute('src', `${prefix}/96/${name}.webp`)
    expect(img).toHaveAttribute('srcset', `${prefix}/96/${name}.webp 96w, ${prefix}/192/${name}.webp 192w`)
    fireEvent.error(img)
    expect(screen.getByTestId(`ui-spot-icon-fallback-${name}`)).toBeInTheDocument()
  })

  it('uses Animated WebP with prefers-reduced-motion static fallback for order-provisioning', () => {
    const { container } = render(<UiSpotIcon name="order-provisioning" size={72} fallbackIcon={Loader2} />)

    const prefix = `/assets/ui-icons/${UI_ICON_MANIFEST.version}`
    const picture = container.querySelector('picture')
    expect(picture).not.toBeNull()
    const source = picture?.querySelector('source')
    expect(source).toHaveAttribute('media', '(prefers-reduced-motion: reduce)')
    expect(source).toHaveAttribute('srcset', `${prefix}/96/order-provisioning.webp 96w, ${prefix}/192/order-provisioning.webp 192w`)

    const img = screen.getByTestId('ui-spot-icon-order-provisioning')
    expect(img).toHaveAttribute('src', `${prefix}/animated/192/order-provisioning.webp`)
    fireEvent.error(img)
    expect(screen.getByTestId('ui-spot-icon-fallback-order-provisioning')).toBeInTheDocument()
  })

  it('shows an instant fallback placeholder while fetching and fades the 3D WebP in on load', () => {
    render(<UiSpotIcon name="order-success" size={72} motion="pop" fallbackIcon={Check} />)

    const img = screen.getByTestId('ui-spot-icon-order-success')
    expect(img.parentElement).toHaveClass('spot-motion-pop')
    expect(screen.getByTestId('ui-spot-icon-loading-order-success')).toBeInTheDocument()
    expect(img).toHaveClass('opacity-0')

    fireEvent.load(img)
    expect(screen.queryByTestId('ui-spot-icon-loading-order-success')).not.toBeInTheDocument()
    expect(img).toHaveClass('opacity-100')
  })
})
