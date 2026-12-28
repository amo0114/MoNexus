import { useEffect, useState } from 'react'
import { Headset } from 'lucide-react'

/**
 * Opaque surface-mixed shop initial avatar slots.
 * Mixing against `--color-surface` (alpha=1) keeps WCAG AA contrast (>= 4.61:1 across all
 * 4 themes: light, dark, soft, ink) strictly invariant even inside hover/focus/active inbox rows.
 */
export const MERCHANT_AVATAR_PALETTE = [
  'bg-[color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))] text-[var(--color-chat-action)] border-[var(--color-primary-border-subtle)]',
  'bg-[color-mix(in_srgb,var(--color-success)_10%,var(--color-surface))] text-[var(--color-success-text)] border-[var(--color-success-border)]',
  'bg-[color-mix(in_srgb,var(--color-warning)_12%,var(--color-surface))] text-[var(--color-warning-text)] border-[var(--color-warning-border)]',
  'bg-[color-mix(in_srgb,var(--color-danger)_10%,var(--color-surface))] text-[var(--color-danger-text)] border-[var(--color-danger-border)]',
  'bg-[color-mix(in_srgb,var(--color-info)_8%,var(--color-surface))] text-[var(--color-toast-info)] border-[color-mix(in_srgb,var(--color-info)_28%,transparent)]',
  'bg-[color-mix(in_srgb,var(--color-cta)_8%,var(--color-surface))] text-[var(--color-cta-hover)] border-[color-mix(in_srgb,var(--color-cta)_28%,transparent)]',
] as const

/** Deterministic non-cryptographic hash mapping a shop name to a stable theme-safe tint slot. */
export function getShopAvatarToneIndex(name: string): number {
  const normalized = name.trim()
  if (!normalized) return 0
  let hash = 0
  for (const ch of normalized) {
    hash = ((hash * 31) + (ch.codePointAt(0) ?? 0)) >>> 0
  }
  return hash % MERCHANT_AVATAR_PALETTE.length
}

/** Extracts the first Unicode code point (safe for CJK, Latin, and surrogate-pair emoji). */
export function getShopAvatarInitial(name: string | null | undefined): string {
  const trimmed = (name ?? '').trim()
  if (!trimmed) return '店'
  const first = Array.from(trimmed)[0] ?? '店'
  return first.toUpperCase()
}

export interface ConversationAvatarProps {
  kind: 'merchant' | 'platform'
  name?: string | null
  /** Optional future-ready shop avatar URL slot; falls back cleanly to shop initial on load error. */
  merchantAvatarUrl?: string | null
  size?: 'xs' | 'sm' | 'md'
}

export default function ConversationAvatar({
  kind,
  name,
  merchantAvatarUrl,
  size = 'md',
}: ConversationAvatarProps) {
  const [imgFailed, setImgFailed] = useState(false)

  useEffect(() => {
    setImgFailed(false)
  }, [merchantAvatarUrl])

  const sizeClass =
    size === 'xs'
      ? 'w-7 h-7 rounded-lg text-xs'
      : size === 'sm'
        ? 'w-9 h-9 rounded-lg text-sm'
        : 'w-11 h-11 rounded-xl text-base'

  if (kind === 'platform') {
    return (
      <span
        aria-hidden="true"
        data-testid="conversation-avatar-platform"
        className={`${sizeClass} shrink-0 inline-flex items-center justify-center border bg-[color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))] text-[var(--color-chat-action)] border-[var(--color-primary-border-subtle)]`}
      >
        <Headset className={size === 'xs' ? 'w-3.5 h-3.5' : size === 'sm' ? 'w-4 h-4' : 'w-5 h-5'} />
      </span>
    )
  }

  const trimmedUrl = typeof merchantAvatarUrl === 'string' ? merchantAvatarUrl.trim() : ''
  if (trimmedUrl && !imgFailed) {
    return (
      <span
        aria-hidden="true"
        data-testid="conversation-avatar-merchant-img"
        className={`${sizeClass} shrink-0 inline-flex overflow-hidden border border-[var(--color-border)] bg-[var(--color-image-placeholder)]`}
      >
        <img
          src={trimmedUrl}
          alt=""
          className="w-full h-full object-cover"
          onError={() => setImgFailed(true)}
        />
      </span>
    )
  }

  const label = name ?? ''
  const toneClass = MERCHANT_AVATAR_PALETTE[getShopAvatarToneIndex(label)]
  const initial = getShopAvatarInitial(label)

  return (
    <span
      aria-hidden="true"
      data-testid="conversation-avatar-merchant"
      className={`${sizeClass} shrink-0 inline-flex items-center justify-center border font-heading font-bold select-none ${toneClass}`}
    >
      {initial}
    </span>
  )
}
