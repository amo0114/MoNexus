import { useState, useRef, useEffect, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Headphones, ShieldCheck, ShoppingBag, ChevronRight, Star } from 'lucide-react'
import type { ProductMerchant } from '../../types/product'
import { formatPositiveRate } from '../../domain/reviews'
import './MerchantHoverCard.css'

interface MerchantHoverCardProps {
  merchant: ProductMerchant
  onContactSupport: () => void
  /** Public shop URL; platform products have none. */
  shopHref?: string
  children?: ReactNode
}

export default function MerchantHoverCard({
  merchant,
  onContactSupport,
  shopHref,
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
  const primaryTitle = merchant.title || '商家服务'

  return (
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
          {avatarUrl ? (
            <img src={avatarUrl} alt="" className="pd-byline-avatar-img" />
          ) : (
            <span className="pd-byline-initial">{initial}</span>
          )}
        </span>
        <span className="pd-byline-name">{merchant.name}</span>
        <span className="pd-byline-tag">
          <ShieldCheck size={11} />
          {primaryTitle}
        </span>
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
              {avatarUrl ? (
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
  )
}
