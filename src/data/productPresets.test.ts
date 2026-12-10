import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PRODUCT_IMAGE_PRESETS } from './productPresets'

describe('product image presets', () => {
  it('lists the eight 3D presets before the four legacy presets, with unique IDs', () => {
    const fresh = PRODUCT_IMAGE_PRESETS.slice(0, -4)
    expect(fresh.every((preset) => preset.style === '3d-fresh')).toBe(true)
    expect(fresh.slice(0, 8).map((preset) => preset.id))
      .toEqual([
        'network_node',
        'shared_account',
        'recharge_card',
        'invite_code',
        'api_quota',
        'learning_docs',
        'gaming',
        'design_assets',
      ])
    const legacy = PRODUCT_IMAGE_PRESETS.slice(-4)
    expect(legacy.map((preset) => preset.id)).toEqual(['ai_token', 'cloud_license', 'membership_pass', 'dev_tools'])
    for (const preset of legacy) {
      expect(preset.style).toBe('tech-dark')
      expect(preset.url).toBe(`/assets/presets/preset_${preset.id}.webp`)
    }
    expect(new Set(PRODUCT_IMAGE_PRESETS.map((preset) => preset.id)).size).toBe(PRODUCT_IMAGE_PRESETS.length)
  })

  it('references files in public/assets and keeps new covers under 120 KB', () => {
    for (const preset of PRODUCT_IMAGE_PRESETS) {
      expect(preset.url).toMatch(/^\/assets\/presets\/(?:v\d+(?:\.\d+)*\/)?preset_[a-z0-9_]+\.webp$/)
      const asset = statSync(resolve('public', preset.url.slice(1)))
      expect(asset.isFile()).toBe(true)
      if (preset.style === '3d-fresh') expect(asset.size).toBeLessThan(120_000)
    }
  })
})
