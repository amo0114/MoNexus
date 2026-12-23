/**
 * Shared chat bubble and timeline divider style tokens used across buyer pre-sales,
 * after-sales/platform ticket threads, and merchant reception workbenches.
 *
 * Uses theme-verified `--color-chat-mine-bg` / `--color-chat-mine-text` / `--color-chat-action`
 * tokens (WCAG AA >= 4.5:1 across all 4 themes for normal text) and never applies Tailwind
 * opacity modifiers to `var()` colors (`tailwindVarOpacity.test.ts`).
 */
export const CHAT_BUBBLE_BASE_CLASS = 'rounded-2xl border px-3.5 py-2.5 whitespace-pre-wrap break-words'

export const CHAT_BUBBLE_MINE_CLASS =
  'rounded-br-md bg-[var(--color-chat-mine-bg)] text-[var(--color-chat-mine-text)] border-transparent shadow-xs'

export const CHAT_ACTION_LINK_CLASS = 'text-[var(--color-chat-action)]'

export const CHAT_BUBBLE_THEIRS_CLASS =
  'rounded-bl-md bg-[var(--color-surface)] text-[var(--color-text)] border-[var(--color-border)]'

export const CHAT_BUBBLE_AI_MERCHANT_CLASS =
  'rounded-br-md bg-[var(--color-primary-tint)] text-[var(--color-text)] border-[var(--color-primary-border-subtle)]'

export const CHAT_BUBBLE_PLATFORM_NOTE_CLASS =
  'rounded-br-md bg-[var(--color-warning-bg)] text-[var(--color-text)] border-[var(--color-warning-border)]'

export const CHAT_BUBBLE_MERCHANT_NOTE_CLASS =
  'rounded-br-md bg-[color-mix(in_srgb,var(--color-cta)_10%,transparent)] text-[var(--color-text)] border-[color-mix(in_srgb,var(--color-cta)_35%,transparent)]'

export const CHAT_TIME_DIVIDER_CLASS =
  'self-center text-[11px] leading-4 text-[var(--color-text-muted)] tabular-nums text-center px-2.5 py-0.5 select-none'

export const CHAT_EVENT_ROW_CLASS =
  'self-center text-xs text-[var(--color-text-muted)] text-center px-3 py-0.5'
