import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { getPreSalesEntry } from '../api/preSales'
import { getAuthSessionScopeKey } from '../auth/sessionContext'
import { useAuthStore } from '../stores/authStore'
import { parseSafeProductReturnTo, parseSafeProtectedReturnTo } from '../utils/returnTo'
import {
  DEFAULT_PRESALES_RETURN,
  prepareSupportReturnStateForPush,
} from '../utils/supportReturnNavigation'
import type { BuyerShopCsStatus, PreSalesEntry, PreSalesProductBrief } from '../types/support'

export const PRESALES_ENTRY_PRESENCE_FRESH_MS = 180_000
export const PRESALES_ENTRY_VISIBLE_REFRESH_MS = 60_000

export interface PreSalesCandidateProduct extends PreSalesProductBrief {
  merchantId?: number | null
}

export type PreSalesEntryStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface UsePreSalesEntryOptions {
  merchantId?: number
  productId?: number
  product?: PreSalesProductBrief | null
  enabled?: boolean
  /** Optional retry counter so explicit page retries synchronously invalidate prior settled/error probes. */
  retryKey?: number | string
}

export interface SharedPreSalesEntryController {
  entry: Extract<PreSalesEntry, { available: true }> | null
  status: PreSalesEntryStatus
  loading: boolean
  available: boolean
  aiEnabled: boolean
  resolvedConvNo: string | null
  shopCsStatus: BuyerShopCsStatus | null
  openPreSales: () => void
  product: PreSalesProductBrief | null
}

/**
 * Resolve a clean internal return path for the pre-sales back button, stripping
 * account-bound query params (e.g. `xboardAccountLinkId`) so return paths never
 * carry sensitive parameters across routes or sessions.
 */
/**
 * Build a LoginPage-compatible product returnTo path strictly preserving ONLY `/product/:id`
 * and an optional valid positive-int `offerId`, stripping account-bound parameters such as
 * `xboardAccountLinkId` (`P1-R5-03` / R1).
 */
function buildSanitizedProductLoginReturnTo(pathname: string, search: string): string | null {
  const basePath = parseSafeProductReturnTo(pathname)
  if (!basePath) return null
  const params = new URLSearchParams(search)
  const offerValues = params.getAll('offerId')
  if (offerValues.length === 1) {
    const withOffer = parseSafeProductReturnTo(`${basePath}?offerId=${encodeURIComponent(offerValues[0])}`)
    if (withOffer) return withOffer
  }
  return basePath
}

/**
 * Shared pre-sales qualification probe scoped by `(session, merchantId, productId)`.
 * Keeps product detail bars and triggers on ONE probe request, synchronously resets
 * across account or target switches (`P0-15`), and navigates directly to the full-page
 * `/pre-sales/*` experience across mobile, tablet, and desktop.
 */
