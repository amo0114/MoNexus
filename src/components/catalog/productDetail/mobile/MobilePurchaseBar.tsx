import type { OpenSupport } from '../ProductSupportButton'
import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight, Headphones, MessageCircle } from 'lucide-react'
import type { SharedPreSalesEntryController } from '../../../../hooks/usePreSalesEntry'
import type { BuyerShopCsStatus } from '../../../../types/support'
import ShopCsPresenceBadge from '../../../support/ShopCsPresenceBadge'
import AnimatedCounter from '../../../ui/AnimatedCounter'
import { Skeleton } from '../../../ui/Skeleton'
import FavoriteHeartButton from '../../FavoriteHeartButton'
import { shortfallText } from '../productDetailContent'

type Offer = {
  id: number
  name: string
}

interface MobilePurchaseBarProps {
  favorite: boolean
  onToggleFavorite: () => void

  offers: Offer[]
  activeOffer?: Offer
  shortfall: number
  pointSummary: ReactNode
  price: number
  money: (value: number) => string

  redeemLabel: string
  purchaseDisabled: boolean
  onBuy: () => void

  onViewRecentOrder?: () => void
  onOpenSupport: OpenSupport
  supportModalOpen?: boolean
  preSalesEntry?: SharedPreSalesEntryController
  onChangeOffer: () => void
  /** Attached to the real "更换" button so focus can return after the sheet closes. */
  changeOfferRef: Ref<HTMLButtonElement>
}

type SlotMode = 'support' | 'presales'
type DisplaySlotMode = 'loading' | SlotMode
type SettledSlotSnapshot =
  | { mode: 'support' }
  | {
      mode: 'presales'
      aiEnabled: boolean
      resolvedConvNo: string | null
      shopCsStatus: BuyerShopCsStatus | null
    }

function sameSettledSnapshot(a: SettledSlotSnapshot | null, b: SettledSlotSnapshot | null): boolean {
  if (a === b) return true
  if (!a || !b || a.mode !== b.mode) return false
  if (a.mode === 'support') return true
  return (
    b.mode === 'presales'
    && a.aiEnabled === b.aiEnabled
    && a.resolvedConvNo === b.resolvedConvNo
    && a.shopCsStatus?.status === b.shopCsStatus?.status
    && a.shopCsStatus?.presenceMode === b.shopCsStatus?.presenceMode
  )
}

/**
 * Fixed mobile purchase bar, portaled to document.body exactly as before.
 *
 * The bar is presentational: price, labels and the disabled state come from the
 * parent, and every action delegates upward. No local checkout controller.
 */
