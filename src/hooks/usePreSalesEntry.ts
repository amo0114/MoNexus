import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { getPreSalesEntry } from '../api/preSales'
import { getAuthSessionScopeKey } from '../auth/sessionContext'
import { useAuthStore } from '../stores/authStore'
import { parseSafeProductReturnTo, parseSafeProtectedReturnTo } from '../utils/returnTo'
import type { PreSalesEntry, PreSalesProductBrief } from '../types/support'

export interface PreSalesCandidateProduct extends PreSalesProductBrief {
  merchantId?: number | null
}

export interface UsePreSalesEntryOptions {
  merchantId?: number
  product?: PreSalesProductBrief | null
  enabled?: boolean
}

export interface SharedPreSalesEntryController {
  entry: Extract<PreSalesEntry, { available: true }> | null
  available: boolean
  aiEnabled: boolean
  resolvedConvNo: string | null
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

function resolveReturnMeta(pathname: string): { returnTo: string; returnLabel: string } {
  const safeProduct = parseSafeProductReturnTo(pathname)
  if (safeProduct) {
    return { returnTo: safeProduct, returnLabel: '返回商品详情' }
  }
  const safeShop = parseSafeProtectedReturnTo(pathname)
  if (safeShop && safeShop.startsWith('/shops/')) {
    return { returnTo: safeShop, returnLabel: '返回店铺' }
  }
  return { returnTo: '/support?tab=pre-sales', returnLabel: '返回客服消息' }
}

/**
 * Shared pre-sales qualification probe scoped by `(session, merchantId, productId)`.
 * Keeps product detail bars and triggers on ONE probe request, synchronously resets
 * across account or target switches (`P0-15`), and navigates directly to the full-page
 * `/pre-sales/*` experience across mobile, tablet, and desktop.
 */
export function usePreSalesEntry({
  merchantId,
  product = null,
  enabled = true,
}: UsePreSalesEntryOptions): SharedPreSalesEntryController {
  const navigate = useNavigate()
  const location = useLocation()
  const isLoggedIn = useAuthStore((s) => s.isLoggedIn)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)

  const productId = product?.id
  const targetKey = `${currentSessionKey ?? 'guest'}:${merchantId ?? ''}:${productId ?? ''}`

  const [entryState, setEntryState] = useState<{
    scope: string
    entry: PreSalesEntry
  } | null>(null)
  const reqSeqRef = useRef(0)

  useEffect(() => {
    if (!enabled || (!merchantId && !productId)) return
    const seq = ++reqSeqRef.current
    const reqScope = targetKey
    getPreSalesEntry({
      ...(productId ? { productId } : {}),
      ...(merchantId ? { merchantId } : {}),
    })
      .then((res) => {
        if (seq !== reqSeqRef.current) return
        setEntryState({ scope: reqScope, entry: res })
      })
      .catch(() => {
        if (seq !== reqSeqRef.current) return
        setEntryState(null)
      })
    return () => {
      reqSeqRef.current += 1
    }
  }, [enabled, merchantId, productId, targetKey])

  const rawEntry = entryState?.scope === targetKey ? entryState.entry : null
  const entry = rawEntry && rawEntry.available ? rawEntry : null
  const resolvedConvNo = entry?.existingConversationNo ?? null

  const openPreSales = useCallback(() => {
    if (!entry) return
    const { returnTo, returnLabel } = resolveReturnMeta(location.pathname)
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
      if (product) params.set('productId', String(product.id))
      navigate('/login', { state: { returnTo: `/pre-sales/new?${params.toString()}` } })
      return
    }

    const candidateWithMerchant: PreSalesCandidateProduct | null = product
      ? { ...product, merchantId: entry.merchantId }
      : null

    if (resolvedConvNo) {
      const q = product ? `?productId=${product.id}` : ''
      navigate(`/pre-sales/${encodeURIComponent(resolvedConvNo)}${q}`, {
        state: {
          entrySessionKey: currentSessionKey,
          candidateProduct: candidateWithMerchant,
          returnTo,
          returnLabel,
        },
      })
      return
    }

    const params = new URLSearchParams()
    params.set('merchantId', String(entry.merchantId))
    if (product) params.set('productId', String(product.id))
    navigate(`/pre-sales/new?${params.toString()}`, {
      state: {
        entrySessionKey: currentSessionKey,
        merchantName: entry.merchantName,
        candidateProduct: candidateWithMerchant,
        aiEnabled: entry.aiEnabled,
        aiDisclosureVersion: entry.aiDisclosureVersion,
        serviceHoursText: entry.serviceHoursText,
        requiresEmailVerification: entry.requiresEmailVerification,
        canStart: entry.canStart,
        returnTo,
        returnLabel,
      },
    })
  }, [currentSessionKey, entry, isLoggedIn, location.pathname, location.search, navigate, product, resolvedConvNo])

  return {
    entry,
    available: Boolean(entry),
    aiEnabled: Boolean(entry?.aiEnabled),
    resolvedConvNo,
    openPreSales,
    product,
  }
}
