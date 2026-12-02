import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isActionableActivity, isOrderActivity, useAppStore } from '../../stores/appStore'
import { useIslandExpiry, useIslandQueuePause } from '../../hooks/useIslandQueuePause'
import type { OrderIslandPhase } from '../OrderSuccessIsland'

interface LayoutIslandsOptions {
  isMobileViewport: boolean
  /** The mobile search card is open or animating; islands yield to it. */
  searchBusy: boolean
  modalOpen: boolean
  pathname: string
}

/** Routes the current island notice to one of the four mobile navbar islands and tracks their visibility. */
export function useLayoutIslands({ isMobileViewport, searchBusy, modalOpen, pathname }: LayoutIslandsOptions) {
  const obscured = searchBusy || modalOpen
  const islandNotice = useAppStore((s) => s.islandNotice)
  const orderNotice = isOrderActivity(islandNotice?.kind) ? islandNotice : null
  const favoriteNotice = islandNotice?.kind === 'favorite' ? islandNotice : null
  const actionNotice = isActionableActivity(islandNotice?.kind) ? islandNotice : null
  const quietNotice = islandNotice && !orderNotice && !favoriteNotice && !actionNotice ? islandNotice : null
  const [actionIslandOpen, setActionIslandOpen] = useState(false)
  const actionIslandVisible = isMobileViewport && actionIslandOpen && !obscured
  const [favoriteIslandOpen, setFavoriteIslandOpen] = useState(false)
  const favoriteIslandVisible = isMobileViewport && favoriteIslandOpen && !obscured
  const [orderIslandOpen, setOrderIslandOpen] = useState(false)
  const [orderIslandPhase, setOrderIslandPhase] = useState<OrderIslandPhase>('processing')
  const [orderIslandHeight, setOrderIslandHeight] = useState(132)
  const orderIslandVisible = isMobileViewport && orderIslandOpen && !obscured
  const [quietIslandOpen, setQuietIslandOpen] = useState(false)
  const quietIslandVisible = isMobileViewport && quietIslandOpen && !obscured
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
  // Public/auth routes render Toast without Layout. Only advertise the island
  // while this mobile navbar is actually mounted; leaving it demotes an
  // in-flight quiet notification back to the universally visible banner.
  useEffect(() => {
    setIslandNoticeAvailable(isMobileViewport)
    return () => setIslandNoticeAvailable(false)
  }, [isMobileViewport, setIslandNoticeAvailable])
  useIslandQueuePause(obscured, isMobileViewport)
  const briefNotice = quietNotice ?? favoriteNotice
  const briefVisible = quietNotice
    ? quietIslandVisible
    : Boolean(favoriteNotice && favoriteIslandOpen && !obscured)
  useIslandExpiry(briefNotice?.id, briefNotice?.durationMs ?? 2400, !briefVisible)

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
