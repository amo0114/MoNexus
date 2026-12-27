import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { MERCHANT_AVATAR_PALETTE } from './ConversationAvatar'
import {
  CHAT_EVENT_ROW_CLASS,
  CHAT_MUTED_TEXT_CLASS,
  CHAT_PRIMARY_ACTION_BUTTON_CLASS,
  CHAT_SECONDARY_ACTION_BUTTON_CLASS,
  CHAT_TONAL_ACTION_BUTTON_CLASS,
} from './chatStyles'
import {
  PRE_SALES_STATUS_TONE,
  RECEPTION_STATUS_TONE,
  STATUS_TONE,
} from './supportLabels'
import { CS_DUTY_STATUS_TONES } from '../merchant/merchantCsAccess'

type Rgba = readonly [number, number, number, number]
type ThemeVars = Record<string, string>

const ROOT_DIR = path.resolve(__dirname, '../../..')
const TOKENS_CSS = fs.readFileSync(path.join(ROOT_DIR, 'src/styles/10-tokens.css'), 'utf8')
const THEMES_CSS = fs.readFileSync(path.join(ROOT_DIR, 'src/styles/80-themes.css'), 'utf8')

function extractVars(css: string, selectorRegex: RegExp): ThemeVars {
  const match = css.match(selectorRegex)
  if (!match) {
    throw new Error(`Missing CSS theme block for ${selectorRegex}`)
  }
  const vars: ThemeVars = {}
  for (const [, name, value] of match[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    vars[name.trim()] = value.trim()
  }
  return vars
}

const LIGHT_VARS = extractVars(TOKENS_CSS, /:root\s*\{([\s\S]*?)\}/)
const THEMES: Record<'light' | 'dark' | 'soft' | 'ink', ThemeVars> = {
  light: LIGHT_VARS,
  dark: { ...LIGHT_VARS, ...extractVars(TOKENS_CSS, /\[data-theme="dark"\]\s*\{([\s\S]*?)\}/) },
  soft: { ...LIGHT_VARS, ...extractVars(THEMES_CSS, /\[data-theme="soft"\]\s*\{([\s\S]*?)\}/) },
  ink: { ...LIGHT_VARS, ...extractVars(THEMES_CSS, /\[data-theme="ink"\]\s*\{([\s\S]*?)\}/) },
}

function parseColor(raw: string): Rgba {
  const str = raw.trim()
  if (str.startsWith('#')) {
    let hex = str.slice(1)
    if (hex.length === 3) {
      hex = hex
        .split('')
        .map((c) => c + c)
        .join('')
    }
    return [
      Number.parseInt(hex.slice(0, 2), 16),
      Number.parseInt(hex.slice(2, 4), 16),
      Number.parseInt(hex.slice(4, 6), 16),
      1,
    ]
  }
  const rgba = str.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/)
  if (!rgba) {
    throw new Error(`Unsupported color token value: ${str}`)
  }
  return [
    Number(rgba[1]),
    Number(rgba[2]),
    Number(rgba[3]),
    rgba[4] === undefined ? 1 : Number(rgba[4]),
  ]
}

function compositeOver(fg: Rgba, bg: Rgba): Rgba {
  const a = fg[3]
  return [
    fg[0] * a + bg[0] * (1 - a),
    fg[1] * a + bg[1] * (1 - a),
    fg[2] * a + bg[2] * (1 - a),
    1,
  ]
}

