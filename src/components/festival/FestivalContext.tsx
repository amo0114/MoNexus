import { createContext, useContext } from 'react'
import type { Festival2027Phase } from '../../types/config'
import type { FestivalDesktopMode } from '../../hooks/useFestival2027'
import type { NewYear2027ResetStatusResponse } from '../../api/festivalReset'

export interface FestivalContextValue {
  phase: Festival2027Phase
  rawPhase: Festival2027Phase
  featureActive: boolean
  decorHidden: boolean
  toggleDecorHidden: () => void
  desktopMode: FestivalDesktopMode
  newYearReset: {
    status: NewYear2027ResetStatusResponse | null
    showEntry: boolean
    bannerCollapsed: boolean
    openDrawer: () => void
    collapseBanner: () => void
  }
}

const noop = () => {}

const DEFAULT_FESTIVAL_CONTEXT: FestivalContextValue = {
  phase: 'off',
  rawPhase: 'off',
  featureActive: false,
  decorHidden: false,
  toggleDecorHidden: noop,
  desktopMode: 'hidden',
  newYearReset: {
    status: null,
    showEntry: false,
    bannerCollapsed: false,
    openDrawer: noop,
    collapseBanner: noop,
  },
}

export const FestivalContext = createContext<FestivalContextValue>(DEFAULT_FESTIVAL_CONTEXT)

export function useFestivalContext(): FestivalContextValue {
  return useContext(FestivalContext)
}
