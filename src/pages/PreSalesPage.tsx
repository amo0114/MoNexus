import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ArrowLeft, MessageSquare, PanelRight } from 'lucide-react'
import { getPreSalesEntry } from '../api/preSales'
import { getPublicProductDetail } from '../api/catalog'
import { getAuthSessionScopeKey } from '../auth/sessionContext'
import PreSalesChatPanel, { type PreSalesPanelSyncSnapshot } from '../components/preSales/PreSalesChatPanel'
import { PreSalesContextDrawer, PreSalesRightRail } from '../components/preSales/PreSalesContextRail'
import { useSupportWorkspace } from '../components/support/SupportWorkspaceContext'
import ErrorState from '../components/ui/ErrorState'
import { Skeleton } from '../components/ui/Skeleton'
import { useIsDesktopViewport, useIsMobileViewport } from '../hooks/useMediaQuery'
import { useMobileVisualViewportRaw } from '../hooks/useMobileVisualViewport'
import type { PreSalesCandidateProduct } from '../hooks/usePreSalesEntry'
import { useAuthStore } from '../stores/authStore'
import { buildProtectedReturnTo, parseSafeProductReturnTo, parseSafeProtectedReturnTo } from '../utils/returnTo'
import type { PreSalesEntry } from '../types/support'

interface PreSalesLocationState {
  entrySessionKey?: string | null
  merchantName?: string
  candidateProduct?: PreSalesCandidateProduct | null
  aiEnabled?: boolean
  aiDisclosureVersion?: string | null
  serviceHoursText?: string | null
  requiresEmailVerification?: boolean
  canStart?: boolean
  returnTo?: string
  returnLabel?: string
  /** Unsent composer draft preserved strictly across same-session `/new -> /:convNo` creation (R2-01). */
  preservedDraft?: string
  preservedDraftConversationNo?: string
}

const DEFAULT_RETURN = {
  returnTo: '/support?tab=pre-sales',
  returnLabel: '返回客服消息',
  isSupportList: true,
}

/**
 * Validate internal back-link strictly from session-matched router state (`P0-01`).
 * Strips query parameters on product paths (e.g. `xboardAccountLinkId`) so no
 * account-bound params survive route transitions.
 */
function resolveSafeReturn(
  trustedLocState: PreSalesLocationState | null,
): { returnTo: string; returnLabel: string; isSupportList: boolean } {
  const raw = trustedLocState?.returnTo
  if (typeof raw !== 'string' || !raw) return DEFAULT_RETURN

  const rawPathOnly = raw.split('?')[0]
  const safeProduct = parseSafeProductReturnTo(rawPathOnly)
  if (safeProduct) {
    return {
      returnTo: safeProduct,
      returnLabel:
        typeof trustedLocState?.returnLabel === 'string' && trustedLocState.returnLabel.trim().length > 0
          ? trustedLocState.returnLabel.trim()
          : '返回商品详情',
      isSupportList: false,
    }
  }

  const safeProtected = parseSafeProtectedReturnTo(raw)
  if (safeProtected) {
    if (safeProtected.startsWith('/shops/')) {
      return {
        returnTo: safeProtected,
        returnLabel:
          typeof trustedLocState?.returnLabel === 'string' && trustedLocState.returnLabel.trim().length > 0
            ? trustedLocState.returnLabel.trim()
            : '返回店铺',
        isSupportList: false,
      }
    }
    if (safeProtected.startsWith('/support')) {
      return {
        returnTo: safeProtected,
        returnLabel: DEFAULT_RETURN.returnLabel,
        isSupportList: true,
      }
    }
  }

  return DEFAULT_RETURN
}

