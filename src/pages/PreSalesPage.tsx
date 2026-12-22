import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ArrowLeft, MessageSquare } from 'lucide-react'
import { getPreSalesEntry } from '../api/preSales'
import { getPublicProductDetail } from '../api/catalog'
import { getAuthSessionScopeKey } from '../auth/sessionContext'
import PreSalesChatPanel, { type PreSalesPanelSyncSnapshot } from '../components/preSales/PreSalesChatPanel'
import { PreSalesRightRail } from '../components/preSales/PreSalesContextRail'
import { Skeleton } from '../components/ui/Skeleton'
import { useIsDesktopViewport, useIsMobileViewport } from '../hooks/useMediaQuery'
import { useAuthStore } from '../stores/authStore'
import type { PreSalesEntry, PreSalesProductBrief } from '../types/support'

interface PreSalesLocationState {
  entrySessionKey?: string | null
  merchantName?: string
  candidateProduct?: PreSalesProductBrief | null
  aiEnabled?: boolean
  aiDisclosureVersion?: string | null
  serviceHoursText?: string | null
  requiresEmailVerification?: boolean
  canStart?: boolean
  returnTo?: string
  returnLabel?: string
}

const DEFAULT_RETURN = {
  returnTo: '/support?tab=pre-sales',
  returnLabel: '返回客服消息',
}

