import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  PRODUCT_IMAGE_PRESETS,
  isTrustedPresetCoverUrl,
  resolveThemedPresetImageUrl,
} from './productPresets'

describe('product image presets', () => {
  it('lists fourteen 3D presets, fourteen tech-blueprint presets, and four legacy presets with unique IDs', () => {
    const expectedBaseIds = [
      'network_node',
      'shared_account',
      'recharge_card',
      'invite_code',
      'api_quota',
      'learning_docs',
      'gaming',
      'design_assets',
      'team_privilege',
      'general_box',
      'ai_compute',
      'cloud_service',
      'membership',
      'dev_toolbox',
    ]
    const fresh = PRODUCT_IMAGE_PRESETS.slice(0, 14)
    expect(fresh.every((preset) => preset.style === '3d-fresh')).toBe(true)
    expect(fresh.every((preset) => Boolean(preset.colorFamily))).toBe(true)
    expect(fresh.map((preset) => preset.id)).toEqual(expectedBaseIds)

    const blueprint = PRODUCT_IMAGE_PRESETS.slice(14, 28)
    expect(blueprint.every((preset) => preset.style === 'tech-blueprint')).toBe(true)
    expect(blueprint.every((preset) => Boolean(preset.colorFamily))).toBe(true)
    expect(blueprint.map((preset) => preset.id)).toEqual(expectedBaseIds.map((id) => `bp_${id}`))

    const legacy = PRODUCT_IMAGE_PRESETS.slice(-4)
    expect(legacy.map((preset) => preset.id)).toEqual(['ai_token', 'cloud_license', 'membership_pass', 'dev_tools'])
    for (const preset of legacy) {
      expect(preset.style).toBe('tech-dark')
      expect(preset.url).toBe(`/assets/presets/preset_${preset.id}.webp`)
    }
    expect(new Set(PRODUCT_IMAGE_PRESETS.map((preset) => preset.id)).size).toBe(PRODUCT_IMAGE_PRESETS.length)
  })

  it('references public v4, blueprint-v1 light+dark, and legacy files and keeps all themed covers under 120 KB', () => {
    for (const preset of PRODUCT_IMAGE_PRESETS) {
      if (preset.style === '3d-fresh') {
        expect(preset.url).toBe(`/assets/presets/v4/preset_${preset.id}.webp`)
        expect(preset.darkUrl).toBe(`/assets/presets/v4/preset_${preset.id}_dark.webp`)
        const darkAsset = statSync(resolve('public', preset.darkUrl!.slice(1)))
        expect(darkAsset.isFile()).toBe(true)
        expect(darkAsset.size).toBeLessThan(120_000)
      } else if (preset.style === 'tech-blueprint') {
        expect(preset.url).toBe(`/assets/presets/blueprint-v1/preset_${preset.id}.webp`)
        expect(preset.darkUrl).toBe(`/assets/presets/blueprint-v1/preset_${preset.id}_dark.webp`)
        const darkAsset = statSync(resolve('public', preset.darkUrl!.slice(1)))
        expect(darkAsset.isFile()).toBe(true)
        expect(darkAsset.size).toBeLessThan(120_000)
      }
      const asset = statSync(resolve('public', preset.url.slice(1)))
      expect(asset.isFile()).toBe(true)
      if (preset.style === '3d-fresh' || preset.style === 'tech-blueprint') {
        expect(asset.size).toBeLessThan(120_000)
      }
    }
  })

  it('resolves preset cover URLs to dark variants only in dark theme and leaves custom uploads untouched', () => {
    expect(resolveThemedPresetImageUrl('/assets/presets/v4/preset_network_node.webp', 'light'))
      .toBe('/assets/presets/v4/preset_network_node.webp')
    expect(resolveThemedPresetImageUrl('/assets/presets/v4/preset_network_node.webp', 'ink'))
      .toBe('/assets/presets/v4/preset_network_node.webp')
    expect(resolveThemedPresetImageUrl('/assets/presets/v4/preset_network_node.webp', 'dark'))
      .toBe('/assets/presets/v4/preset_network_node_dark.webp')
    // Tech blueprint presets switch automatically between Light and Dark twins.
    expect(resolveThemedPresetImageUrl('/assets/presets/blueprint-v1/preset_bp_ai_compute.webp', 'light'))
      .toBe('/assets/presets/blueprint-v1/preset_bp_ai_compute.webp')
    expect(resolveThemedPresetImageUrl('/assets/presets/blueprint-v1/preset_bp_ai_compute.webp', 'ink'))
      .toBe('/assets/presets/blueprint-v1/preset_bp_ai_compute.webp')
    expect(resolveThemedPresetImageUrl('/assets/presets/blueprint-v1/preset_bp_ai_compute.webp', 'dark'))
      .toBe('/assets/presets/blueprint-v1/preset_bp_ai_compute_dark.webp')
    // Legacy persisted v2/v3 preset URLs also upgrade cleanly in dark theme.
    expect(resolveThemedPresetImageUrl('/assets/presets/v3/preset_membership.webp', 'dark'))
      .toBe('/assets/presets/v4/preset_membership_dark.webp')
    // Legacy tech-dark presets and custom user uploads stay untouched.
    expect(resolveThemedPresetImageUrl('/assets/presets/preset_ai_token.webp', 'dark'))
      .toBe('/assets/presets/preset_ai_token.webp')
    expect(resolveThemedPresetImageUrl('/uploads/custom-cover.webp', 'dark'))
      .toBe('/uploads/custom-cover.webp')
    // Already-resolved dark URLs must stay idempotent without appending _dark twice.
    expect(resolveThemedPresetImageUrl('/assets/presets/v4/preset_network_node_dark.webp', 'dark'))
      .toBe('/assets/presets/v4/preset_network_node_dark.webp')
    expect(resolveThemedPresetImageUrl('/assets/presets/blueprint-v1/preset_bp_ai_compute_dark.webp', 'dark'))
      .toBe('/assets/presets/blueprint-v1/preset_bp_ai_compute_dark.webp')
    expect(resolveThemedPresetImageUrl(undefined, 'dark')).toBeUndefined()
  })

  it('strictly allowlists canonical preset URLs in isTrustedPresetCoverUrl', () => {
    for (const preset of PRODUCT_IMAGE_PRESETS) {
      expect(isTrustedPresetCoverUrl(preset.url)).toBe(true)
      if (preset.darkUrl) {
        expect(isTrustedPresetCoverUrl(preset.darkUrl)).toBe(false)
      }
    }
    expect(isTrustedPresetCoverUrl('/assets/presets/v999/preset_network_node.webp')).toBe(false)
    expect(isTrustedPresetCoverUrl('/assets/presets/v4/preset_fake.webp')).toBe(false)
    expect(isTrustedPresetCoverUrl('/assets/presets/v4/preset_network_node.webp?x=1')).toBe(false)
    expect(isTrustedPresetCoverUrl('https://example.com/assets/presets/v4/preset_network_node.webp')).toBe(false)
    expect(isTrustedPresetCoverUrl('/uploads/custom.webp')).toBe(false)
    expect(isTrustedPresetCoverUrl(null)).toBe(false)
    expect(isTrustedPresetCoverUrl(undefined)).toBe(false)
  })
})
