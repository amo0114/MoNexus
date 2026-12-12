import rawPresets from './productPresets.json'
import type { Theme } from '../lib/ThemeProvider'

export type PresetColorFamily =
  | 'violet-indigo'
  | 'azure-cyan'
  | 'emerald-gold'
  | 'cobalt-lavender'
  | 'berry-violet'
  | 'coral-warm'

export type ProductPresetStyle = '3d-fresh' | 'tech-blueprint' | 'tech-dark'

export type PresetStyleFilter = 'all' | ProductPresetStyle

export const PRESET_STYLE_FILTERS: readonly { key: PresetStyleFilter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'tech-blueprint', label: '科技图解' },
  { key: '3d-fresh', label: '3D 清新' },
  { key: 'tech-dark', label: '暗黑概念' },
]

export interface ProductImagePreset {
  id: string
  label: string
  url: `/assets/${string}`
  darkUrl?: `/assets/${string}`
  colorFamily?: PresetColorFamily
  description: string
  style: ProductPresetStyle
}

export const PRODUCT_IMAGE_PRESETS = rawPresets as readonly ProductImagePreset[]

const PRESET_COVER_URLS = new Set<string>(
  PRODUCT_IMAGE_PRESETS.map((preset) => preset.url),
)

/**
 * Exact allowlist check against the current canonical preset manifest URLs.
 * Unlike `resolveThemedPresetImageUrl`, this never trusts arbitrary paths
 * under `/assets/presets/` or display-only `_dark.webp` URLs.
 */
export function isTrustedPresetCoverUrl(
  url: string | null | undefined,
): boolean {
  return typeof url === 'string' && PRESET_COVER_URLS.has(url)
}

const PRESET_URL_RE = /^\/assets\/presets\/(?:(?:[a-z0-9-]+-)?v\d+(?:\.\d+)*\/)?preset_([a-z0-9_]+)\.webp$/

const DARK_URL_BY_ID = new Map<string, string>(
  PRODUCT_IMAGE_PRESETS
    .filter((preset): preset is ProductImagePreset & { darkUrl: `/assets/${string}` } => Boolean(preset.darkUrl))
    .map((preset) => [preset.id, preset.darkUrl]),
)

/**
 * Resolves a stored preset cover URL to its Dark Mode variant when the
 * active theme is `dark`. Works for `3d-fresh` (v4 & legacy v2/v3) and
 * `tech-blueprint` (blueprint-v1) presets while leaving uploaded or external
 * images untouched.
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