function resolveColorExpr(expr: string, vars: ThemeVars, backdrop?: Rgba): Rgba {
  const trimmed = expr.trim()
  const mixMatch = trimmed.match(
    /^color-mix\(\s*in[\s_]+srgb\s*,\s*([^,]+?)[\s_]+([\d.]+)%\s*,\s*(.+)\s*\)$/i,
  )
  if (mixMatch) {
    const c1 = resolveColorExpr(mixMatch[1], vars, backdrop)
    const pct = Number(mixMatch[2]) / 100
    const rawC2 = mixMatch[3].trim()
    if (rawC2 === 'transparent') {
      const translucent: Rgba = [c1[0], c1[1], c1[2], c1[3] * pct]
      return backdrop ? compositeOver(translucent, backdrop) : translucent
    }
    const c2 = resolveColorExpr(rawC2, vars, backdrop)
    return [
      c1[0] * pct + c2[0] * (1 - pct),
      c1[1] * pct + c2[1] * (1 - pct),
      c1[2] * pct + c2[2] * (1 - pct),
      1,
    ]
  }
  const varMatch = trimmed.match(/^var\(\s*(--[a-z0-9-]+)\s*\)$/i)
  if (varMatch) {
    const value = vars[varMatch[1]]
    if (!value) {
      throw new Error(`Missing CSS token ${varMatch[1]}`)
    }
    const parsed = parseColor(value)
    return parsed[3] < 1 && backdrop ? compositeOver(parsed, backdrop) : parsed
  }
  const parsed = parseColor(trimmed)
  return parsed[3] < 1 && backdrop ? compositeOver(parsed, backdrop) : parsed
}