export default function MobilePurchaseBar({
  favorite,
  onToggleFavorite,
  offers,
  activeOffer,
  shortfall,
  pointSummary,
  price,
  money,
  redeemLabel,
  purchaseDisabled,
  onBuy,
  onViewRecentOrder,
  onOpenSupport,
  supportModalOpen = false,
  preSalesEntry,
  onChangeOffer,
  changeOfferRef,
}: MobilePurchaseBarProps) {
  const actionLabel = onViewRecentOrder ? '查看本次订单' : redeemLabel
  const showTopUp = !onViewRecentOrder && pointSummary != null && shortfall > 0
  const targetMode: DisplaySlotMode = preSalesEntry?.loading
    ? 'loading'
    : preSalesEntry?.available
      ? 'presales'
      : 'support'
  const currentSettled: SettledSlotSnapshot | null =
    targetMode === 'loading'
      ? null
      : targetMode === 'presales'
        ? {
            mode: 'presales',
            aiEnabled: Boolean(preSalesEntry?.aiEnabled),
            resolvedConvNo: preSalesEntry?.resolvedConvNo ?? null,
            shopCsStatus: preSalesEntry?.shopCsStatus ?? null,
          }
        : { mode: 'support' }

  const [slotFocused, setSlotFocused] = useState(false)
  const [slotPressed, setSlotPressed] = useState(false)
  const [lastRenderedSettled, setLastRenderedSettled] = useState<SettledSlotSnapshot | null>(currentSettled)
  const [lockedSnapshot, setLockedSnapshot] = useState<SettledSlotSnapshot | null>(null)
  const [prevSupportModalOpen, setPrevSupportModalOpen] = useState(supportModalOpen)

  // Freeze the previous render's settled Slot-1 snapshot synchronously when supportModalOpen opens
  // (covering same-render open + loading via `lastRenderedSettled` — R3-04), while leaving an
  // already-visible loading skeleton unfrozen (`lastRenderedSettled === null`). Once that skeleton
  // settles for the first time inside an open modal, lock the settled snapshot so a subsequent
  // temporary re-probe never flashes back to skeleton; if a locked `presales` definitively loses
  // eligibility (`support`), advance the lock to `support` so stale presales cannot resurrect.
  if (supportModalOpen !== prevSupportModalOpen) {
    setPrevSupportModalOpen(supportModalOpen)
    if (supportModalOpen) {
      if (lockedSnapshot === null) {
        const toLock = lastRenderedSettled ?? currentSettled
        if (toLock !== null) {
          setLockedSnapshot(toLock)
        }
      }
    } else if (!slotFocused && !slotPressed && lockedSnapshot !== null) {
      setLockedSnapshot(null)
    }
  } else if (supportModalOpen && currentSettled !== null) {
    if (lockedSnapshot === null) {
      setLockedSnapshot(currentSettled)
    } else if (
      lockedSnapshot.mode === 'presales'
      && !sameSettledSnapshot(lockedSnapshot, currentSettled)
    ) {
      setLockedSnapshot(currentSettled)
    }
  }

  if (!sameSettledSnapshot(lastRenderedSettled, currentSettled)) {
    setLastRenderedSettled(currentSettled)
  }

  // Freeze the Slot-1 action from pointerdown through the subsequent click event,
  // and clear cleanly via window listeners if the pointer is released outside or cancelled (P1-05).
  const frozenModeRef = useRef<SlotMode | null>(null)
  const releaseTimerRef = useRef<number | null>(null)

  const clearReleaseTimer = useCallback(() => {
    if (releaseTimerRef.current !== null) {
      window.clearTimeout(releaseTimerRef.current)
      releaseTimerRef.current = null
    }
  }, [])

  const finishPointerInteraction = useCallback(() => {
    clearReleaseTimer()
    frozenModeRef.current = null
    setSlotPressed(false)
  }, [clearReleaseTimer])

  const schedulePointerRelease = useCallback(() => {
    clearReleaseTimer()
    // Keep the Slot-1 mode frozen until after the synchronous click event (if any) dispatches.
    releaseTimerRef.current = window.setTimeout(() => {
      releaseTimerRef.current = null
      frozenModeRef.current = null
      setSlotPressed(false)
    }, 0)
  }, [clearReleaseTimer])

  useEffect(() => {
    if (!slotPressed) return
    const onGlobalRelease = () => {
      schedulePointerRelease()
    }
    window.addEventListener('pointerup', onGlobalRelease, true)
    window.addEventListener('pointercancel', onGlobalRelease, true)
    window.addEventListener('blur', onGlobalRelease)
    return () => {
      window.removeEventListener('pointerup', onGlobalRelease, true)
      window.removeEventListener('pointercancel', onGlobalRelease, true)
      window.removeEventListener('blur', onGlobalRelease)
    }
  }, [slotPressed, schedulePointerRelease])

  useEffect(() => () => clearReleaseTimer(), [clearReleaseTimer])

  const interactionActive = slotFocused || slotPressed || supportModalOpen

  // Release any held Slot-1 lock once interaction & modal have ended.
  useEffect(() => {
    if (!interactionActive && lockedSnapshot !== null) {
      setLockedSnapshot(null)
    }
  }, [interactionActive, lockedSnapshot])

  // Synchronously follow targetMode when idle (so loading -> presales NEVER flashes 售后指引
  // for even 1 frame), while keeping a focused/pressed/modal-open settled button stable until
  // interaction completes (P1-05 / R2-05 / R3-04). During temporary re-probe (`loading`) while locked on
  // `presales`, keep the visual presales slot & AI badge disabled so it never flashes skeleton or invokes
  // a stale controller; release cleanly if eligibility definitively becomes unavailable (`support`).
  const displayMode: DisplaySlotMode =
    interactionActive && lockedSnapshot !== null && (
      lockedSnapshot.mode === 'support'
      || targetMode === 'presales'
      || targetMode === 'loading'
    )
      ? lockedSnapshot.mode
      : targetMode

  const presalesTemporarilyReprobing = displayMode === 'presales' && !preSalesEntry?.available
  const frozenPresales = lockedSnapshot?.mode === 'presales' ? lockedSnapshot : null
  const renderedPresalesAiEnabled = preSalesEntry?.available
    ? preSalesEntry.aiEnabled
    : Boolean(frozenPresales?.aiEnabled)
  const renderedPresalesConvNo = preSalesEntry?.available
    ? preSalesEntry.resolvedConvNo
    : (frozenPresales?.resolvedConvNo ?? null)
  const renderedPresalesShopCsStatus = preSalesEntry?.available
    ? (preSalesEntry.shopCsStatus ?? null)
    : (frozenPresales?.shopCsStatus ?? null)

  const captureLockForRenderedMode = (renderedMode: SlotMode) => {
    setLockedSnapshot((prev) => {
      if (prev !== null) return prev
      if (renderedMode === 'support') return { mode: 'support' }
      if (currentSettled?.mode === 'presales') return currentSettled
      if (lastRenderedSettled?.mode === 'presales') return lastRenderedSettled
      return {
        mode: 'presales',
        aiEnabled: Boolean(preSalesEntry?.aiEnabled),
        resolvedConvNo: preSalesEntry?.resolvedConvNo ?? null,
        shopCsStatus: preSalesEntry?.shopCsStatus ?? null,
      }
    })
  }

  const handleSlotFocus = (renderedMode: SlotMode) => {
    setSlotFocused(true)
    captureLockForRenderedMode(renderedMode)
  }

  const handleSlotPointerDown = (renderedMode: SlotMode) => {
    clearReleaseTimer()
    frozenModeRef.current = renderedMode
    setSlotPressed(true)
    captureLockForRenderedMode(renderedMode)
  }

  const handleSlotClick = (event: MouseEvent<HTMLButtonElement>, renderedMode: SlotMode) => {
    const effectiveMode = frozenModeRef.current ?? renderedMode
    finishPointerInteraction()
    if (effectiveMode === 'presales') {
      if (preSalesEntry?.available) {
        preSalesEntry.openPreSales()
      }
      return
    }
    onOpenSupport(event)
  }

  return createPortal(
    <div className="pm-bottom-bar pm-bottom-bar-flow" data-testid="mobile-buy-bar" data-has-estimate={pointSummary ? true : undefined}>
      {pointSummary && (
        <div className="pm-bottom-estimate" data-testid={shortfall > 0 ? 'product-points-shortfall' : undefined}>
          {pointSummary}
        </div>
      )}
      <div className="pm-bottom-actions">
        {displayMode === 'loading' ? (
          <div
            role="status"
            aria-label="正在加载客服入口"
            aria-busy="true"
            data-testid="presales-entry-skeleton"
            className="pm-bottom-icon-btn pm-bottom-slot-fixed pointer-events-none select-none"
          >
            <Skeleton className="w-[18px] h-[18px] rounded-full" />
            <Skeleton className="w-7 h-2.5 rounded" />
          </div>
        ) : displayMode === 'presales' && (preSalesEntry || frozenPresales) ? (
          <button
            type="button"
            disabled={presalesTemporarilyReprobing}
            aria-disabled={presalesTemporarilyReprobing || undefined}
            onClick={(e) => handleSlotClick(e, 'presales')}
            onFocus={() => handleSlotFocus('presales')}
            onBlur={() => setSlotFocused(false)}
            onPointerDown={() => handleSlotPointerDown('presales')}
            aria-label={renderedPresalesConvNo ? '客服，继续售前咨询' : '客服，售前咨询'}
            data-testid="presales-entry-button"
            className="pm-bottom-icon-btn pm-bottom-slot-fixed pm-bottom-cs-btn disabled:opacity-60 disabled:pointer-events-none"
          >
            <span className="pm-bottom-cs-icon-wrap" aria-hidden="true">
              <MessageCircle size={18} />
              {renderedPresalesAiEnabled && <span className="pm-bottom-cs-ai-badge">AI</span>}
            </span>
            <span className="inline-flex items-center gap-0.5">
              <span>客服</span>
              <ShopCsPresenceBadge
                shopCsStatus={renderedPresalesShopCsStatus}
                aiEnabled={renderedPresalesAiEnabled}
                variant="compact"
                className="pm-bottom-cs-presence-badge"
              />
            </span>
          </button>
        ) : (
          <button
            type="button"
            onClick={(e) => handleSlotClick(e, 'support')}
            onFocus={() => handleSlotFocus('support')}
            onBlur={() => setSlotFocused(false)}
            onPointerDown={() => handleSlotPointerDown('support')}
            aria-label="客服与售后指引"
            data-pdp-support=""
            className="pm-bottom-icon-btn pm-bottom-slot-fixed"
          >
            <Headphones size={18} />
            <span>售后<span className="max-[360px]:hidden">指引</span></span>
          </button>
        )}
        <FavoriteHeartButton
          type="button"
          favorite={favorite}
          onClick={onToggleFavorite}
          showLabel
          size={18}
          ariaLabel={favorite ? '已收藏' : '收藏'}
          className="pm-bottom-icon-btn"
        />
      </div>

      <div className="pm-bottom-summary">
        {offers.length > 1 && (
          <div className="pm-bottom-offer-row">
            <span className="pm-bottom-offer-name" title={activeOffer?.name}>
              {activeOffer?.name}
            </span>
            <button
              ref={changeOfferRef}
              type="button"
              onClick={onChangeOffer}
              className="pm-bottom-change-btn"
              aria-label="更换套餐"
            >
              <span>更换</span>
              <ChevronRight size={12} />
            </button>
          </div>
        )}
        <div className="pm-bottom-price-row">
          <span className="pm-bottom-price">
            <AnimatedCounter value={price} formatFn={(val) => money(val)} />
          </span>
          {!pointSummary && shortfall > 0 && (
            <span className="pm-bottom-shortfall" role="status" data-testid="product-points-shortfall">
              {shortfallText(shortfall)}
            </span>
          )}
        </div>
      </div>

      <button
        className="pm-bottom-buy"
        disabled={!onViewRecentOrder && purchaseDisabled}
        data-testid="mobile-buy-bar-cta"
        aria-label={showTopUp ? actionLabel : undefined}
        onClick={onViewRecentOrder ?? onBuy}
      >
        {showTopUp ? '去充值' : actionLabel}
      </button>
    </div>,
    document.body,
  )
}
