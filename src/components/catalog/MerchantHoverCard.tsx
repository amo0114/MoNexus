import { useState, useRef, useEffect, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Building2, Headphones, ShoppingBag, ChevronRight, Star, Store } from 'lucide-react'
import type { ProductMerchant } from '../../types/product'
import type { MerchantPartnerProjection } from '../../types/merchandising'
import { formatPositiveRate } from '../../domain/reviews'
import Logo from '../ui/Logo'
import MerchantPartnerMark from '../merchandising/MerchantPartnerMark'
import { usePartnerEntitlementActive } from '../../hooks/usePartnerEntitlementActive'
import './MerchantHoverCard.css'

interface MerchantHoverCardProps {
  merchant: ProductMerchant
  onContactSupport: () => void
  /** Public shop URL; platform products have none. */
  shopHref?: string
  /** True when the product is first-party platform-owned (no 3P shop). */
  isPlatformOwned?: boolean
  /** Optional commercial partner projection; rendered outside the hover trigger button. */
  merchantPartner?: MerchantPartnerProjection | null
  children?: ReactNode
}

export default function MerchantHoverCard({
  merchant,
  onContactSupport,
  shopHref,
  isPlatformOwned = false,
  merchantPartner = null,
}: MerchantHoverCardProps) {
  const [isOpen, setIsOpen] = useState(false)
  const timerRef = useRef<number | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  const handleMouseEnter = () => {
    if (timerRef.current) clearTimeout(timerRef.current)
    setIsOpen(true)
  }

  const handleMouseLeave = () => {
    timerRef.current = window.setTimeout(() => {
      setIsOpen(false)
    }, 200)
  }

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!isOpen) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false)
    }
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false)
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    document.addEventListener('mousedown', handleClickOutside)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('mousedown', handleClickOutside)
    }
  }, [isOpen])

  const avatarUrl = merchant.logoUrl || merchant.avatarUrl
  const initial = merchant.name.trim().charAt(0) || '商'
  const primaryTitle = merchant.title || (isPlatformOwned ? '平台自营' : '商家服务')
  const partnerActive = usePartnerEntitlementActive(isPlatformOwned ? null : merchantPartner)
  const showPartnerMark = !isPlatformOwned && partnerActive

  return (
    <div className="inline-flex flex-wrap items-center gap-1.5 min-w-0">
      <div
        className="pd-merchant-hovercard-wrap"
        ref={containerRef}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
      >
        {/* Trigger in Byline */}
        <button
          type="button"
          className="pd-byline-store-trigger"
          onClick={() => setIsOpen((prev) => !prev)}
          aria-expanded={isOpen}
          aria-haspopup="dialog"
        >
          <span className="pd-byline-icon">
            {isPlatformOwned ? (
              <Logo className="w-4 h-4" />
            ) : avatarUrl ? (
              <img src={avatarUrl} alt="" className="pd-byline-avatar-img" />
            ) : (
              <span className="pd-byline-initial">{initial}</span>
            )}
          </span>
          <span className="pd-byline-name">{merchant.name}</span>
          {isPlatformOwned ? (
            <span className="merch-badge" data-badge="platform_owned">
              <Building2 className="merch-badge-icon" aria-hidden="true" />
              <span className="merch-badge-text">平台自营</span>
            </span>
          ) : (
            <span className="pd-byline-tag">
              <Store size={11} aria-hidden="true" />
              {primaryTitle}
            </span>
          )}
        </button>

        {/* Popover Card */}
        {isOpen && (
          <div
            className="pd-merchant-hovercard-dialog"
            role="dialog"
            aria-label={`${merchant.name}商家名片`}
          >
            {/* Card Header */}
            <div className="pd-hovercard-head">
              <div className="pd-hovercard-avatar-wrap">
                {isPlatformOwned ? (
                  <div className="pd-hovercard-avatar-fallback">
                    <Logo className="w-6 h-6" />
                  </div>
                ) : avatarUrl ? (
                  <img src={avatarUrl} alt="" className="pd-hovercard-avatar-img" />
                ) : (
                  <div className="pd-hovercard-avatar-fallback">
                    <span>{initial}</span>
                  </div>
                )}
              </div>

              <div className="pd-hovercard-meta">
                <div className="pd-hovercard-name-row">
                  <h3>{merchant.name}</h3>
                </div>
                {merchant.reputation && merchant.reputation.ratingCount > 0 && (
                  <div
                    className="mt-1 flex items-center gap-1.5 text-xs text-[var(--color-text-muted)] tabular-nums"
                    data-testid="merchant-hovercard-reputation"
                  >
                    <Star className="w-3.5 h-3.5 star-filled shrink-0" aria-hidden="true" />
                    <strong className="text-[var(--color-text)]">{merchant.reputation.ratingAvg.toFixed(1)}</strong>
                    {merchant.reputation.positiveRate != null && (
                      <span>好评率 {formatPositiveRate(merchant.reputation.positiveRate)}</span>
                    )}
                    <span>({merchant.reputation.ratingCount})</span>
                  </div>
                )}
              </div>
            </div>

            {/* Card Actions */}
            <div className="pd-hovercard-actions">
              <button
                type="button"
                className="pd-hovercard-btn-support"
                onClick={() => {
                  setIsOpen(false)
                  onContactSupport()
                }}
              >
                <Headphones size={14} />
                在线咨询
              </button>
              {shopHref && (
                <Link
                  to={shopHref}
                  className="pd-hovercard-btn-shop"
                  onClick={() => setIsOpen(false)}
                >
                  <ShoppingBag size={14} />
                  进入店铺
                  <ChevronRight size={13} />
                </Link>
              )}
            </div>
          </div>
        )}
      </div>
      {showPartnerMark && <MerchantPartnerMark merchantPartner={merchantPartner} active={partnerActive} />}
    </div>
  )
}
