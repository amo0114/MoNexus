import rawPresets from './productPresets.json'

export interface ProductImagePreset {
  id: string
  label: string
  url: `/assets/${string}`
  description: string
  style: '3d-fresh' | 'tech-dark'
}

export const PRODUCT_IMAGE_PRESETS = rawPresets as readonly ProductImagePreset[]