/**
 * Full-page buyer pre-sales conversation workspace (`/pre-sales/:conversationNo` and `/pre-sales/new`):
 * - `/pre-sales/:conversationNo` inside `SupportWorkspaceLayout`:
 *   - Wide desktop (`>=1280px`): 3-column workspace (persistent left inbox rail + center chat + fixed right context rail).
 *   - Compact desktop (`1024–1279px`): 2-column workspace (left inbox rail + center chat + collapsible right context drawer).
 *   - Tablet (`768–1023px`): Single-column card with inline product context bar.
 *   - Mobile (`<768px`): Full-screen immersive IM layout (no site Navbar/Footer/BottomTabBar).
 * - `/pre-sales/new` (outside `SupportWorkspaceLayout`):
 *   - Desktop (`>=1024px`): Standalone Option B centered 2-column layout (chat + 288px context rail, no Footer).
 *   - Tablet/Mobile (`<1024px`): Single-column / full-screen immersive layout.
 *
 * Uses one unified JSX reconciliation tree across all breakpoints (`P2-01`)
 * so viewport resize/rotation preserves mounted panel state and unsent drafts.
 */
export default function PreSalesPage() {
  const { conversationNo } = useParams<{ conversationNo?: string }>()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const location = useLocation()
  const locState = (location.state as PreSalesLocationState | null) ?? null
  const isMobileViewport = useIsMobileViewport()
  const isDesktopViewport = useIsDesktopViewport()
  const {
    inDesktopWorkspace,
    isWideDesktop,
    workspaceRevocation,
    inboxRecoverySeq,
    isWorkspaceRevokedForSession,
    notifyThreadMutated,
    notifyThreadAccessRevoked,
    notifyThreadAuthorized,
  } = useSupportWorkspace()
  const isTwoColumnWorkspace = inDesktopWorkspace && !isWideDesktop
  const mobileViewport = useMobileVisualViewportRaw(isMobileViewport)
  const isMobileViewportLocked =
    isMobileViewport
    && !mobileViewport.pinchZoomed
    && (mobileViewport.keyboardOpen || !mobileViewport.isShortViewport)
  const mobileMinHeightClass = isMobileViewportLocked ? 'min-h-0 overflow-hidden' : 'min-h-min'
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)

  const merchantIdParam = Number(searchParams.get('merchantId') ?? '')
  const productIdParam = Number(searchParams.get('productId') ?? '')
  const merchantId = Number.isInteger(merchantIdParam) && merchantIdParam > 0 ? merchantIdParam : undefined
  const productId = Number.isInteger(productIdParam) && productIdParam > 0 ? productIdParam : undefined

  // P0-01: verify session ownership BEFORE reading ANY router state (candidateProduct, returnTo, preview hints).
  const trustedLocState = useMemo(() => {
    if (!locState) return null
    if (typeof locState.entrySessionKey !== 'string' || !currentSessionKey) return null
    return locState.entrySessionKey === currentSessionKey ? locState : null
  }, [locState, currentSessionKey])

  const entryScopeKey = `${currentSessionKey ?? 'guest'}:${conversationNo ?? 'new'}:${merchantId ?? ''}:${productId ?? ''}`
  const productScopeKey = `${currentSessionKey ?? 'guest'}:${productId ?? ''}`

  const [entryRetryNonce, setEntryRetryNonce] = useState(0)
  const [entryState, setEntryState] = useState<{
    scope: string
    status: 'loading' | 'ready' | 'error'
    entry: PreSalesEntry | null
  } | null>(null)
  const [fetchedProductState, setFetchedProductState] = useState<{
    scope: string
    product: PreSalesCandidateProduct | null
  } | null>(null)
  const [panelSyncState, setPanelSyncState] = useState<{
    scope: string
    snapshot: PreSalesPanelSyncSnapshot
  } | null>(null)
  const drawerScopeKey = `${currentSessionKey ?? 'guest'}:${conversationNo ?? 'new'}`
  const [contextDrawerState, setContextDrawerState] = useState<{
    scope: string
    open: boolean
  }>({ scope: drawerScopeKey, open: false })
  const [contextDrawerPresenceState, setContextDrawerPresenceState] = useState<{
    scope: string
    mounted: boolean
  }>({ scope: drawerScopeKey, mounted: false })

  // P2-01: Clear drawer open state whenever leaving 2-column workspace (both >=1280px AND <1024px)
  // so resizing down to tablet/mobile and back to 1100px never resurrects an old drawer.
  useEffect(() => {
    if (!isTwoColumnWorkspace) {
      setContextDrawerState((prev) => (prev.open ? { scope: drawerScopeKey, open: false } : prev))
    }
  }, [isTwoColumnWorkspace, drawerScopeKey])

  // P1-02: Close open context drawer synchronously on workspace-level access revocation.
  useEffect(() => {
    if (!workspaceRevocation || workspaceRevocation.sessionKey !== currentSessionKey) return
    setContextDrawerState({ scope: drawerScopeKey, open: false })
  }, [workspaceRevocation, currentSessionKey, drawerScopeKey])

  const switchProductActionRef = useRef<(() => void) | null>(null)
  const safeReturn = useMemo(() => resolveSafeReturn(trustedLocState), [trustedLocState])
  const safeReturnRef = useRef(safeReturn)
  safeReturnRef.current = safeReturn

  const trustedLocCandidate =
    trustedLocState?.candidateProduct && (!productId || trustedLocState.candidateProduct.id === productId)
      ? trustedLocState.candidateProduct
      : null

  // Hydrate candidateProduct strictly scoped by currentSessionKey (`P0-01`) and preserving `merchantId` (`P1-06`).
  useEffect(() => {
    if (trustedLocCandidate && trustedLocCandidate.merchantId !== undefined) {
      setFetchedProductState({ scope: productScopeKey, product: trustedLocCandidate })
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
          product: {
            id: p.id,
            name: p.name,
            imageUrl: p.imageUrl ?? null,
            price: p.price,
            merchantId: p.merchant?.id ?? null,
          },
        })
      })
      .catch(() => {
        if (!cancelled) setFetchedProductState({ scope: productScopeKey, product: null })
      })
    return () => { cancelled = true }
  }, [productId, trustedLocCandidate, productScopeKey])

  const rawCandidateProduct: PreSalesCandidateProduct | null =
    fetchedProductState?.scope === productScopeKey
      ? fetchedProductState.product
      : (trustedLocCandidate && trustedLocCandidate.merchantId !== undefined ? trustedLocCandidate : null)

  // Hydrate live qualification on `/pre-sales/new` strictly dependent on session & target IDs (`P1-02`, `P1-03`).
  // Never depends on `candidateProduct` so async product brief resolution never re-probes or resets drafts.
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
          const loginReturn = buildProtectedReturnTo({
            pathname: location.pathname,
            search: location.search,
          }) ?? undefined
          navigate('/login', {
            replace: true,
            state: loginReturn ? { returnTo: loginReturn } : undefined,
          })
          return
        }
        setEntryState({ scope: entryScopeKey, status: 'ready', entry: res })
        if (res.available && res.existingConversationNo) {
          const q = productId ? `?productId=${productId}` : ''
          const latestReturn = safeReturnRef.current
          navigate(`/pre-sales/${encodeURIComponent(res.existingConversationNo)}${q}`, {
            replace: true,
            state: {
              entrySessionKey: currentSessionKey,
              returnTo: latestReturn.returnTo,
              returnLabel: latestReturn.returnLabel,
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
    entryRetryNonce,
    currentSessionKey,
    navigate,
    location.pathname,
    location.search,
  ])

  const handleSyncSnapshotChange = useCallback((snapshot: PreSalesPanelSyncSnapshot) => {
    setPanelSyncState({ scope: entryScopeKey, snapshot })
  }, [entryScopeKey])

  const scopedEntryState = entryState?.scope === entryScopeKey ? entryState : null
  const entry = scopedEntryState?.entry ?? null
  const entryOk = scopedEntryState?.status === 'ready' && entry && entry.available ? entry : null

  // P1-03: on `/pre-sales/new`, live qualification MUST succeed before opening creation/composer.
  // Never fall back to stale router state on loading or error.
  const isNewEntryMissingTarget = !conversationNo && !merchantId && !productId
  const isNewEntryLoading = !conversationNo && !isNewEntryMissingTarget && (!scopedEntryState || scopedEntryState.status === 'loading')
  const isNewEntryError = !conversationNo && !isNewEntryMissingTarget && scopedEntryState?.status === 'error'
  const isNewEntryUnavailable =
    !conversationNo
    && (
      isNewEntryMissingTarget
      || (scopedEntryState?.status === 'ready' && entry !== null && !entry.available)
    )
  const isNewRedirectingToExisting = Boolean(!conversationNo && entryOk?.existingConversationNo)

  const panelSync = panelSyncState?.scope === entryScopeKey ? panelSyncState.snapshot : null
  const detail = panelSync?.detail ?? null
  const panelLoading = panelSync ? panelSync.loading : Boolean(conversationNo)
  const switchingProduct = panelSync?.switchingProduct ?? false
  const fatalError = panelSync?.fatalError ?? false

  const resolvedMerchantId = detail?.merchantId ?? entryOk?.merchantId ?? merchantId
  const resolvedMerchantName = detail?.merchantName ?? entryOk?.merchantName ?? '店铺售前咨询'
  const resolvedServiceHours = detail ? detail.serviceHoursText : (entryOk?.serviceHoursText ?? null)
  const resolvedAiEnabled = detail ? detail.aiEnabled : (entryOk?.aiEnabled ?? false)

  // P1-06: strictly verify candidateProduct belongs to the conversation/entry merchant before surfacing it.
  const verifiedCandidateProduct: PreSalesCandidateProduct | null = useMemo(() => {
    if (!rawCandidateProduct) return null
    const targetMerchantId = detail?.merchantId ?? entryOk?.merchantId ?? null
    if (targetMerchantId == null) return null
    if (rawCandidateProduct.merchantId == null || rawCandidateProduct.merchantId !== targetMerchantId) {
      return null
    }
    return rawCandidateProduct
  }, [rawCandidateProduct, detail?.merchantId, entryOk?.merchantId])

  const showSwitchProductCard = Boolean(
    detail
    && detail.status === 'open'
    && verifiedCandidateProduct
    && detail.sourceProduct?.id !== verifiedCandidateProduct.id,
  )

  const blockingNewState = isNewEntryLoading || isNewEntryError || isNewEntryUnavailable || isNewRedirectingToExisting
  const showDesktopRail =
    (inDesktopWorkspace ? isWideDesktop : isDesktopViewport)
    && !fatalError
    && !blockingNewState
    && (!conversationNo || Boolean(detail))
  const showDesktopRailSkeleton =
    (inDesktopWorkspace ? isWideDesktop : isDesktopViewport)
    && !fatalError
    && !blockingNewState
    && Boolean(conversationNo)
    && panelLoading
  const showContextDrawerToggle =
    inDesktopWorkspace
    && !isWideDesktop
    && !fatalError
    && !blockingNewState
  const canToggleContextDrawer = showContextDrawerToggle && Boolean(detail)
  const contextDrawerOpen =
    canToggleContextDrawer
    && contextDrawerState.scope === drawerScopeKey
    && contextDrawerState.open
  const contextDrawerMounted =
    canToggleContextDrawer
    && contextDrawerPresenceState.scope === drawerScopeKey
    && contextDrawerPresenceState.mounted
  const setContextDrawerOpen = useCallback((open: boolean) => {
    setContextDrawerState({ scope: drawerScopeKey, open })
  }, [drawerScopeKey])
  const handleContextDrawerPresenceChange = useCallback((mounted: boolean) => {
    setContextDrawerPresenceState({ scope: drawerScopeKey, mounted })
  }, [drawerScopeKey])
  const handleThreadAccessRevoked = useCallback((opts: {
    sessionKey: string | null
    status?: number
    message: string
  }) => {
    setContextDrawerState({ scope: drawerScopeKey, open: false })
    if (conversationNo) {
      notifyThreadAccessRevoked(`/pre-sales/${conversationNo}`, opts)
    }
  }, [conversationNo, drawerScopeKey, notifyThreadAccessRevoked])
  const handleThreadAuthorized = useCallback((sessionKey: string | null) => {
    if (conversationNo) {
      notifyThreadAuthorized(`/pre-sales/${conversationNo}`, sessionKey)
    }
  }, [conversationNo, notifyThreadAuthorized])
  const showWorkspaceTopBar = inDesktopWorkspace && (!safeReturn.isSupportList || showContextDrawerToggle)
  const panelKey = `${currentSessionKey ?? 'guest'}:${conversationNo ?? 'new'}:${merchantId ?? ''}:${productId ?? ''}`
  const preservedDraftForConversation =
    conversationNo
    && trustedLocState
    && typeof trustedLocState.preservedDraft === 'string'
    && trustedLocState.preservedDraftConversationNo === conversationNo
      ? trustedLocState.preservedDraft
      : ''

  // R3-03: consume one-time preserved draft from router history state immediately after mount so
  // browser Back/Forward never refills an already-sent draft while preserving returnTo/session metadata.
  useEffect(() => {
    if (!preservedDraftForConversation || !trustedLocState) return
    const { preservedDraft: _discardDraft, preservedDraftConversationNo: _discardConvNo, ...restState } = trustedLocState
    navigate(`${location.pathname}${location.search}${location.hash}`, { replace: true, state: restState })
  }, [preservedDraftForConversation, trustedLocState, location.pathname, location.search, location.hash, navigate])

  const mobileFallbackBackBar = isMobileViewport ? (
    <header
      className="shrink-0 flex items-center gap-2 px-2.5 py-2.5 min-h-[56px] border-b border-[var(--color-border)] bg-[var(--color-surface)]"
      style={{ paddingTop: 'calc(0.625rem + var(--safe-top))' }}
    >
      <Link
        to={safeReturn.returnTo}
        aria-label={safeReturn.returnLabel}
        className="inline-flex items-center gap-1.5 min-h-[40px] px-2 rounded-lg text-sm font-medium text-[var(--color-text)] hover:bg-[var(--color-background)]"
        data-testid="presales-back-link"
      >
        <ArrowLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span>{safeReturn.returnLabel}</span>
      </Link>
    </header>
  ) : null

  return (
    <div
      key={panelKey}
      className={
        isMobileViewport
          ? `flex-1 ${mobileMinHeightClass} flex flex-col w-full bg-[var(--color-surface)]`
          : inDesktopWorkspace
            ? 'fade-in w-full flex-1 min-h-0 flex flex-col'
            : 'fade-in w-full max-w-[1040px] mx-auto flex-1 min-h-min flex flex-col'
      }
      data-testid="presales-page"
    >
      {/* Desktop / Tablet top lightweight return & navigation row (omitted on mobile where AppBar owns back) */}
      {!isMobileViewport && (!inDesktopWorkspace || showWorkspaceTopBar) ? (
        <div
          className={
            inDesktopWorkspace
              ? 'shrink-0 h-8 mb-1.5 flex items-center justify-between gap-3'
              : 'shrink-0 h-[52px] lg:h-[60px] flex items-center justify-between gap-4'
          }
        >
          {!inDesktopWorkspace || !safeReturn.isSupportList ? (
            <Link
              to={safeReturn.returnTo}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors"
              data-testid="presales-back-link"
            >
              <ArrowLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{safeReturn.returnLabel}</span>
            </Link>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2 shrink-0">
            {!inDesktopWorkspace && !safeReturn.isSupportList && (
              <Link
                to="/support?tab=pre-sales"
                className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors"
                data-testid="presales-all-messages-link"
              >
                <MessageSquare className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>全部客服消息</span>
              </Link>
            )}
            {showContextDrawerToggle && (
              <button
                type="button"
                disabled={!canToggleContextDrawer}
                onClick={() => setContextDrawerOpen(!contextDrawerOpen)}
                aria-expanded={contextDrawerOpen}
                data-testid="workspace-context-drawer-toggle"
                className="btn-secondary btn-sm inline-flex items-center gap-1.5 !py-1 !px-2.5 text-xs disabled:opacity-50"
              >
                <PanelRight className="w-3.5 h-3.5" aria-hidden="true" />
                <span>商品与店铺</span>
                {showSwitchProductCard && (
                  <span
                    aria-hidden="true"
                    className="w-1.5 h-1.5 rounded-full bg-[var(--color-primary)]"
                  />
                )}
              </button>
            )}
          </div>
        </div>
      ) : null}

      {/* Main workspace: unified reconciliation slot for PreSalesChatPanel across <768px / 768-1023px / 1024-1279px / ≥1280px (P2-01) */}
      <div
        className={
          isMobileViewport
            ? `flex-1 ${mobileMinHeightClass} flex flex-col`
            : inDesktopWorkspace
              ? 'flex-1 min-h-0 flex items-stretch gap-4'
              : 'flex-1 min-h-min flex items-stretch gap-5'
        }
      >
        <div
          className={
            isMobileViewport
              ? `flex-1 ${mobileMinHeightClass} flex flex-col w-full bg-[var(--color-surface)]`
              : inDesktopWorkspace
                ? 'card !p-0 relative flex-1 min-w-0 min-h-0 flex flex-col overflow-clip'
                : 'card !p-0 flex-1 min-w-0 min-h-min flex flex-col overflow-hidden'
          }
        >
          {isNewEntryLoading || isNewRedirectingToExisting ? (
            <>
              {mobileFallbackBackBar}
              <div className="space-y-3 p-5 flex-1" role="status" aria-label="正在加载售前咨询" data-testid="presales-chat-skeleton">
                <Skeleton className="h-14 w-full rounded-xl" />
                <Skeleton className="h-16 w-full rounded-xl" />
                <Skeleton className="h-24 w-4/5 rounded-xl" />
              </div>
            </>
          ) : isNewEntryError ? (
            <>
              {mobileFallbackBackBar}
              <div className="flex-1 flex flex-col items-center justify-center p-6" data-testid="presales-entry-error">
                <ErrorState
                  title="无法验证售前咨询资格"
                  description="网络或服务暂时异常，请重试后再发起咨询。"
                  onRetry={() => setEntryRetryNonce((n) => n + 1)}
                />
              </div>
            </>
          ) : isNewEntryUnavailable ? (
            <>
              {mobileFallbackBackBar}
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center gap-3" data-testid="presales-entry-unavailable">
                <p className="text-base font-bold text-[var(--color-text)]">暂时无法发起售前咨询</p>
                <p className="text-xs text-[var(--color-text-muted)]">该店铺暂未开放售前咨询，或目标商品当前不可用。</p>
                <Link to={safeReturn.returnTo} className="btn-secondary btn-sm mt-1">
                  {safeReturn.returnLabel}
                </Link>
              </div>
            </>
          ) : (
            <PreSalesChatPanel
              conversationNo={conversationNo ?? null}
              merchantId={entryOk?.merchantId ?? merchantId}
              merchantName={entryOk?.merchantName}
              targetProductId={productId}
              candidateProduct={verifiedCandidateProduct}
              initialAiEnabled={entryOk?.aiEnabled ?? false}
              initialAiDisclosureVersion={entryOk?.aiDisclosureVersion ?? null}
              initialServiceHoursText={entryOk?.serviceHoursText ?? null}
              requiresEmailVerification={entryOk?.requiresEmailVerification ?? false}
              canStart={entryOk?.canStart ?? false}
              mobileImmersive={isMobileViewport}
              returnTo={safeReturn.returnTo}
              returnLabel={safeReturn.returnLabel}
              initialDraft={preservedDraftForConversation}
              hideInlineProductContext={
                inDesktopWorkspace
                  ? (isWideDesktop || contextDrawerOpen || contextDrawerMounted)
                  : isDesktopViewport
              }
              fillWorkspaceHeight={inDesktopWorkspace}
              onThreadActivity={inDesktopWorkspace ? notifyThreadMutated : undefined}
              onThreadAccessRevoked={conversationNo ? handleThreadAccessRevoked : undefined}
              onThreadAuthorized={conversationNo ? handleThreadAuthorized : undefined}
              externalAccessRevocation={conversationNo ? workspaceRevocation : null}
              isExternalWorkspaceRevoked={conversationNo ? isWorkspaceRevokedForSession : undefined}
              externalRecoverySeq={conversationNo ? inboxRecoverySeq : 0}
              onSyncSnapshotChange={handleSyncSnapshotChange}
              switchProductActionRef={switchProductActionRef}
              onConversationCreated={(created, preservedDraft) => {
                navigate(`/pre-sales/${encodeURIComponent(created.conversationNo)}`, {
                  replace: true,
                  state: {
                    entrySessionKey: currentSessionKey,
                    returnTo: safeReturn.returnTo,
                    returnLabel: safeReturn.returnLabel,
                    ...(preservedDraft
                      ? {
                          preservedDraft,
                          preservedDraftConversationNo: created.conversationNo,
                        }
                      : {}),
                  },
                })
              }}
            />
          )}
        </div>

        {showDesktopRail ? (
          <PreSalesRightRail
            merchantId={resolvedMerchantId}
            merchantName={resolvedMerchantName}
            serviceHoursText={resolvedServiceHours}
            aiEnabled={resolvedAiEnabled}
            status={detail?.status ?? null}
            receptionStatus={detail?.receptionStatus ?? null}
            currentProduct={detail?.sourceProduct ?? null}
            isNewConversation={!detail}
            candidateProduct={verifiedCandidateProduct}
            showSwitchProductCard={showSwitchProductCard}
            switchingProduct={switchingProduct}
            onSwitchProduct={() => switchProductActionRef.current?.()}
            inWorkspace={inDesktopWorkspace}
          />
        ) : showDesktopRailSkeleton ? (
          <aside
            className={
              inDesktopWorkspace
                ? 'w-[280px] 2xl:w-[288px] shrink-0 flex flex-col gap-3.5'
                : 'w-[288px] shrink-0 flex flex-col gap-4'
            }
            aria-hidden="true"
            data-testid="presales-right-rail-skeleton"
          >
            <div className="card !p-[18px] space-y-3">
              <Skeleton className="h-4 w-28 rounded" />
              <Skeleton className="h-16 w-full rounded-lg" />
              <Skeleton className="h-9 w-full rounded-lg" />
            </div>
            <div className="card !p-[18px] space-y-3">
              <Skeleton className="h-4 w-28 rounded" />
              <Skeleton className="h-12 w-full rounded-lg" />
              <Skeleton className="h-12 w-full rounded-lg" />
            </div>
          </aside>
        ) : null}
      </div>

      {/* Collapsible context drawer for 1024–1279px desktop 2-column workspace (keyed by session+thread for P0-15). */}
      {canToggleContextDrawer ? (
        <PreSalesContextDrawer
          key={`presales-context-drawer:${drawerScopeKey}`}
          open={contextDrawerOpen}
          onOpenChange={setContextDrawerOpen}
          onContentPresenceChange={handleContextDrawerPresenceChange}
          merchantId={resolvedMerchantId}
          merchantName={resolvedMerchantName}
          serviceHoursText={resolvedServiceHours}
          aiEnabled={resolvedAiEnabled}
          status={detail?.status ?? null}
          receptionStatus={detail?.receptionStatus ?? null}
          currentProduct={detail?.sourceProduct ?? null}
          isNewConversation={false}
          candidateProduct={verifiedCandidateProduct}
          showSwitchProductCard={showSwitchProductCard}
          switchingProduct={switchingProduct}
          onSwitchProduct={() => switchProductActionRef.current?.()}
        />
      ) : null}
    </div>
  )
}