export function usePreSalesEntry({
  merchantId,
  productId,
  product = null,
  enabled = true,
  retryKey,
}: UsePreSalesEntryOptions): SharedPreSalesEntryController {
  const navigate = useNavigate()
  const location = useLocation()
  const isLoggedIn = useAuthStore((s) => s.isLoggedIn)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)

  const resolvedProductId = productId ?? product?.id
  const shouldProbe = Boolean(enabled && (merchantId != null || resolvedProductId != null))

  // Bump probeEpoch synchronously whenever probing re-enables (e.g. after error -> retry)
  // so stale prior `error` or `ready` snapshots for the same product never leak into the new probe (P1-04).
  const [prevShouldProbe, setPrevShouldProbe] = useState(shouldProbe)
  const [probeEpoch, setProbeEpoch] = useState(0)
  if (shouldProbe !== prevShouldProbe) {
    setPrevShouldProbe(shouldProbe)
    if (shouldProbe) {
      setProbeEpoch((n) => n + 1)
    }
  }

  const targetKey = `${currentSessionKey ?? 'guest'}:${merchantId ?? ''}:${resolvedProductId ?? ''}:${probeEpoch}:${retryKey ?? ''}`

  const [entryState, setEntryState] = useState<{
    scope: string
    status: 'ready' | 'error'
    entry: PreSalesEntry | null
    fetchedAtMs: number
  } | null>(null)
  const [presenceExpiredAt, setPresenceExpiredAt] = useState<{
    scope: string
    fetchedAtMs: number
  } | null>(null)
  const reqSeqRef = useRef(0)
  const silentRefreshInFlightRef = useRef(false)
  const entryStateRef = useRef(entryState)
  entryStateRef.current = entryState

  useEffect(() => {
    if (!shouldProbe) {
      setEntryState(null)
      setPresenceExpiredAt(null)
      silentRefreshInFlightRef.current = false
      return
    }
    const seq = ++reqSeqRef.current
    const reqScope = targetKey
    silentRefreshInFlightRef.current = false
    getPreSalesEntry({
      ...(resolvedProductId != null ? { productId: resolvedProductId } : {}),
      ...(merchantId != null ? { merchantId } : {}),
    })
      .then((res) => {
        if (seq !== reqSeqRef.current) return
        setPresenceExpiredAt(null)
        setEntryState({ scope: reqScope, status: 'ready', entry: res, fetchedAtMs: Date.now() })
      })
      .catch(() => {
        if (seq !== reqSeqRef.current) return
        setPresenceExpiredAt(null)
        setEntryState({ scope: reqScope, status: 'error', entry: null, fetchedAtMs: Date.now() })
      })
    return () => {
      reqSeqRef.current += 1
      silentRefreshInFlightRef.current = false
    }
  }, [shouldProbe, merchantId, resolvedProductId, targetKey])

  const matchedState = entryState?.scope === targetKey ? entryState : null
  const status: PreSalesEntryStatus = !shouldProbe
    ? 'idle'
    : matchedState
      ? matchedState.status
      : 'loading'
  const loading = status === 'loading'
  const rawEntry = status === 'ready' ? matchedState?.entry ?? null : null
  const entry = rawEntry && rawEntry.available ? rawEntry : null
  const resolvedConvNo = entry?.existingConversationNo ?? null
  const rawShopCsStatus = entry?.shopCsStatus ?? null
  const fetchedAtMs = matchedState?.status === 'ready' ? matchedState.fetchedAtMs : null

  useEffect(() => {
    if (!shouldProbe || !rawShopCsStatus || rawShopCsStatus.presenceMode !== 'redis' || rawShopCsStatus.status === 'unknown' || fetchedAtMs === null) {
      return
    }
    const remainingMs = PRESALES_ENTRY_PRESENCE_FRESH_MS - (Date.now() - fetchedAtMs)
    if (remainingMs <= 0) {
      setPresenceExpiredAt({ scope: targetKey, fetchedAtMs })
      return
    }
    const timer = window.setTimeout(() => {
      setPresenceExpiredAt({ scope: targetKey, fetchedAtMs })
    }, remainingMs)
    return () => window.clearTimeout(timer)
  }, [shouldProbe, rawShopCsStatus, fetchedAtMs, targetKey])

  useEffect(() => {
    if (!shouldProbe || typeof document === 'undefined') return
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return
      const current = entryStateRef.current
      if (!current || current.scope !== targetKey || current.status !== 'ready') return
      if (silentRefreshInFlightRef.current) return
      if (Date.now() - current.fetchedAtMs < PRESALES_ENTRY_VISIBLE_REFRESH_MS) return
      const seq = ++reqSeqRef.current
      const reqScope = targetKey
      silentRefreshInFlightRef.current = true
      getPreSalesEntry({
        ...(resolvedProductId != null ? { productId: resolvedProductId } : {}),
        ...(merchantId != null ? { merchantId } : {}),
      })
        .then((res) => {
          if (seq !== reqSeqRef.current) return
          setPresenceExpiredAt(null)
          setEntryState({ scope: reqScope, status: 'ready', entry: res, fetchedAtMs: Date.now() })
        })
        .catch(() => {
          // Keep existing settled entry; original fetchedAtMs naturally hides stale presence after 3 min.
        })
        .finally(() => {
          if (seq === reqSeqRef.current) {
            silentRefreshInFlightRef.current = false
          }
        })
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [shouldProbe, merchantId, resolvedProductId, targetKey])

  const isPresenceStale = Boolean(
    fetchedAtMs !== null
    && (
      (presenceExpiredAt?.scope === targetKey && presenceExpiredAt.fetchedAtMs === fetchedAtMs)
      || Date.now() - fetchedAtMs >= PRESALES_ENTRY_PRESENCE_FRESH_MS
    ),
  )
  const shopCsStatus: BuyerShopCsStatus | null = rawShopCsStatus
    ? (isPresenceStale && rawShopCsStatus.status !== 'unknown'
        ? { status: 'unknown', presenceMode: rawShopCsStatus.presenceMode }
        : rawShopCsStatus)
    : null

  const openPreSales = useCallback(() => {
    if (!entry) return
    if (entry.requiresLogin || !isLoggedIn) {
      // P1-04 + P1-R5-03: use canonical safe returnTo contracts honored by LoginPage,
      // stripping account-bound query parameters (e.g. xboardAccountLinkId) on PDP links.
      const productReturn = buildSanitizedProductLoginReturnTo(location.pathname, location.search)
      if (productReturn) {
        navigate(`/login?returnTo=${encodeURIComponent(productReturn)}`)
        return
      }
      const shopReturn = parseSafeProtectedReturnTo(location.pathname)
      if (shopReturn && shopReturn.startsWith('/shops/')) {
        navigate('/login', { state: { returnTo: shopReturn } })
        return
      }
      const params = new URLSearchParams()
      params.set('merchantId', String(entry.merchantId))
      const targetProductId = product?.id ?? resolvedProductId
      if (targetProductId != null) params.set('productId', String(targetProductId))
      navigate('/login', { state: { returnTo: `/pre-sales/new?${params.toString()}` } })
      return
    }

    const returnState = prepareSupportReturnStateForPush({
      location: { pathname: location.pathname, search: location.search },
      currentSessionKey,
      allowHistoryBack: true,
      defaultSupportLabel: DEFAULT_PRESALES_RETURN.returnLabel,
    }) ?? {
      entrySessionKey: currentSessionKey,
      returnTo: DEFAULT_PRESALES_RETURN.returnTo,
      returnLabel: DEFAULT_PRESALES_RETURN.returnLabel,
      returnViaHistoryBack: false,
    }

    const candidateWithMerchant: PreSalesCandidateProduct | null = product
      ? { ...product, merchantId: entry.merchantId }
      : null
    const targetProductId = product?.id ?? resolvedProductId

    if (resolvedConvNo) {
      const q = targetProductId != null ? `?productId=${targetProductId}` : ''
      navigate(`/pre-sales/${encodeURIComponent(resolvedConvNo)}${q}`, {
        state: {
          ...returnState,
          candidateProduct: candidateWithMerchant,
        },
      })
      return
    }

    const params = new URLSearchParams()
    params.set('merchantId', String(entry.merchantId))
    if (targetProductId != null) params.set('productId', String(targetProductId))
    navigate(`/pre-sales/new?${params.toString()}`, {
      state: {
        ...returnState,
        merchantName: entry.merchantName,
        candidateProduct: candidateWithMerchant,
        aiEnabled: entry.aiEnabled,
        aiDisclosureVersion: entry.aiDisclosureVersion,
        serviceHoursText: entry.serviceHoursText,
        requiresEmailVerification: entry.requiresEmailVerification,
        canStart: entry.canStart,
      },
    })
  }, [currentSessionKey, entry, isLoggedIn, location.pathname, location.search, navigate, product, resolvedConvNo, resolvedProductId])

  return {
    entry,
    status,
    loading,
    available: Boolean(entry),
    aiEnabled: Boolean(entry?.aiEnabled),
    resolvedConvNo,
    shopCsStatus,
    openPreSales,
    product,
  }
}
