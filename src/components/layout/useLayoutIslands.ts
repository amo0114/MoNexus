import { useLayoutEffect, useRef, useState } from 'react'
import { isActionableActivity, isOrderActivity, isQuietFeedback, isUrgentFeedback, useAppStore } from '../../stores/appStore'
import { useIslandExpiry, useIslandQueuePause } from '../../hooks/useIslandQueuePause'
import { useFeedbackTimeout } from '../../hooks/useFeedbackPresentation'
import type { OrderIslandPhase } from '../OrderSuccessIsland'

interface LayoutIslandsOptions {
  isMobileViewport: boolean
  /** The mobile search card is open or animating; islands yield to it. */
  searchBusy: boolean
  modalOpen: boolean
  pathname: string
  /** Immersive mobile routes without a site navbar must not claim island hosting. */
  islandHostingDisabled?: boolean
}

/** Chooses which feedback can use the navbar and preserves obscured islands. */
export function useLayoutIslands({
  isMobileViewport,
  searchBusy,
  modalOpen,
  pathname,
  islandHostingDisabled = false,
}: LayoutIslandsOptions) {
  const islandActive = isMobileViewport && !islandHostingDisabled
  const islandNotice = useAppStore((s) => s.islandNotice)
  const firstFeedback = useAppStore((s) => s.feedbackQueue[0])
  const urgentFeedback = islandActive && firstFeedback && isUrgentFeedback(firstFeedback.type) ? firstFeedback : null
  const queuedOrdinary = useAppStore((s) => s.feedbackQueue.find((item) => !isUrgentFeedback(item.type)))
  const ordinaryFeedback = islandActive && !islandNotice ? queuedOrdinary : undefined
  const quietFeedback = ordinaryFeedback && isQuietFeedback(ordinaryFeedback) ? ordinaryFeedback : null
  const navbarFeedback = urgentFeedback ?? (quietFeedback ? null : ordinaryFeedback ?? null)
  const obscured = islandHostingDisabled || searchBusy || modalOpen || Boolean(urgentFeedback)
  const orderNotice = isOrderActivity(islandNotice?.kind) ? islandNotice : null
  const favoriteNotice = islandNotice?.kind === 'favorite' ? islandNotice : null
  const actionNotice = isActionableActivity(islandNotice?.kind) ? islandNotice : null
  const quietNotice = islandNotice && !orderNotice && !favoriteNotice && !actionNotice ? islandNotice : quietFeedback
  const [actionIslandOpen, setActionIslandOpen] = useState(false)
  const actionIslandVisible = islandActive && actionIslandOpen && !obscured
  const [favoriteIslandOpen, setFavoriteIslandOpen] = useState(false)
  const favoriteIslandVisible = islandActive && favoriteIslandOpen && !obscured
  const [orderIslandOpen, setOrderIslandOpen] = useState(false)
  const [orderIslandPhase, setOrderIslandPhase] = useState<OrderIslandPhase>('processing')
  const [orderIslandHeight, setOrderIslandHeight] = useState(132)
  const orderIslandVisible = islandActive && orderIslandOpen && !obscured
  const [quietIslandOpen, setQuietIslandOpen] = useState(false)
  const quietIslandVisible = islandActive && quietIslandOpen && !obscured
  const clearIslandNotice = useAppStore((s) => s.clearIslandNotice)
  const setIslandNoticeAvailable = useAppStore((s) => s.setIslandNoticeAvailable)
  const previousPathname = useRef(pathname)
  useLayoutEffect(() => {
    if (previousPathname.current === pathname) return
    previousPathname.current = pathname
    // Actionable feedback follows the mounted layout, including when the
    // points dock navigates to Profile to open a sheet there.
    const current = useAppStore.getState().islandNotice
    if (current && !isActionableActivity(current.kind)) clearIslandNotice(current.id)
  }, [pathname, clearIslandNotice])
  useLayoutEffect(() => {
    const store = useAppStore.getState()
    if (islandActive) {
      store.setIslandNoticeAvailable(true)
    } else {
      store.setIslandNoticeAvailable(false)
      if (!isMobileViewport) store.flushMobileFeedback()
    }
    return () => setIslandNoticeAvailable(false)
  }, [islandActive, isMobileViewport, setIslandNoticeAvailable])
  useIslandQueuePause(obscured, islandActive)

  const [quietInteracting, setQuietInteracting] = useState(false)
  const dismissQuiet = () => {
    if (quietFeedback) useAppStore.getState().removeToast(quietFeedback.id)
    else if (quietNotice) clearIslandNotice(quietNotice.id)
  }
  useFeedbackTimeout(quietNotice, islandNotice?.durationMs ?? 2400,
    !quietIslandVisible || quietInteracting, dismissQuiet)
  useIslandExpiry(favoriteNotice?.id, favoriteNotice?.durationMs ?? 2400, !favoriteIslandOpen || obscured)

  useLayoutEffect(() => {
    if (orderIslandVisible) {
      document.documentElement.style.setProperty(
        '--order-island-bottom', `calc(var(--safe-top) + ${12 + orderIslandHeight}px)`,
      )
    }
    return () => {
      document.documentElement.style.removeProperty('--order-island-bottom')
    }
  }, [orderIslandVisible, orderIslandHeight])

  return {
    islandNotice,
    orderNotice,
    favoriteNotice,
    actionNotice,
    quietNotice,
    navbarFeedback,
    searchFeedback: urgentFeedback,
    obscured,
    dismissQuiet,
    setQuietInteracting,
    actionIslandVisible,
    favoriteIslandVisible,
    orderIslandVisible,
    quietIslandVisible,
    orderIslandPhase,
    orderIslandHeight,
    setActionIslandOpen,
    setFavoriteIslandOpen,
    setOrderIslandOpen,
    setOrderIslandPhase,
    setOrderIslandHeight,
    setQuietIslandOpen,
    clearIslandNotice,
  }
}
