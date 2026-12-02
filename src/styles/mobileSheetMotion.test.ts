import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(import.meta.dirname, '..', '..')

describe('mobile sheet motion & structure guard', () => {
  it('defines @keyframes slideUp alongside .sheet-enter', () => {
    const css = readFileSync(resolve(ROOT, 'src/styles/00-tailwind-layers.css'), 'utf8')
    expect(css).toMatch(/@keyframes\s+slideUp\s*\{/)
    expect(css).toMatch(/\.sheet-enter\s*\{[\s\S]*animation:\s*slideUp\b/)
  })

  it('uses vertical sheet-enter (not horizontal drawer-enter) for AdminNav bottom sheet', () => {
    const source = readFileSync(resolve(ROOT, 'src/components/admin/AdminNav.tsx'), 'utf8')
    expect(source).not.toContain('drawer-enter')
    expect(source).toContain('sheet-enter fixed inset-x-0 bottom-0')
  })

  it('does not render a duplicate grab handle inside MobileSkuSheet', () => {
    const source = readFileSync(
      resolve(ROOT, 'src/components/catalog/productDetail/mobile/MobileSkuSheet.tsx'),
      'utf8',
    )
    expect(source).not.toContain('pm-sku-drawer-handle')
  })
})
