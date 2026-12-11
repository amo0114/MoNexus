// T-MERCH-FE-001 — MerchantPartnerMark: partner decoration in the merchant
// identity area.
//
// Only signals a commercial collaboration, never certification. The frozen
// label 平台合作伙伴 is rendered as visible DOM text next to a decorative
// handshake icon, and the non-guarantee tooltip (SPEC-MERCH-001 §8.3) is
// always in the DOM and reachable by mouse, keyboard (focus) and screen
// reader (aria-describedby). Forbidden words (平台认证/官方认证/平台担保/
// 质量保证) are deliberately absent.
//
// The mark renders nothing when the merchant is not an active partner
// (AC-MERCH-021 expiry): fail-closed on a missing projection, an invalid
// validUntil, or a validUntil that is not strictly in the future. It is NOT
// part of the product badge strip (D-MERCH-19).

import { useCallback, useId, useLayoutEffect, useRef, useState, type MouseEvent, type FocusEvent, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Handshake } from 'lucide-react'
import type { MerchantPartnerProjection } from '../../types/merchandising'
import './merchandising.css'

/** Frozen non-guarantee tooltip (SPEC-MERCH-001 §8.3). */
export const PARTNER_TOOLTIP = '该商家当前参与平台商业合作计划；不代表平台对商品质量作保证。'

export interface MerchantPartnerMarkProps {
  /** Active partner projection, or null/undefined when not a partner. */
  merchantPartner: MerchantPartnerProjection | null | undefined
  className?: string
}

/**
 * Deterministic, fail-closed entitlement check (AC-MERCH-021).
 *
 * Active only when a partner projection exists AND `validUntil` parses to a
 * finite timestamp strictly after `now`. Missing projection, unparseable /
 * invalid date, already expired, or exactly-at-`now` are all inactive. `now`
 * is injectable so tests are exact and never depend on wall-clock drift.
 */
export function isPartnerEntitlementActive(
  merchantPartner: MerchantPartnerProjection | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!merchantPartner) return false
  const expiry = Date.parse(merchantPartner.validUntil)
  if (Number.isNaN(expiry)) return false
  return expiry > now
}

export default function MerchantPartnerMark({ merchantPartner, className = '' }: MerchantPartnerMarkProps) {
  const tooltipId = useId()
  const [open, setOpen] = useState(false)
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const tooltipRef = useRef<HTMLSpanElement | null>(null)

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current
    const tooltip = tooltipRef.current
    if (!trigger || !tooltip || typeof window === 'undefined') return
    const rect = trigger.getBoundingClientRect()
    const tipRect = tooltip.getBoundingClientRect()
    const pad = 12
    const vw = window.innerWidth
    const vh = window.innerHeight
    const tipWidth = tipRect.width || Math.min(232, Math.max(120, vw - pad * 2))
    const tipHeight = tipRect.height || 56
    const left = Math.max(pad, Math.min(rect.left, vw - tipWidth - pad))
    const aboveTop = rect.top - tipHeight - 6
    const top = aboveTop >= pad
      ? aboveTop
      : Math.min(rect.bottom + 6, Math.max(pad, vh - tipHeight - pad))
    setCoords({ top, left })
  }, [])

  useLayoutEffect(() => {
    if (!open) return
    updatePosition()
    window.addEventListener('scroll', updatePosition, true)
    window.addEventListener('resize', updatePosition)
    return () => {
      window.removeEventListener('scroll', updatePosition, true)
      window.removeEventListener('resize', updatePosition)
    }
  }, [open, updatePosition])

  if (!merchantPartner) return null
  // Fail-closed on entitlement expiry (AC-MERCH-021): an invalid or
  // non-future validUntil hides the mark even when a projection is present.
  if (!isPartnerEntitlementActive(merchantPartner)) return null

  const show = () => setOpen(true)
  const hide = () => setOpen(false)
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Escape') hide()
  }

  // Render tooltip in document.body so card overflow-hidden and hover transforms
  // never clip it, while clamping coordinates inside the viewport on narrow phones.
  const tooltipNode = (
    <span
      ref={tooltipRef}
      role="tooltip"
      id={tooltipId}
      data-open={open ? 'true' : 'false'}
      className="merch-partner-tooltip"
      style={open && coords ? { top: `${coords.top}px`, left: `${coords.left}px` } : undefined}
    >
      {PARTNER_TOOLTIP}
    </span>
  )

  return (
    <span className={`merch-partner ${className}`.trim()} data-testid="merch-partner-mark">
      <button
        ref={triggerRef}
        type="button"
        className="merch-partner-trigger"
        aria-describedby={tooltipId}
        aria-expanded={open}
        onClick={(event: MouseEvent<HTMLButtonElement>) => {
          event.stopPropagation()
          show()
        }}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={(event: FocusEvent<HTMLButtonElement>) => {
          event.stopPropagation()
          show()
        }}
        onBlur={hide}
        onKeyDown={onKeyDown}
      >
        <Handshake className="merch-partner-icon" aria-hidden="true" />
        <span>{merchantPartner.label}</span>
      </button>
      {typeof document !== 'undefined' ? createPortal(tooltipNode, document.body) : tooltipNode}
    </span>
  )
}