function relativeLuminance(color: Rgba): number {
  const [r, g, b] = [color[0], color[1], color[2]].map((channel) => {
    const s = channel / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrastRatio(fg: Rgba, bg: Rgba): number {
  const l1 = relativeLuminance(fg)
  const l2 = relativeLuminance(bg)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function extractTokenClassPair(className: string): { bgExpr: string; textExpr: string } {
  const bgMatch = className.match(/(?:^|\s)bg-\[([^\]]+)\]/)
  const textMatch = className.match(/(?:^|\s)text-\[([^\]]+)\]/)
  if (!bgMatch || !textMatch) {
    throw new Error(`Could not extract bg-[...] / text-[...] from "${className}"`)
  }
  return { bgExpr: bgMatch[1], textExpr: textMatch[1] }
}

describe('Customer support chat 4-theme WCAG AA contrast guard', () => {
  it('enforces >= 4.5:1 for --color-chat-muted on chat background, surface, event pill, and placeholder across all 4 themes', () => {
    expect(CHAT_MUTED_TEXT_CLASS).toBe('text-[var(--color-chat-muted)]')
    expect(CHAT_EVENT_ROW_CLASS).toContain('text-[var(--color-chat-muted)]')

    const { bgExpr: eventPillBg } = extractTokenClassPair(CHAT_EVENT_ROW_CLASS)
    const surfaces = [
      { name: 'background', expr: 'var(--color-background)' },
      { name: 'surface', expr: 'var(--color-surface)' },
      { name: 'event-pill', expr: eventPillBg },
      { name: 'product-switch-event', expr: 'color-mix(in_srgb,var(--color-surface)_90%,var(--color-background))' },
      { name: 'image-placeholder', expr: 'var(--color-image-placeholder)' },
    ]

    for (const [themeName, vars] of Object.entries(THEMES)) {
      const fg = resolveColorExpr('var(--color-chat-muted)', vars)
      for (const s of surfaces) {
        const bg = resolveColorExpr(s.expr, vars)
        const ratio = contrastRatio(fg, bg)
        expect(ratio, `${themeName}: chat-muted on ${s.name} = ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('keeps all 6 ConversationAvatar slots and platform avatar opaque surface-mixed and >= 4.5:1 even under inbox row hover/focus/active washes', () => {
    // ImConversationRow applies 4% hover / 8% focus / 10% active primary tint over --color-surface.
    // Opaque surface-mixed avatar backgrounds (`color-mix(..., var(--color-surface))`) must NOT double-blend
    // with the underlying row tint and must remain >= 4.5:1 across every state and theme.
    const rowStates = [
      { name: 'default', pct: 0 },
      { name: 'hover-4%', pct: 4 },
      { name: 'focus-8%', pct: 8 },
      { name: 'active-10%', pct: 10 },
    ] as const

    for (let idx = 0; idx < MERCHANT_AVATAR_PALETTE.length; idx++) {
      const slotClass = MERCHANT_AVATAR_PALETTE[idx]
      const { bgExpr, textExpr } = extractTokenClassPair(slotClass)
      expect(bgExpr, `avatar slot ${idx} background must be opaque surface-mixed, never transparent`).not.toContain('transparent')
      for (const [themeName, vars] of Object.entries(THEMES)) {
        for (const state of rowStates) {
          const rowBackdrop =
            state.pct === 0
              ? resolveColorExpr('var(--color-surface)', vars)
              : resolveColorExpr(`color-mix(in_srgb,var(--color-primary)_${state.pct}%,var(--color-surface))`, vars)
          const bg = resolveColorExpr(bgExpr, vars, rowBackdrop)
          const fg = resolveColorExpr(textExpr, vars, bg)
          const ratio = contrastRatio(fg, bg)
          expect(
            ratio,
            `${themeName} slot ${idx} (${state.name}): ${textExpr} on ${bgExpr} = ${ratio.toFixed(2)}`,
          ).toBeGreaterThanOrEqual(4.5)
        }
      }
    }
  })

  it('keeps chat primary/secondary/tonal action buttons, AI disclosure strip, and all support status/reception badges >= 4.5:1 across all 4 themes', () => {
    expect(CHAT_TONAL_ACTION_BUTTON_CLASS).toContain('color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))')
    expect(CHAT_TONAL_ACTION_BUTTON_CLASS).toContain('hover:bg-[color-mix(in_srgb,var(--color-primary)_16%,var(--color-surface))]')
    expect(CHAT_PRIMARY_ACTION_BUTTON_CLASS).toContain('bg-[var(--color-chat-mine-bg)]')
    expect(CHAT_PRIMARY_ACTION_BUTTON_CLASS).toContain('hover:bg-[var(--color-chat-mine-bg-hover)]')
    expect(CHAT_PRIMARY_ACTION_BUTTON_CLASS).toContain('text-[var(--color-chat-mine-text)]')
    expect(CHAT_SECONDARY_ACTION_BUTTON_CLASS).toContain('bg-[var(--color-surface)]')
    expect(CHAT_SECONDARY_ACTION_BUTTON_CLASS).toContain('text-[var(--color-text)]')
    expect(CHAT_SECONDARY_ACTION_BUTTON_CLASS).toContain('hover:bg-[color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))]')
    expect(CHAT_SECONDARY_ACTION_BUTTON_CLASS).toContain('hover:text-[var(--color-chat-action)]')

    // Guard against regressing ProductContextCard / Merchant Workbench / ReplyComposer / SupportEntryLinks
    // back to low-contrast global tokens (`.btn-primary`, `.btn-tonal`, `text-[var(--color-text-muted)]`,
    // `text-[var(--color-primary)]`, `text-[var(--color-danger)]`) whose light/soft pairs fall below 4.5:1 (P1-07).
    const productCardSource = fs.readFileSync(
      path.join(ROOT_DIR, 'src/components/support/ProductContextCard.tsx'),
      'utf8',
    )
    expect(productCardSource).not.toMatch(/\bbtn-primary\b|\bbtn-secondary\b/)
    expect(productCardSource).toContain('CHAT_PRIMARY_ACTION_BUTTON_CLASS')
    expect(productCardSource).toContain('CHAT_SECONDARY_ACTION_BUTTON_CLASS')

    const guardedWorkbenchFiles = [
      'src/pages/MerchantSupportPage.tsx',
      'src/components/merchant/MerchantAfterSalesPane.tsx',
      'src/components/merchant/MerchantPreSalesSheet.tsx',
      'src/components/merchant/MerchantCsDutyBar.tsx',
      'src/components/merchant/MerchantCsTeamPresenceStrip.tsx',
      'src/components/merchant/MerchantCsReceptionBar.tsx',
      'src/components/merchant/MerchantCsSharedReadControl.tsx',
      'src/components/merchant/merchantCsAccess.ts',
      'src/components/support/ReplyComposer.tsx',
      'src/components/support/SupportEntryLinks.tsx',
      'src/components/ui/CountBadge.tsx',
    ]
    for (const relPath of guardedWorkbenchFiles) {
      const src = fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8')
      expect(src, `${relPath} must not use low-contrast text-[var(--color-text-muted)]`).not.toMatch(
        /text-\[var\(--color-text-muted\)\]/,
      )
      expect(src, `${relPath} must not use low-contrast .btn-primary or .btn-tonal`).not.toMatch(
        /\bbtn-primary\b|\bbtn-tonal\b/,
      )
      expect(src, `${relPath} must not use low-contrast text-[var(--color-primary)]`).not.toMatch(
        /text-\[var\(--color-primary\)\]/,
      )
      expect(src, `${relPath} must not use low-contrast text-[var(--color-danger)]`).not.toMatch(
        /text-\[var\(--color-danger\)\]/,
      )
      expect(src, `${relPath} must not use low-contrast bg-[var(--color-danger)]`).not.toMatch(
        /bg-\[var\(--color-danger\)\]/,
      )
    }

    const tailwindLayersCss = fs.readFileSync(
      path.join(ROOT_DIR, 'src/styles/00-tailwind-layers.css'),
      'utf8',
    )
    const placeholderMatch = tailwindLayersCss.match(/\.input::placeholder\s*\{([^}]*)\}/)
    expect(placeholderMatch?.[1], '.input::placeholder must use --color-chat-muted for 4-theme WCAG AA').toContain(
      'var(--color-chat-muted)',
    )
    const countBadgeSource = fs.readFileSync(path.join(ROOT_DIR, 'src/components/ui/CountBadge.tsx'), 'utf8')
    expect(countBadgeSource).toContain('bg-[var(--color-danger-badge-bg)]')
    expect(countBadgeSource).toContain('text-[var(--color-danger-badge-text)]')

    // P1-05: PanelNav drawer mode (used by MerchantShell navPresentation="drawer" on /merchant-support)
    // must use AA-verified chat tokens across trigger breadcrumb, trigger action, drawer headings, and active item.
    const panelNavSource = fs.readFileSync(path.join(ROOT_DIR, 'src/components/navigation/PanelNav.tsx'), 'utf8')
    const drawerSurfaceIdx = panelNavSource.indexOf('PanelNavDrawerSurface = forwardRef')
    const drawerSurfaceEndIdx = panelNavSource.indexOf('PanelNavDrawerSurface.displayName')
    const triggerSectionIdx = panelNavSource.indexOf('data-testid={`${testIdPrefix}-mobile-nav-trigger`}')
    const triggerSectionEndIdx = panelNavSource.indexOf('<PanelNavDrawerSurface', triggerSectionIdx)
    expect(drawerSurfaceIdx).toBeGreaterThan(-1)
    expect(drawerSurfaceEndIdx).toBeGreaterThan(drawerSurfaceIdx)
    expect(triggerSectionIdx).toBeGreaterThan(-1)
    expect(triggerSectionEndIdx).toBeGreaterThan(triggerSectionIdx)
    const panelNavDrawerAndTrigger =
      panelNavSource.slice(drawerSurfaceIdx, drawerSurfaceEndIdx)
      + '\n'
      + panelNavSource.slice(triggerSectionIdx, triggerSectionEndIdx)
    expect(panelNavDrawerAndTrigger).not.toMatch(/text-\[var\(--color-text-muted\)\]/)
    expect(panelNavDrawerAndTrigger).not.toMatch(/text-\[var\(--color-primary-hover\)\]/)
    expect(panelNavDrawerAndTrigger).not.toMatch(/bg-\[var\(--color-primary\)\]\s+text-\[var\(--color-on-primary\)\]/)
    expect(panelNavDrawerAndTrigger).not.toMatch(/bg-\[var\(--color-danger\)\]/)
    expect(panelNavDrawerAndTrigger).toContain('text-[var(--color-chat-action)]')
    expect(panelNavDrawerAndTrigger).toContain('text-[var(--color-chat-muted)]')
    expect(panelNavDrawerAndTrigger).toContain('bg-[var(--color-chat-mine-bg)] text-[var(--color-chat-mine-text)]')
    expect(panelNavDrawerAndTrigger).toContain('bg-[var(--color-danger-badge-bg)]')

    const extraPairs: Array<{ label: string; fg: string; bg: string }> = [
      { label: 'chat primary button resting (send / switch product)', fg: 'var(--color-chat-mine-text)', bg: 'var(--color-chat-mine-bg)' },
      { label: 'chat primary button hover (send / switch product)', fg: 'var(--color-chat-mine-text)', bg: 'var(--color-chat-mine-bg-hover)' },
      { label: 'chat secondary button resting (enter shop / view product)', fg: 'var(--color-text)', bg: 'var(--color-surface)' },
      { label: 'chat secondary button hover (enter shop / view product)', fg: 'var(--color-chat-action)', bg: 'color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))' },
      { label: 'quick-prompt chip resting', fg: 'var(--color-text)', bg: 'var(--color-background)' },
      { label: 'quick-prompt chip hover', fg: 'var(--color-chat-action)', bg: 'color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))' },
      { label: 'handoff tonal resting', fg: 'var(--color-chat-action)', bg: 'color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))' },
      { label: 'handoff tonal hover', fg: 'var(--color-chat-action)', bg: 'color-mix(in_srgb,var(--color-primary)_16%,var(--color-surface))' },
      { label: 'disclosure compact text', fg: 'var(--color-text)', bg: 'color-mix(in_srgb,var(--color-primary)_6%,var(--color-surface))' },
      { label: 'disclosure compact action link', fg: 'var(--color-chat-action)', bg: 'color-mix(in_srgb,var(--color-primary)_6%,var(--color-surface))' },
      { label: 'disclosure compact sensitive warning', fg: 'var(--color-warning-text)', bg: 'color-mix(in_srgb,var(--color-primary)_6%,var(--color-surface))' },
      { label: 'disclosure full action link', fg: 'var(--color-chat-action)', bg: 'color-mix(in_srgb,var(--color-primary)_8%,var(--color-surface))' },
      { label: 'disclosure full sensitive warning', fg: 'var(--color-warning-text)', bg: 'color-mix(in_srgb,var(--color-primary)_8%,var(--color-surface))' },
      { label: 'product switch event points', fg: 'var(--color-points)', bg: 'color-mix(in_srgb,var(--color-surface)_90%,var(--color-background))' },
      // Merchant workbench, ReplyComposer, DutyBar, PresenceStrip & SupportEntryLinks 4-theme WCAG AA pairs (P1-07)
      { label: 'chat muted metadata on surface (header / composer / staff)', fg: 'var(--color-chat-muted)', bg: 'var(--color-surface)' },
      { label: 'chat muted metadata on background (context rail / cards)', fg: 'var(--color-chat-muted)', bg: 'var(--color-background)' },
      { label: 'chat muted metadata on bystander tint', fg: 'var(--color-chat-muted)', bg: 'color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))' },
      { label: 'merchant entry pill inactive', fg: 'var(--color-chat-action)', bg: 'color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))' },
      { label: 'merchant entry pill hover', fg: 'var(--color-chat-action)', bg: 'color-mix(in_srgb,var(--color-primary)_16%,var(--color-surface))' },
      { label: 'merchant entry pill active', fg: 'var(--color-chat-mine-text)', bg: 'var(--color-chat-mine-bg)' },
      { label: 'merchant workbench cross-channel waiting alert', fg: 'var(--color-warning-text)', bg: 'var(--color-warning-bg)' },
      { label: 'merchant workbench unread/danger badge', fg: 'var(--color-danger-text)', bg: 'var(--color-danger-bg)' },
      { label: 'merchant workbench danger text on surface', fg: 'var(--color-danger-text)', bg: 'var(--color-surface)' },
      { label: 'merchant workbench danger text on background', fg: 'var(--color-danger-text)', bg: 'var(--color-background)' },
      { label: 'merchant workbench claimable cue on surface', fg: 'var(--color-chat-action)', bg: 'var(--color-surface)' },
      { label: 'merchant workbench claimable cue on selected row', fg: 'var(--color-chat-action)', bg: 'var(--color-primary-tint)' },
      { label: 'merchant workbench shared-read / standby badge', fg: 'var(--color-chat-action)', bg: 'color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))' },
      { label: 'merchant workbench context points on background', fg: 'var(--color-points)', bg: 'var(--color-background)' },
      { label: 'merchant workbench SLA overdue on surface', fg: 'var(--color-danger-text)', bg: 'var(--color-surface)' },
      { label: 'merchant workbench SLA overdue on background', fg: 'var(--color-danger-text)', bg: 'var(--color-background)' },
      { label: 'merchant workbench resolve tonal button resting', fg: 'var(--color-chat-action)', bg: 'color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))' },
      { label: 'merchant workbench resolve tonal button hover', fg: 'var(--color-chat-action)', bg: 'color-mix(in_srgb,var(--color-primary)_16%,var(--color-surface))' },
      // F7: CountBadge, .input::placeholder, and CS_DUTY_STATUS_TONES (including offline) across all 4 themes
      { label: 'shared entry CountBadge numeric pill', fg: 'var(--color-danger-badge-text)', bg: 'var(--color-danger-badge-bg)' },
      { label: 'input placeholder on surface', fg: 'var(--color-chat-muted)', bg: 'var(--color-surface)' },
      { label: 'input placeholder on background', fg: 'var(--color-chat-muted)', bg: 'var(--color-background)' },
      // P1-05: PanelNav drawer-mode trigger & drawer surface foreground/background combinations
      { label: 'PanelNav trigger breadcrumb prefix on surface', fg: 'var(--color-chat-muted)', bg: 'var(--color-surface)' },
      { label: 'PanelNav trigger action label/icon on surface', fg: 'var(--color-chat-action)', bg: 'var(--color-surface)' },
      { label: 'PanelNav drawer description & group title on surface', fg: 'var(--color-chat-muted)', bg: 'var(--color-surface)' },
      { label: 'PanelNav drawer active item', fg: 'var(--color-chat-mine-text)', bg: 'var(--color-chat-mine-bg)' },
      { label: 'PanelNav drawer inactive item resting', fg: 'var(--color-text)', bg: 'var(--color-background)' },
      { label: 'PanelNav drawer inactive item hover', fg: 'var(--color-text)', bg: 'color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))' },
    ]

    for (const [groupName, map] of [
      ['STATUS_TONE', STATUS_TONE],
      ['RECEPTION_STATUS_TONE', RECEPTION_STATUS_TONE],
      ['PRE_SALES_STATUS_TONE', PRE_SALES_STATUS_TONE],
      ['CS_DUTY_STATUS_TONES', CS_DUTY_STATUS_TONES],
    ] as const) {
      for (const [key, cls] of Object.entries(map)) {
        const { bgExpr, textExpr } = extractTokenClassPair(cls)
        extraPairs.push({ label: `${groupName}.${key}`, fg: textExpr, bg: bgExpr })
      }
    }

    for (const [themeName, vars] of Object.entries(THEMES)) {
      const surface = resolveColorExpr('var(--color-surface)', vars)
      for (const pair of extraPairs) {
        const bg = resolveColorExpr(pair.bg, vars, surface)
        const fg = resolveColorExpr(pair.fg, vars, bg)
        const ratio = contrastRatio(fg, bg)
        expect(ratio, `${themeName} ${pair.label} = ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })
})
