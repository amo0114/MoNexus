import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(import.meta.dirname, '..', '..')

describe('mobile sheet motion & structure guard', () => {
  it('defines @keyframes slideUp and symmetric slideDown alongside .sheet-enter', () => {
    const css = readFileSync(resolve(ROOT, 'src/styles/00-tailwind-layers.css'), 'utf8')
    expect(css).toMatch(/@keyframes\s+slideUp\s*\{/)
    expect(css).toMatch(/@keyframes\s+slideDown\s*\{[\s\S]*var\(--sheet-drag-y,\s*0px\)/)
    expect(css).toMatch(/\.sheet-enter\s*\{[\s\S]*animation:\s*slideUp\b[\s\S]*backwards/)
    expect(css).not.toMatch(/\.sheet-enter:not\(\[data-exit-mode\]\)\[data-state='closed'\]/)
    expect(css).toMatch(/\[data-exit-mode='sheet'\]\[data-state='closed'\]\s*\{[\s\S]*animation:\s*slideDown\s+190ms/)
    expect(css).toMatch(/\[data-exit-mode='drawer'\]\[data-state='closed'\]\s*\{[\s\S]*animation:\s*slideOutRight\s+190ms/)
    expect(css).toMatch(/\[data-exit-mode='modal'\]\[data-state='closed'\]\s*\{[\s\S]*animation:\s*overlayOut\s+150ms/)
    expect(css).toMatch(/\[data-instant-close='true'\]\[data-state='closed'\]\s*\{[\s\S]*animation:\s*none\s*!important/)
  })

  it('defines symmetric overlayOut (>= content 190ms) and slideOutRight drawer exits', () => {
    const motionCss = readFileSync(resolve(ROOT, 'src/styles/60-motion-system.css'), 'utf8')
    const islandCss = readFileSync(resolve(ROOT, 'src/styles/50-island-reveal.css'), 'utf8')
    const toastCss = readFileSync(resolve(ROOT, 'src/styles/40-toast.css'), 'utf8')

    expect(motionCss).toMatch(/@keyframes\s+overlayOut\s*\{/)
    expect(motionCss).toMatch(/\.modal-overlay\[data-state='closed'\]\s*\{[\s\S]*animation:\s*overlayOut\s+200ms/)
    expect(toastCss).toMatch(/@keyframes\s+slideOutRight\s*\{/)
    expect(islandCss).toMatch(/\.drawer-enter\[data-state='closed'\]\s*\{[\s\S]*animation:\s*slideOutRight\s+190ms/)
    expect(islandCss).toMatch(/\.drawer-enter\[data-instant-close='true'\]\[data-state='closed'\]\s*\{[\s\S]*animation:\s*none\s*!important/)
  })

  it('uses vertical sheet-enter on mobile while preserving md+ slideInRight for shared PanelNav (AdminNav / MerchantNav)', () => {
    const panelNavSource = readFileSync(resolve(ROOT, 'src/components/navigation/PanelNav.tsx'), 'utf8')
    const adminNavSource = readFileSync(resolve(ROOT, 'src/components/admin/AdminNav.tsx'), 'utf8')
    expect(panelNavSource).toContain('max-md:sheet-enter md:data-[state=open]:[animation:slideInRight_0.3s_cubic-bezier(0.16,1,0.3,1)_forwards]')
    expect(panelNavSource).toContain('data-exit-mode={exitMode}')
    expect(adminNavSource).toContain('PanelNav')
  })

  it('applies dvh height, safe-area padding, and instant check-in handoff on MobileNavDrawer', () => {
    const source = readFileSync(resolve(ROOT, 'src/components/MobileNavDrawer.tsx'), 'utf8')
    expect(source).toContain('h-[100dvh]')
    expect(source).toContain('pt-[var(--safe-top)]')
    expect(source).toContain('pr-[var(--safe-right)]')
    expect(source).toContain('pb-[calc(1.5rem+var(--safe-bottom))]')
    expect(source).toContain('overscroll-contain')
    expect(source).toContain('setInstantClose(true)')
    expect(source).toContain('data-instant-close={instantClose ? \'true\' : undefined}')
  })

  it('defines canonical motion easing tokens once in 10-tokens.css and preserves compatibility aliases', () => {
    const tokensCss = readFileSync(resolve(ROOT, 'src/styles/10-tokens.css'), 'utf8')
    const motionCss = readFileSync(resolve(ROOT, 'src/styles/60-motion-system.css'), 'utf8')

    expect(tokensCss).toMatch(/--ease-enter:\s*cubic-bezier\(0\.22,\s*1,\s*0\.36,\s*1\)/)
    expect(tokensCss).toMatch(/--ease-exit:\s*cubic-bezier\(0\.4,\s*0,\s*1,\s*1\)/)
    expect(tokensCss).toMatch(/--ease-spring:\s*cubic-bezier\(0\.34,\s*1\.3,\s*0\.64,\s*1\)/)
    expect(tokensCss).toMatch(/--ease-standard:\s*cubic-bezier\(0\.32,\s*0\.72,\s*0,\s*1\)/)
    expect(tokensCss).toMatch(/--ease-smooth-out:\s*var\(--ease-enter\)/)
    expect(tokensCss).toMatch(/--ease-bounce:\s*var\(--ease-spring\)/)

    expect(motionCss).not.toMatch(/--ease-standard\s*:/)
    expect(motionCss).not.toMatch(/--ease-spring\s*:/)
    expect(motionCss).toMatch(/--dur-fast:\s*150ms/)
    expect(motionCss).toMatch(/--dur-med:\s*250ms/)
    expect(motionCss).toMatch(/--dur-slow:\s*380ms/)
  })

  it('does not render a duplicate grab handle inside MobileSkuSheet', () => {
    const source = readFileSync(
      resolve(ROOT, 'src/components/catalog/productDetail/mobile/MobileSkuSheet.tsx'),
      'utf8',
    )
    expect(source).not.toContain('pm-sku-drawer-handle')
  })
})
