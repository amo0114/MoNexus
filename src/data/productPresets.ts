import rawPresets from './productPresets.json'
import type { Theme } from '../lib/ThemeProvider'

export type PresetColorFamily =
  | 'violet-indigo'
  | 'azure-cyan'
  | 'emerald-gold'
  | 'cobalt-lavender'
  | 'berry-violet'
  | 'coral-warm'

export interface ProductImagePreset {
  id: string
  label: string
  url: `/assets/${string}`
  darkUrl?: `/assets/${string}`
  colorFamily?: PresetColorFamily
  description: string
  style: '3d-fresh' | 'tech-dark'
}

export const PRODUCT_IMAGE_PRESETS = rawPresets as readonly ProductImagePreset[]

const PRESET_URL_RE = /^\/assets\/presets\/(?:v\d+(?:\.\d+)*\/)?preset_([a-z0-9_]+)\.webp$/

const DARK_URL_BY_ID = new Map<string, string>(
  PRODUCT_IMAGE_PRESETS
    .filter((preset): preset is ProductImagePreset & { darkUrl: `/assets/${string}` } => Boolean(preset.darkUrl))
    .map((preset) => [preset.id, preset.darkUrl]),
)

/**
 * Resolves a stored preset cover URL to its Dark Mode diorama variant when the
 * active theme is `dark`. Works for both current (v4) and legacy (v2/v3) preset
 * URLs persisted on existing products/categories, while leaving uploaded or
 * external images untouched.
 */
export function resolveThemedPresetImageUrl(
  src: string | null | undefined,
  theme: Theme,
): string | undefined {
  if (!src) return undefined
  if (theme !== 'dark') return src
  const match = PRESET_URL_RE.exec(src)
  if (!match) return src
  return DARK_URL_BY_ID.get(match[1]) ?? src
}
