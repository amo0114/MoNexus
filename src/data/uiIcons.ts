import rawManifest from './uiIcons.json'

export type UiSpotIconKey =
  | 'checkin-calendar'
  | 'leaderboard-trophy'
  | 'empty-search'
  | 'empty-box'
  | 'empty-login'
  | 'empty-notifications'
  | 'empty-wallet'
  | 'empty-support'
  | 'empty-review'
  | 'empty-analytics'
  | 'invite-gift'
  | 'merchant-shop'
  | 'empty-announcements'
  | 'order-success'
  | 'order-provisioning'
  | 'order-refunded'
  | 'status-forbidden'
  | 'recharge-success'
  | 'seller-platform'
  | 'seller-partner'
  | 'nexudot'

export interface UiSpotIconAsset {
  key: string
  label: string
  src192: string
  src96: string
  animatedSrc192?: string
  animatedSrc96?: string
}

export interface UiIconManifest {
  version: string
  icons: UiSpotIconAsset[]
}

export const UI_ICON_MANIFEST: UiIconManifest = rawManifest

const UI_ICON_BY_KEY = new Map<string, UiSpotIconAsset>(
  UI_ICON_MANIFEST.icons.map((item) => [item.key, item]),
)

export function getUiSpotIconAsset(key: UiSpotIconKey): UiSpotIconAsset | null {
  return UI_ICON_BY_KEY.get(key) ?? null
}
