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

  it('uses vertical sheet-enter on mobile while preserving md+ slideInRight for AdminNav', () => {
    const source = readFileSync(resolve(ROOT, 'src/components/admin/AdminNav.tsx'), 'utf8')
    expect(source).toContain('max-md:sheet-enter md:[animation:slideInRight_0.3s_cubic-bezier(0.16,1,0.3,1)_forwards]')
  })

  it('does not render a duplicate grab handle inside MobileSkuSheet', () => {
    const source = readFileSync(
      resolve(ROOT, 'src/components/catalog/productDetail/mobile/MobileSkuSheet.tsx'),
      'utf8',
    )
    expect(source).not.toContain('pm-sku-drawer-handle')
  })
})
