/**
 * Shared chat bubble, timeline divider, system-event pill, and AA action tokens
 * used across buyer pre-sales, after-sales/platform ticket threads, and merchant workbenches.
 *
 * Uses theme-verified `--color-chat-mine-bg` / `--color-chat-mine-text` / `--color-chat-action` /
 * `--color-chat-muted` tokens (WCAG AA >= 4.5:1 across all 4 themes for normal text) and never
 * applies Tailwind opacity modifiers to `var()` colors (`tailwindVarOpacity.test.ts`).
 */
export const CHAT_BUBBLE_BASE_CLASS = 'rounded-2xl border px-3.5 py-2.5 whitespace-pre-wrap break-words'

export const CHAT_BUBBLE_MINE_CLASS =
  'rounded-br-sm bg-[var(--color-chat-mine-bg)] text-[var(--color-chat-mine-text)] border-transparent shadow-sm'

export const CHAT_ACTION_LINK_CLASS = 'text-[var(--color-chat-action)]'

export const CHAT_MUTED_TEXT_CLASS = 'text-[var(--color-chat-muted)]'

export const CHAT_BUBBLE_THEIRS_CLASS =
  'rounded-bl-sm bg-[var(--color-surface)] text-[var(--color-text)] border-[var(--color-border)] shadow-sm'

/** Incoming AI reply bubble (buyer side): crisp surface readability with subtle primary hairline accent. */
export const CHAT_BUBBLE_THEIRS_AI_CLASS =
  'rounded-bl-sm bg-[var(--color-surface)] text-[var(--color-text)] border-[var(--color-primary-border-subtle)] shadow-sm'

export const CHAT_BUBBLE_AI_MERCHANT_CLASS =
  'rounded-br-sm bg-[color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))] text-[var(--color-text)] border-[var(--color-primary-border-subtle)] shadow-sm'

export const CHAT_BUBBLE_PLATFORM_NOTE_CLASS =
  'rounded-br-sm bg-[var(--color-warning-bg)] text-[var(--color-text)] border-[var(--color-warning-border)]'

export const CHAT_BUBBLE_MERCHANT_NOTE_CLASS =
  'rounded-br-sm bg-[color-mix(in_srgb,var(--color-cta)_10%,var(--color-surface))] text-[var(--color-text)] border-[color-mix(in_srgb,var(--color-cta)_35%,transparent)]'

/** Quiet temporal anchor: bare centered timestamp with no pill chrome. */
export const CHAT_TIME_DIVIDER_CLASS =
  'my-1 self-center text-[11px] leading-4 font-medium text-[var(--color-chat-muted)] tabular-nums tracking-wide text-center px-2.5 py-0.5 select-none'

/** Distinct mid-tier system event pill: clearly separated from bare timestamps and message bubbles. */
export const CHAT_EVENT_ROW_CLASS =
  'my-0.5 self-center max-w-[92%] rounded-full border border-[color-mix(in_srgb,var(--color-border)_85%,transparent)] bg-[color-mix(in_srgb,var(--color-surface)_85%,var(--color-background))] px-3 py-1 text-[11.5px] leading-4 text-[var(--color-chat-muted)] text-center'

/** Opaque surface-mixed tonal button verified >= 5.0:1 resting and >= 4.68:1 hover across all 4 themes. */
export const CHAT_TONAL_ACTION_BUTTON_CLASS =
  'inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--color-primary-border-subtle)] bg-[color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))] hover:bg-[color-mix(in_srgb,var(--color-primary)_16%,var(--color-surface))] text-[var(--color-chat-action)] font-semibold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]'

/** Chat primary action button verified >= 5.98:1 resting and >= 7.18:1 hover across all 4 themes. */
export const CHAT_PRIMARY_ACTION_BUTTON_CLASS =
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-transparent bg-[var(--color-chat-mine-bg)] hover:bg-[var(--color-chat-mine-bg-hover)] text-[var(--color-chat-mine-text)] font-semibold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]'

/** Chat secondary action button verified >= 9.4:1 resting and >= 5.01:1 hover across all 4 themes. */
export const CHAT_SECONDARY_ACTION_BUTTON_CLASS =
  'inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text)] hover:border-[var(--color-primary-border-subtle)] hover:bg-[color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))] hover:text-[var(--color-chat-action)] font-medium transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]'