/** Accept only validated internal app routes for the back link (`design-spec.md` §03). */
function resolveSafeReturn(
  locState: PreSalesLocationState | null,
): { returnTo: string; returnLabel: string; isSupportList: boolean } {
  const raw = locState?.returnTo
  if (
    typeof raw === 'string'
    && raw.startsWith('/')
    && !raw.startsWith('//')
    && /^\/(product\/[^/?#]+|shops\/[^/?#]+|support(?:\?[^#]*)?)(?:\?[^#]*)?$/.test(raw)
  ) {
    const isSupportList = raw.startsWith('/support')
    const label = typeof locState?.returnLabel === 'string' && locState.returnLabel.trim().length > 0
      ? locState.returnLabel.trim()
      : raw.startsWith('/product/')
        ? '返回商品详情'
        : raw.startsWith('/shops/')
          ? '返回店铺'
          : DEFAULT_RETURN.returnLabel
    return { returnTo: raw, returnLabel: label, isSupportList }
  }
  return { ...DEFAULT_RETURN, isSupportList: true }
}

/**
 * Full-page buyer pre-sales conversation workspace (`/pre-sales/:conversationNo` and `/pre-sales/new`).
 * - Desktop (`≥1024px`): Option B centered 2-column full-height layout (`732px` chat + `288px` context rail, no Footer).
 * - Tablet (`768–1023px`): Single-column card with inline product context bar.
 * - Mobile (`<768px`): Full-screen immersive IM layout (no site Navbar/Footer/BottomTabBar).
 */
export default function PreSalesPage() {
  const { conversationNo } = useParams<{ conversationNo?: string }>()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const location = useLocation()
  const locState = (location.state as PreSalesLocationState | null) ?? null
  const isMobileViewport = useIsMobileViewport()
  const isDesktopViewport = useIsDesktopViewport()
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)

  const merchantIdParam = Number(searchParams.get('merchantId') ?? '')
  const productIdParam = Number(searchParams.get('productId') ?? '')
  const merchantId = Number.isInteger(merchantIdParam) && merchantIdParam > 0 ? merchantIdParam : undefined
  const productId = Number.isInteger(productIdParam) && productIdParam > 0 ? productIdParam : undefined

  const entryScopeKey = `${currentSessionKey ?? 'guest'}:${conversationNo ?? 'new'}:${merchantId ?? ''}:${productId ?? ''}`
  const productScopeKey = `${currentSessionKey ?? 'guest'}:${productId ?? ''}`

  const [entryState, setEntryState] = useState<{
    scope: string
    status: 'loading' | 'ready' | 'error'
    entry: PreSalesEntry | null
  } | null>(null)
  const [fetchedProductState, setFetchedProductState] = useState<{
    scope: string
    product: PreSalesProductBrief | null
  } | null>(null)
  const [panelSyncState, setPanelSyncState] = useState<{
    scope: string
    snapshot: PreSalesPanelSyncSnapshot
  } | null>(null)

  const switchProductActionRef = useRef<(() => void) | null>(null)
  const safeReturn = useMemo(() => resolveSafeReturn(locState), [locState])

  // Hydrate candidateProduct when landing via URL (`?productId=...`) without router state.
  useEffect(() => {
    if (locState?.candidateProduct && (!productId || locState.candidateProduct.id === productId)) {
      setFetchedProductState({ scope: productScopeKey, product: locState.candidateProduct })
      return
    }
    if (!productId) {
      setFetchedProductState({ scope: productScopeKey, product: null })
      return
    }
    let cancelled = false
    getPublicProductDetail(productId)
      .then((p) => {
        if (cancelled) return
        setFetchedProductState({
          scope: productScopeKey,
          product: { id: p.id, name: p.name, imageUrl: p.imageUrl ?? null, price: p.price },
        })
      })
      .catch(() => {
        if (!cancelled) setFetchedProductState({ scope: productScopeKey, product: null })
      })
    return () => { cancelled = true }
  }, [productId, locState?.candidateProduct, productScopeKey])

  const candidateProduct = fetchedProductState?.scope === productScopeKey
    ? fetchedProductState.product
    : (locState?.candidateProduct && (!productId || locState.candidateProduct.id === productId)
        ? locState.candidateProduct
        : null)

  // Hydrate entry metadata on `/pre-sales/new` (always verifies live qualification on reload/session change).
  useEffect(() => {
    if (conversationNo || (!merchantId && !productId)) return
    let cancelled = false
    setEntryState({ scope: entryScopeKey, status: 'loading', entry: null })
    getPreSalesEntry({
      ...(productId ? { productId } : {}),
      ...(merchantId ? { merchantId } : {}),
    })
      .then((res) => {
        if (cancelled) return
        if (res.available && res.requiresLogin) {
          navigate('/login', {
            replace: true,
            state: { returnTo: `${location.pathname}${location.search}` },
          })
          return
        }
        setEntryState({ scope: entryScopeKey, status: 'ready', entry: res })
        if (res.available && res.existingConversationNo) {
          const q = productId ? `?productId=${productId}` : ''
          navigate(`/pre-sales/${encodeURIComponent(res.existingConversationNo)}${q}`, {
            replace: true,
            state: {
              ...(candidateProduct ? { candidateProduct } : {}),
              returnTo: safeReturn.returnTo,
              returnLabel: safeReturn.returnLabel,
            },
          })
        }
      })
      .catch(() => {
        if (!cancelled) setEntryState({ scope: entryScopeKey, status: 'error', entry: null })
      })
    return () => { cancelled = true }
  }, [
    conversationNo,
    merchantId,
    productId,
    entryScopeKey,
    navigate,
    location.pathname,
    location.search,
    candidateProduct,
    safeReturn.returnTo,
    safeReturn.returnLabel,
  ])

  const handleSyncSnapshotChange = useCallback((snapshot: PreSalesPanelSyncSnapshot) => {
    setPanelSyncState({ scope: entryScopeKey, snapshot })
  }, [entryScopeKey])

  const scopedEntryState = entryState?.scope === entryScopeKey ? entryState : null
  const entry = scopedEntryState?.entry ?? null
  const entryOk = entry && entry.available ? entry : null
  // P0-15: only trust router-state entry hints when they belong to the exact same auth session.
  const sameSessionLocState = locState && locState.entrySessionKey === currentSessionKey ? locState : null
  const hasRouterEntryFallback = Boolean(sameSessionLocState?.merchantName && !conversationNo)
  const isNewEntryLoading = !conversationNo && Boolean(merchantId || productId) && !hasRouterEntryFallback && (!scopedEntryState || scopedEntryState.status === 'loading')
  const isNewEntryUnavailable =
    !conversationNo
    && (
      (!merchantId && !productId)
      || (scopedEntryState?.status === 'ready' && entry !== null && !entry.available)
      || (scopedEntryState?.status === 'error' && !hasRouterEntryFallback)
    )

  const panelSync = panelSyncState?.scope === entryScopeKey ? panelSyncState.snapshot : null
  const detail = panelSync?.detail ?? null
  const switchingProduct = panelSync?.switchingProduct ?? false
  const fatalError = panelSync?.fatalError ?? false

  const resolvedMerchantId = detail?.merchantId ?? entryOk?.merchantId ?? merchantId
  const resolvedMerchantName = detail?.merchantName ?? entryOk?.merchantName ?? sameSessionLocState?.merchantName ?? '店铺售前咨询'
  const resolvedServiceHours = detail ? detail.serviceHoursText : (entryOk?.serviceHoursText ?? sameSessionLocState?.serviceHoursText ?? null)
  const resolvedAiEnabled = detail ? detail.aiEnabled : (entryOk?.aiEnabled ?? sameSessionLocState?.aiEnabled ?? false)
  const showDesktopRail = isDesktopViewport && !fatalError && !isNewEntryUnavailable && !isNewEntryLoading && (!conversationNo || Boolean(detail))
  const showSwitchProductCard = Boolean(
    detail
    && detail.status === 'open'
    && candidateProduct
    && detail.sourceProduct?.id !== candidateProduct.id,
  )

  const panelKey = `${currentSessionKey ?? 'guest'}:${conversationNo ?? 'new'}:${merchantId ?? ''}:${productId ?? ''}`

  if (isMobileViewport) {
    return (
      <div
        key={panelKey}
        className="flex-1 min-h-min flex flex-col w-full bg-[var(--color-surface)]"
        data-testid="presales-page"
      >
        {isNewEntryLoading ? (
          <div className="space-y-3 p-4 flex-1" role="status" aria-label="正在加载售前咨询" data-testid="presales-chat-skeleton">
            <Skeleton className="h-14 w-full rounded-xl" />
            <Skeleton className="h-16 w-full rounded-xl" />
            <Skeleton className="h-24 w-4/5 rounded-xl" />
          </div>
        ) : isNewEntryUnavailable ? (
          <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-3" data-testid="presales-entry-unavailable">
            <p className="text-base font-bold text-[var(--color-text)]">暂时无法发起售前咨询</p>
            <p className="text-xs text-[var(--color-text-muted)]">该店铺暂未开放售前咨询，或目标商品当前不可用。</p>
            <Link to={safeReturn.returnTo} className="btn-secondary btn-sm mt-1">
              {safeReturn.returnLabel}
            </Link>
          </div>
        ) : (
          <PreSalesChatPanel
            conversationNo={conversationNo ?? null}
            merchantId={entryOk?.merchantId ?? merchantId}
            merchantName={entryOk?.merchantName ?? sameSessionLocState?.merchantName}
            candidateProduct={candidateProduct}
            initialAiEnabled={entryOk?.aiEnabled ?? sameSessionLocState?.aiEnabled ?? false}
            initialAiDisclosureVersion={entryOk?.aiDisclosureVersion ?? sameSessionLocState?.aiDisclosureVersion ?? null}
            initialServiceHoursText={entryOk?.serviceHoursText ?? sameSessionLocState?.serviceHoursText ?? null}
            requiresEmailVerification={entryOk?.requiresEmailVerification ?? sameSessionLocState?.requiresEmailVerification ?? false}
            canStart={entryOk?.canStart ?? sameSessionLocState?.canStart ?? true}
            mobileImmersive
            returnTo={safeReturn.returnTo}
            returnLabel={safeReturn.returnLabel}
            hideInlineProductContext={false}
            onConversationCreated={(created) => {
              navigate(`/pre-sales/${encodeURIComponent(created.conversationNo)}`, {
                replace: true,
                state: {
                  returnTo: safeReturn.returnTo,
                  returnLabel: safeReturn.returnLabel,
                },
              })
            }}
          />
        )}
      </div>
    )
  }

  return (
    <div
      key={panelKey}
      className="fade-in w-full max-w-[1040px] mx-auto flex-1 min-h-min flex flex-col"
      data-testid="presales-page"
    >
      {/* Top lightweight return & navigation row (60px desktop / 52px tablet) */}
      <div className="shrink-0 h-[52px] lg:h-[60px] flex items-center justify-between gap-4">
        <Link
          to={safeReturn.returnTo}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors"
          data-testid="presales-back-link"
        >
          <ArrowLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{safeReturn.returnLabel}</span>
        </Link>
        {!safeReturn.isSupportList && (
          <Link
            to="/support?tab=pre-sales"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors"
            data-testid="presales-all-messages-link"
          >
            <MessageSquare className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>全部客服消息</span>
          </Link>
        )}
      </div>

      {/* Main workspace: Desktop 2-column Option B (732 + 20 + 288) / Tablet single column */}
      <div className="flex-1 min-h-min flex items-stretch gap-5">
        <div className="card !p-0 flex-1 min-w-0 min-h-min flex flex-col overflow-hidden">
          {isNewEntryLoading ? (
            <div className="space-y-3 p-5 flex-1" role="status" aria-label="正在加载售前咨询" data-testid="presales-chat-skeleton">
              <Skeleton className="h-14 w-full rounded-xl" />
              <Skeleton className="h-16 w-full rounded-xl" />
              <Skeleton className="h-24 w-4/5 rounded-xl" />
            </div>
          ) : isNewEntryUnavailable ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center gap-3" data-testid="presales-entry-unavailable">
              <p className="text-base font-bold text-[var(--color-text)]">暂时无法发起售前咨询</p>
              <p className="text-xs text-[var(--color-text-muted)]">该店铺暂未开放售前咨询，或目标商品当前不可用。</p>
              <Link to={safeReturn.returnTo} className="btn-secondary btn-sm mt-1">
                {safeReturn.returnLabel}
              </Link>
            </div>
          ) : (
            <PreSalesChatPanel
              conversationNo={conversationNo ?? null}
              merchantId={entryOk?.merchantId ?? merchantId}
              merchantName={entryOk?.merchantName ?? sameSessionLocState?.merchantName}
              candidateProduct={candidateProduct}
              initialAiEnabled={entryOk?.aiEnabled ?? sameSessionLocState?.aiEnabled ?? false}
              initialAiDisclosureVersion={entryOk?.aiDisclosureVersion ?? sameSessionLocState?.aiDisclosureVersion ?? null}
              initialServiceHoursText={entryOk?.serviceHoursText ?? sameSessionLocState?.serviceHoursText ?? null}
              requiresEmailVerification={entryOk?.requiresEmailVerification ?? sameSessionLocState?.requiresEmailVerification ?? false}
              canStart={entryOk?.canStart ?? sameSessionLocState?.canStart ?? true}
              hideInlineProductContext={showDesktopRail}
              onSyncSnapshotChange={handleSyncSnapshotChange}
              switchProductActionRef={switchProductActionRef}
              onConversationCreated={(created) => {
                navigate(`/pre-sales/${encodeURIComponent(created.conversationNo)}`, {
                  replace: true,
                  state: {
                    returnTo: safeReturn.returnTo,
                    returnLabel: safeReturn.returnLabel,
                  },
                })
              }}
            />
          )}
        </div>

        {showDesktopRail && (
          <PreSalesRightRail
            merchantId={resolvedMerchantId}
            merchantName={resolvedMerchantName}
            serviceHoursText={resolvedServiceHours}
            aiEnabled={resolvedAiEnabled}
            status={detail?.status ?? null}
            receptionStatus={detail?.receptionStatus ?? null}
            currentProduct={detail?.sourceProduct ?? null}
            isNewConversation={!detail}
            candidateProduct={candidateProduct}
            showSwitchProductCard={showSwitchProductCard}
            switchingProduct={switchingProduct}
            onSwitchProduct={() => switchProductActionRef.current?.()}
          />
        )}
      </div>
    </div>
  )
}
