export interface RegistryItem {
  value: string
  label: string
  tone?: 'success' | 'info' | 'warning' | 'danger' | 'neutral'
}

export interface ProductTypeItem extends RegistryItem {
  deliveryModes: string[]
}

export interface ProductCategoryRegistryItem {
  id: number
  code: string
  label: string
  iconKey: string | null
  sortOrder: number
}

export type Festival2027Phase = 'off' | 'yuandan' | 'spring_prelude' | 'spring_festival'

export interface Festival2027Config {
  enabled: boolean
  campaignId: 'suisijie_2027'
  serverNow: string
  phase: Festival2027Phase
  nextTransitionAt: string | null
}

export interface ConfigRegistry {
  /** Dynamic taxonomy. Optional only for rolling compatibility with an old backend. */
  productCategories?: ProductCategoryRegistryItem[]
  productTypes: ProductTypeItem[]
  deliveryModes: RegistryItem[]
  orderStatuses: RegistryItem[]
  settlementStatuses: RegistryItem[]
  pagination: {
    defaultPageSize: number
    maxPageSize: number
  }
  /** Compatibility fallback for older merchant/product registry responses. */
  inventory?: {
    lowStockThreshold: number
  }
  capabilities?: {
    notifications: boolean
    notificationRealtime: boolean
    browsingHistory?: boolean
  }
  festival2027?: Festival2027Config
}
