import {
  Book,
  FolderTree,
  Gamepad2,
  Gem,
  LayoutGrid,
  Network,
  Package,
  Sparkles,
  type LucideIcon,
} from 'lucide-react'
import rawManifest from './categoryIcons.json'

export interface CategoryIconAsset {
  key: string
  label: string
  selectable: boolean
  src144: string
  src64: string
}

export interface CategoryIconManifest {
  version: string
  allKey: string
  icons: CategoryIconAsset[]
  aliases: Record<string, string>
  defaultsByCategoryCode: Record<string, string>
}

export const CATEGORY_ICON_MANIFEST: CategoryIconManifest = rawManifest

const ICON_BY_KEY = new Map<string, CategoryIconAsset>(
  CATEGORY_ICON_MANIFEST.icons.map((item) => [item.key, item]),
)

/** Selectable 3D icon assets shown in the admin category icon picker. */
export const CATEGORY_3D_ICON_OPTIONS: readonly CategoryIconAsset[] =
  CATEGORY_ICON_MANIFEST.icons.filter((item) => item.selectable)

/**
 * Legacy Lucide icon presets preserved from D-UX-17 / §6.3 so existing DB rows
 * and admin workflows keep working without breaking semantics.
 * Note: `network` aliases to the 3D `network-node` asset when rendered.
 */
export const LEGACY_LUCIDE_ICON_PRESETS = [
  { key: 'network', label: '网络', Icon: Network },
  { key: 'folder-tree', label: '文件夹', Icon: FolderTree },
  { key: 'book', label: '资料', Icon: Book },
  { key: 'gamepad2', label: '游戏', Icon: Gamepad2 },
  { key: 'gem', label: '账号', Icon: Gem },
  { key: 'sparkles', label: '精选', Icon: Sparkles },
  { key: 'package', label: '通用', Icon: Package },
] as const

const LUCIDE_BY_KEY = new Map<string, LucideIcon>(
  LEGACY_LUCIDE_ICON_PRESETS.map((item) => [item.key, item.Icon]),
)

export type ResolvedCategoryIcon =
  | { kind: 'url'; url: string; fallbackIcon: LucideIcon }
  | { kind: 'asset'; asset: CategoryIconAsset; fallbackIcon: LucideIcon }
  | { kind: 'lucide'; Icon: LucideIcon; key: string }

export interface ResolveCategoryIconInput {
  code?: string | null
  iconKey?: string | null
  /** Reserved extension hook for a future admin-uploaded custom icon URL. */
  iconUrl?: string | null
  isAll?: boolean
}

function normalizeKey(value: string | null | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim().toLowerCase()
  return trimmed.length > 0 ? trimmed : null
}

/** Look up a 3D icon asset by direct key or legacy alias. */
export function getCategoryIconAsset(key: string | null | undefined): CategoryIconAsset | null {
  const normalized = normalizeKey(key)
  if (!normalized) return null
  const direct = ICON_BY_KEY.get(normalized)
  if (direct) return direct
  const aliased = CATEGORY_ICON_MANIFEST.aliases[normalized]
  return aliased ? (ICON_BY_KEY.get(aliased) ?? null) : null
}

/**
 * Resolve the visual icon for a storefront or admin category slot.
 *
 * Resolution order:
 * 1. Explicit custom `iconUrl` (future extension hook)
 * 2. The "全部" tab -> manifest `allKey` 3D icon
 * 3. Explicit `iconKey` -> direct 3D asset, alias 3D asset, or legacy Lucide icon
 * 4. Empty `iconKey` -> `defaultsByCategoryCode[code]` 3D asset (seed categories)
 * 5. Neutral Lucide fallback (`LayoutGrid` for "全部", `Package` otherwise)
 */
export function resolveCategoryIcon({
  code,
  iconKey,
  iconUrl,
  isAll = false,
}: ResolveCategoryIconInput): ResolvedCategoryIcon {
  const allFlag = isAll || code === '全部'
  const fallbackIcon: LucideIcon = allFlag ? LayoutGrid : Package

  const trimmedUrl = iconUrl?.trim()
  if (trimmedUrl) {
    return { kind: 'url', url: trimmedUrl, fallbackIcon }
  }

  if (allFlag) {
    const allAsset = ICON_BY_KEY.get(CATEGORY_ICON_MANIFEST.allKey)
    if (allAsset) {
      return { kind: 'asset', asset: allAsset, fallbackIcon }
    }
    return { kind: 'lucide', Icon: LayoutGrid, key: 'layout-grid' }
  }

  const normalizedIconKey = normalizeKey(iconKey)
  if (normalizedIconKey) {
    const matchedAsset = getCategoryIconAsset(normalizedIconKey)
    if (matchedAsset) {
      return { kind: 'asset', asset: matchedAsset, fallbackIcon }
    }
    const matchedLucide = LUCIDE_BY_KEY.get(normalizedIconKey)
    if (matchedLucide) {
      return { kind: 'lucide', Icon: matchedLucide, key: normalizedIconKey }
    }
    return { kind: 'lucide', Icon: Package, key: 'package' }
  }

  const normalizedCode = normalizeKey(code)
  if (normalizedCode) {
    const defaultAssetKey = CATEGORY_ICON_MANIFEST.defaultsByCategoryCode[normalizedCode]
    const defaultAsset = defaultAssetKey ? ICON_BY_KEY.get(defaultAssetKey) : undefined
    if (defaultAsset) {
      return { kind: 'asset', asset: defaultAsset, fallbackIcon }
    }
  }

  const genericAsset = ICON_BY_KEY.get('general-box')
  if (genericAsset) {
    return { kind: 'asset', asset: genericAsset, fallbackIcon }
  }

  return { kind: 'lucide', Icon: Package, key: 'package' }
}
