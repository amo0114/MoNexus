import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FolderTree, Gem, LayoutGrid, Package, Sparkles } from 'lucide-react'
import {
  CATEGORY_3D_ICON_OPTIONS,
  CATEGORY_ICON_MANIFEST,
  getCategoryIconAsset,
  resolveCategoryIcon,
} from './categoryIcons'

describe('categoryIcons manifest & resolver', () => {
  it('maintains manifest referential integrity and excludes "all" from admin selectable options', () => {
    const keys = new Set(CATEGORY_ICON_MANIFEST.icons.map((item) => item.key))
    expect(keys.has(CATEGORY_ICON_MANIFEST.allKey)).toBe(true)
    expect(CATEGORY_3D_ICON_OPTIONS.some((item) => item.key === CATEGORY_ICON_MANIFEST.allKey)).toBe(false)
    expect(CATEGORY_3D_ICON_OPTIONS.length).toBeGreaterThanOrEqual(14)

    for (const target of Object.values(CATEGORY_ICON_MANIFEST.aliases)) {
      expect(keys.has(target)).toBe(true)
    }
    for (const target of Object.values(CATEGORY_ICON_MANIFEST.defaultsByCategoryCode)) {
      expect(keys.has(target)).toBe(true)
    }
    for (const item of CATEGORY_ICON_MANIFEST.icons) {
      expect(item.src144).toMatch(/^\/assets\/icons\/v\d+(?:\.\d+)*\/144\/[a-z0-9-]+\.webp$/)
      expect(item.src64).toMatch(/^\/assets\/icons\/v\d+(?:\.\d+)*\/64\/[a-z0-9-]+\.webp$/)
      for (const src of [item.src64, item.src144]) {
        expect(existsSync(resolve('public', src.slice(1)))).toBe(true)
      }
    }
  })

  it('resolves "全部" to the manifest allKey 3D icon', () => {
    const byCode = resolveCategoryIcon({ code: '全部' })
    expect(byCode.kind).toBe('asset')
    if (byCode.kind === 'asset') {
      expect(byCode.asset.key).toBe('all')
      expect(byCode.fallbackIcon).toBe(LayoutGrid)
    }

    const byFlag = resolveCategoryIcon({ code: 'anything', isAll: true })
    expect(byFlag.kind).toBe('asset')
    if (byFlag.kind === 'asset') {
      expect(byFlag.asset.key).toBe('all')
    }
  })

  it('resolves explicit 3D iconKey and legacy aliases before falling back to category code', () => {
    const explicit = resolveCategoryIcon({ code: 'custom-cat', iconKey: 'ai-compute' })
    expect(explicit.kind).toBe('asset')
    if (explicit.kind === 'asset') {
      expect(explicit.asset.key).toBe('ai-compute')
    }

    const aliased = resolveCategoryIcon({ code: 'custom-cat', iconKey: 'network' })
    expect(aliased.kind).toBe('asset')
    if (aliased.kind === 'asset') {
      expect(aliased.asset.key).toBe('network-node')
    }

    expect(getCategoryIconAsset('user-round')?.key).toBe('shared-account')
    expect(getCategoryIconAsset('credit-card')?.key).toBe('recharge-card')
    expect(getCategoryIconAsset('file-text')?.key).toBe('invite-code')
    expect(getCategoryIconAsset('book')?.key).toBe('learning-docs')
    expect(getCategoryIconAsset('gamepad2')?.key).toBe('gaming')
    expect(getCategoryIconAsset('package')?.key).toBe('general-box')
  })

  it('preserves unaliased legacy Lucide iconKey semantics instead of hijacking them', () => {
    for (const [key, Expected] of [
      ['folder-tree', FolderTree],
      ['gem', Gem],
      ['sparkles', Sparkles],
    ] as const) {
      const resolved = resolveCategoryIcon({ code: 'network-node', iconKey: key })
      expect(resolved.kind).toBe('lucide')
      if (resolved.kind === 'lucide') {
        expect(resolved.Icon).toBe(Expected)
        expect(resolved.key).toBe(key)
      }
    }
  })

  it('falls back to seed and platform category code defaults when iconKey is null or empty', () => {
    for (const code of ['network-node', 'shared-account', 'team-privilege', 'recharge-card', 'invite-code']) {
      const resolved = resolveCategoryIcon({ code, iconKey: null })
      expect(resolved.kind).toBe('asset')
      if (resolved.kind === 'asset') {
        expect(resolved.asset.key).toBe(code)
      }
    }
  })

  it('falls back to neutral Package for unknown explicit iconKey and 3D general-box for custom categories without iconKey', () => {
    const unknownKey = resolveCategoryIcon({ code: 'network-node', iconKey: 'non-existent-icon' })
    expect(unknownKey.kind).toBe('lucide')
    if (unknownKey.kind === 'lucide') {
      expect(unknownKey.Icon).toBe(Package)
    }

    const unknownCat = resolveCategoryIcon({ code: 'brand-new-cat', iconKey: null })
    expect(unknownCat.kind).toBe('asset')
    if (unknownCat.kind === 'asset') {
      expect(unknownCat.asset.key).toBe('general-box')
      expect(unknownCat.fallbackIcon).toBe(Package)
    }
  })

  it('prioritizes reserved iconUrl override when provided', () => {
    const resolved = resolveCategoryIcon({
      code: 'network-node',
      iconKey: 'ai-compute',
      iconUrl: '/uploads/custom-icon.webp',
    })
    expect(resolved.kind).toBe('url')
    if (resolved.kind === 'url') {
      expect(resolved.url).toBe('/uploads/custom-icon.webp')
    }
  })
})
