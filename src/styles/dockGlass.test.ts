import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(import.meta.dirname, '..', '..')
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')

describe('Wave 3B mobile dock single-layer glass & purchase bar touch guards', () => {
  it('keeps single-layer backdrop-filter on .floating-pill-dock and removes nested blur on .liquid-droplet-inner', () => {
    const css = stripComments(readFileSync(resolve(ROOT, 'src/styles/30-dock.css'), 'utf8'))

    const outerBlock = css.match(/\.floating-pill-dock\s*\{[^}]*\}/)
    expect(outerBlock).not.toBeNull()
    expect(outerBlock![0]).toMatch(/backdrop-filter:\s*blur\(/)

    const dropletBlocks = css.match(/\.liquid-droplet-inner\s*\{[^}]*\}/g) ?? []
    expect(dropletBlocks.length).toBeGreaterThan(0)
    for (const block of dropletBlocks) {
      expect(block).not.toMatch(/backdrop-filter/i)
      expect(block).not.toMatch(/-webkit-backdrop-filter/i)
    }
  })

  it('enforces >= 44px touch targets and modern rounded-xl CTA on MobilePurchaseBar CSS', () => {
    const css = stripComments(
      readFileSync(resolve(ROOT, 'src/components/catalog/product-detail/mobile-bottom.css'), 'utf8'),
    )
    const buyBlock = css.match(/\.pm-bottom-bar\s*>\s*\.pm-bottom-buy\s*\{[^}]*\}/)
    expect(buyBlock).not.toBeNull()
    expect(buyBlock![0]).toMatch(/min-height:\s*44px/)
    expect(buyBlock![0]).toMatch(/border-radius:\s*12px/)

    const iconBlock = css.match(/\.pm-bottom-icon-btn\s*\{[^}]*\}/)
    expect(iconBlock).not.toBeNull()
    expect(iconBlock![0]).toMatch(/min-width:\s*44px/)
    expect(iconBlock![0]).toMatch(/min-height:\s*44px/)

    const confirmBlock = css.match(/\.pm-sku-sheet-confirm-btn\s*\{[^}]*\}/)
    expect(confirmBlock).not.toBeNull()
    expect(confirmBlock![0]).toMatch(/min-height:\s*44px/)
    expect(confirmBlock![0]).toMatch(/border-radius:\s*12px/)

    const summaryBlock = css.match(/\.pm-bottom-summary\s*\{[^}]*\}/)
    expect(summaryBlock).not.toBeNull()
    expect(summaryBlock![0]).toMatch(/overflow:\s*hidden/)

    const priceRowBlock = css.match(/\.pm-bottom-price-row\s*\{[^}]*\}/)
    expect(priceRowBlock).not.toBeNull()
    expect(priceRowBlock![0]).toMatch(/flex-wrap:\s*wrap/)
  })
})
