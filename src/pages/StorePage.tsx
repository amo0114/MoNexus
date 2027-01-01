import { MOBILE_MEDIA_QUERY } from '../hooks/mobileViewport'
import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Building2, Handshake, LayoutGrid, LogIn, Search, SearchX, SlidersHorizontal, Store, X, Zap } from 'lucide-react'
import { isStoreProductUnavailable, listStoreProducts, loadStoreCandidates, type StoreProductQuery, type StoreSellerScope } from '../api/storeFeed'
import { getApiErrorCode, getApiErrorMessage } from '../api/error'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import { usePageView } from '../hooks/usePageView'
import {
  getStorePageCache,
  setStorePageCache,
  type StorePageCache as StoredStorePageCache,
} from './storePageCache'
import { Skeleton } from '../components/ui/Skeleton'
import EmptyState from '../components/ui/EmptyState'
import ErrorState from '../components/ui/ErrorState'
import StoreProductCard from '../components/store/StoreProductCard'
import MobileStoreFilters from '../components/store/MobileStoreFilters'
import StoreSortMenu, { type StoreSortKey } from '../components/store/StoreSortMenu'
import type { FeedDisclosure, Product } from '../components/store/types'
import {
  composeStoreFeed,
  type EditorialFeedCandidate,
  type FeedOutputItem,
  type SponsoredFeedCandidate,
} from '../components/merchandising/storeFeed'
import {
  isPartnerEntitlementActive,
  parsePartnerExpiry,
  subscribeExpiry,
} from '../hooks/usePartnerEntitlementActive'
import CategorySlidingNav from '../components/catalog/CategorySlidingNav'
import { useFestivalContext } from '../components/festival/FestivalContext'
import FestivalMobileHeader from '../components/festival/FestivalMobileHeader'
import NewYearResetBanner from '../components/festival/NewYearResetBanner'
import FluidOrb from '../components/ui/FluidOrb'
import BackToTop from '../components/BackToTop'
import { useTheme } from '../lib/ThemeProvider'

/** Sorting and filtering run on the server; the page only forwards the toggles. */
interface StoreListOptions {
  sort: StoreSortKey
  sellerScope: StoreSellerScope
  inStock: boolean
  instant: boolean
  affordable: boolean
}

const DEFAULT_LIST_OPTIONS: StoreListOptions = {
  sort: 'default',
  sellerScope: 'all',
  inStock: false,
  instant: false,
  affordable: false,
}

const SELLER_SCOPE_OPTIONS = [
  { key: 'all' as const, label: '全部卖家', spotIcon: null, fallbackIcon: null },
  { key: 'platform' as const, label: '平台自营', spotIcon: 'seller-platform' as const, fallbackIcon: Building2 },
  { key: 'partner' as const, label: '平台合作伙伴', spotIcon: 'seller-partner' as const, fallbackIcon: Handshake },
  { key: 'merchant' as const, label: '其他商家', spotIcon: 'merchant-shop' as const, fallbackIcon: Store },
]

function isDefaultListOptions(options: StoreListOptions) {
  return options.sort === 'default'
    && options.sellerScope === 'all'
    && !options.inStock
    && !options.instant
    && !options.affordable
}

interface StorePageCache extends Omit<StoredStorePageCache, 'feedItems' | 'listOptions'> {
  feedItems: FeedOutputItem<Product>[]
  listOptions?: StoreListOptions
}

const PAGE_SIZE = 60
// A dead organic cursor is worth exactly one automatic page-1 refetch. Retrying
// more would hammer the same failing response, so a second 409 surfaces as an
// ordinary load failure instead of an unbounded retry loop.
const MAX_CURSOR_RECOVERY_ATTEMPTS = 1
// Return navigation must not enumerate the whole catalogue looking for a removed card.
const MAX_MOBILE_RESUME_APPENDS = 8
const RESUME_HEADER_CLEARANCE = 80
const MISSING_ANCHOR = '暂时找不到刚才的商品，已保留筛选条件。'
function isLiveEntitlementScope(scope: StoreSellerScope | undefined): boolean {
  return scope === 'partner' || scope === 'merchant'
}

// Card geometry is bucketed by viewport (spec M2): <768px renders a
// 2-column compact grid; ≥768px keeps the original roomy card. The
// virtual scroller needs uniform row height, hence fixed buckets
// instead of per-card measurement.
// Keep in sync with StoreProductCard media (h-[156px] / md:h-[214px]) + content block.
const CARD_HEIGHT_DESKTOP = 396
const CARD_HEIGHT_MOBILE = 316
const GRID_GAP_DESKTOP = 24
const GRID_GAP_MOBILE = 12
const OVERSCAN_ROWS = 8
const PREFETCH_ROWS = 6

function storeIdentityKey(state: ReturnType<typeof useAuthStore.getState>): string {
  return JSON.stringify([state.isLoggedIn ? state.user?.id : 'guest', state.sessionId, state.authEpoch])
}

function currentStoreIdentity(): string {
  return storeIdentityKey(useAuthStore.getState())
}

function readMatchingStoreCache(): StorePageCache | null {
  const cached = getStorePageCache<StorePageCache>()
  if (!cached || cached.identityKey !== currentStoreIdentity()) return null
  return cached
}

function getProductQueryKey(
  category: string,
  searchQuery: string,
  listOptions: StoreListOptions,
  identityKey = currentStoreIdentity(),
) {
  return JSON.stringify({ category, searchQuery, listOptions, identityKey })
}

function computeVisibleRows(
  vp: { scrollY: number; height: number; gridTop: number },
  rowCount: number,
  rowStride: number,
) {
  const viewportStart = vp.scrollY - vp.gridTop
  const viewportEnd = viewportStart + vp.height
  const startRow = Math.max(0, Math.floor(viewportStart / rowStride) - OVERSCAN_ROWS)
  const endRow = rowCount === 0
    ? -1
    : Math.min(rowCount - 1, Math.ceil(viewportEnd / rowStride) + OVERSCAN_ROWS)
  return { startRow, endRow }
}

function getColumnCount(width: number, isMobile: boolean) {
  if (isMobile) return 2
  if (width >= 1200) return 4
  if (width >= 1024) return 3
  // A 768px tablet leaves ~720px after main's gutters; it must not drop below the phone's 2 columns.
  if (width >= 520) return 2
  return 1
}

export default function StorePage() {
  usePageView('/')
  const festival = useFestivalContext()
  const showToast = useAppStore((s) => s.showToast)
  const registry = useAppStore((s) => s.registry)
  const registryStatus = useAppStore((s) => s.registryStatus)
  const loadRegistry = useAppStore((s) => s.loadRegistry)
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const urlCategory = params.get('category')?.trim() || null
  const storedCategory = useAppStore((s) => s.storeCategory)
  const appliedUrlCategory = useRef<string | null | undefined>(undefined)
  const urlCategoryChanged = appliedUrlCategory.current !== urlCategory
  const rawCategory = urlCategoryChanged && urlCategory ? urlCategory : storedCategory
  const category = registry?.productCategories?.find(item => item.code === rawCategory || item.label === rawCategory)?.code ?? rawCategory
  const setStoreCategory = useAppStore((s) => s.setStoreCategory)
  const setCategory = (value: string) => {
    setStoreCategory(value)
    setParams(current => {
      const next = new URLSearchParams(current)
      if (value === '全部') next.delete('category')
      else next.set('category', value)
      return next
    }, { replace: true })
  }
  useLayoutEffect(() => {
    appliedUrlCategory.current = urlCategory
    if (storedCategory !== category) setStoreCategory(category)
    // The search panel also changes appStore directly. Reflect those changes
    // in the URL after applying an incoming link, rather than pinning the filter.
    if (!urlCategoryChanged && urlCategory && urlCategory !== category) {
      setParams(current => {
        const next = new URLSearchParams(current)
        if (category === '全部') next.delete('category')
        else next.set('category', category)
        return next
      }, {replace: true})
    }
  }, [category, storedCategory, setStoreCategory, urlCategory, urlCategoryChanged, setParams])
  const { theme } = useTheme()
  const isLoggedIn = useAuthStore((s) => s.isLoggedIn)
  const audience: 'guest' | 'member' = isLoggedIn ? 'member' : 'guest'
  const identityKey = useAuthStore(storeIdentityKey)
  const categoryCode = category === '全部' ? undefined
    : registry?.productCategories?.find(item => item.code === category)?.code
  const waitingForCategory = Boolean(urlCategory && !registry)
  const initialCacheRef = useRef((() => {
    const cached = readMatchingStoreCache()
    return urlCategory && cached?.category !== category ? null : cached
  })())
  const initialListOptionsRef = useRef<StoreListOptions>({
    ...DEFAULT_LIST_OPTIONS,
    ...(initialCacheRef.current?.listOptions ?? {}),
  })
  const restoreLiveScope = Boolean(
    initialCacheRef.current
    && isLiveEntitlementScope(initialListOptionsRef.current.sellerScope),
  )
  const initialFeedItemsRef = useRef<FeedOutputItem<Product>[]>((() => {
    const cached = initialCacheRef.current
    if (!cached?.feedItems.length) return []
    // Partner/merchant scopes restore the filter and scroll intent, but wait
    // for live revalidation before showing items so revoked or expired seller
    // memberships never flash or linger if revalidation fails.
    if (restoreLiveScope) return []
    return cached.feedItems
  })())
  // Restored with the cached feed so returning from a detail page keeps the same result set.
  const [listOptions, setListOptions] = useState<StoreListOptions>(() => initialListOptionsRef.current)
  // 积分可兑 needs a signed-in balance; the server ignores it for guests anyway.
  const effectiveListOptions = useMemo<StoreListOptions>(
    () => (isLoggedIn ? listOptions : { ...listOptions, affordable: false }),
    [isLoggedIn, listOptions],
  )
  const listFiltered = !isDefaultListOptions(effectiveListOptions)
  const restoreScrollRef = useRef<number | null>(
    initialCacheRef.current?.scrollY ??
      (!urlCategory && typeof window !== 'undefined'
        ? Number(window.sessionStorage.getItem('monexus:restore-scroll-y')) || null
        : null),
  )
  const restoreProductIdRef = useRef<number | null>(
    initialCacheRef.current?.lastProductId ??
      (!urlCategory && typeof window !== 'undefined'
        ? Number(window.sessionStorage.getItem('monexus:restore-product-id')) || null
        : null),
  )
  const restoreViewportTopRef = useRef(initialCacheRef.current?.anchorViewportTop ?? null)
  const restoreAppendCountRef = useRef(0)
  const recoveredCursorRef = useRef(false)
  const unavailableAnchorRef = useRef<number | null>(null)
  const initialCachedQueryKey = initialCacheRef.current
    ? getProductQueryKey(
        initialCacheRef.current.category,
        initialCacheRef.current.searchQuery,
        isLoggedIn ? initialListOptionsRef.current : { ...initialListOptionsRef.current, affordable: false },
        initialCacheRef.current.identityKey,
      )
    : null
  const pendingLiveRestoreQueryKeyRef = useRef<string | null>(
    restoreLiveScope ? initialCachedQueryKey : null,
  )
  const hydratedQueryKeyRef = useRef<string | null>(
    !restoreLiveScope && initialCacheRef.current && initialFeedItemsRef.current.length > 0
      ? initialCachedQueryKey
      : null,
  )

  const [feedItems, setFeedItems] = useState<FeedOutputItem<Product>[]>(() => initialFeedItemsRef.current)
  // V3 灵动岛：搜索/分类上提至 appStore，岛内交互与本页网格共享；
  // store 在 SPA 生命周期内持续，详情页返回时状态自然保留
  const draftSearchQuery = useAppStore((s) => s.storeQuery)
  const searchQuery = draftSearchQuery.trim()
  const setSearchQuery = useAppStore((s) => s.setStoreQuery)
  const searchSubmission = useAppStore((s) => s.storeSearchSubmission)
  const submitSearch = useAppStore((s) => s.submitStoreSearch)
  const [loading, setLoading] = useState(() => initialFeedItemsRef.current.length === 0)
  const [initialLoadError, setInitialLoadError] = useState<string | null>(null)
  const [appendError, setAppendError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const lastReloadKeyRef = useRef(0)
  const autoExpiredRefreshRef = useRef<Set<string>>(new Set())
  const filteredExpiredPartnerCountRef = useRef(0)
  // Live-entitlement scopes drop the cached cursor until revalidation returns a fresh cursor.
  const [nextCursor, setNextCursor] = useState<string | null>(() =>
    restoreLiveScope ? null : (initialCacheRef.current?.nextCursor ?? null),
  )
  const [hasMore, setHasMore] = useState(() =>
    restoreLiveScope ? false : (initialCacheRef.current?.hasMore ?? false),
  )
  // Binds `nextCursor` to the exact queryKey that produced it so the prefetch
  // effect cannot fire an append with the previous query's cursor during a
  // filter switch before state resets commit.
  const cursorQueryKeyRef = useRef<string | null>(
    !restoreLiveScope && initialCacheRef.current?.nextCursor
      ? hydratedQueryKeyRef.current
      : null,
  )
  const [loadingMore, setLoadingMore] = useState(false)
  const [gridWidth, setGridWidth] = useState(0)
  // Viewport-driven (<768px) compact-grid flag. matchMedia 'change'
  // covers rotation / split-screen resizes; desktop path is untouched.
  const [isMobile, setIsMobile] = useState(
    () => typeof window !== 'undefined' && window.innerWidth < 768,
  )
  const [viewport, setViewport] = useState(() => ({
    scrollY: initialCacheRef.current?.scrollY ?? (typeof window === 'undefined' ? 0 : window.scrollY),
    height: typeof window === 'undefined' ? 0 : window.innerHeight,
    gridTop: 0,
  }))
  const gridRef = useRef<HTMLDivElement | null>(null)
  const headerControlsRef = useRef<HTMLDivElement | null>(null)
  const toolbarRef = useRef<HTMLDivElement | null>(null)
  const loadMoreRef = useRef<HTMLDivElement | null>(null)
  const loadingMoreRef = useRef(false)
  /**
   * Cursor whose append request failed for a non-cursor reason (network, 5xx).
   * Auto-loading pauses for exactly that cursor so the prefetch effect cannot
   * re-submit a request that just failed; `hasMore`/`nextCursor` stay untouched
   * because a network failure says nothing about the remaining pages. Cleared
   * on query switch and whenever a fetch for that cursor succeeds.
   */
  const failedCursorRef = useRef<string | null>(null)
  const scrollFrameRef = useRef<number | null>(null)
  const candidateRequestRef = useRef(0)
  // 有机列表 stale-response guard：分类/搜索切换后，在途旧响应必须被丢弃。
  const organicEpochRef = useRef(0)
  const organicControllerRef = useRef<AbortController | null>(null)
  const scheduledQueryRef = useRef<{
    category: string; identityKey: string; searchQuery: string
  } | null>(null)
  const pendingSearchRef = useRef<{ timer: ReturnType<typeof setTimeout>; start: () => void } | null>(null)
  // Session dedup: productIds already shown in this browse session.
  const seenRef = useRef<Set<number>>(new Set(initialFeedItemsRef.current.map(item => item.productId)))
  // Commit page 1 exactly once. Only candidates already ready at that instant
  // participate; late candidates never replace visible organic cards.
  const page1OrganicRef = useRef<Product[] | null>(null)
  const candidatesRef = useRef<{
    sponsored: SponsoredFeedCandidate<Product>[]
    editorial: EditorialFeedCandidate<Product>[]
  }>({ sponsored: [], editorial: [] })
  const candidatesSettledRef = useRef(false)
  const composedRef = useRef(initialFeedItemsRef.current.length > 0)
  // Public `/` stays mounted across login/logout. The feed + module cache are
  // session-scoped; keep them aligned before paint so another account's cards
  // cannot remain visible or be saved into the new session's cache.
  const [feedIdentity, setFeedIdentity] = useState(identityKey)
  if (feedIdentity !== identityKey) {
    setFeedIdentity(identityKey)
    organicEpochRef.current += 1
    candidateRequestRef.current += 1
    setFeedItems([])
    setNextCursor(null)
    setHasMore(false)
    setLoading(true)
    setLoadingMore(false)
    loadingMoreRef.current = false
    seenRef.current = new Set()
    page1OrganicRef.current = null
    composedRef.current = false
    candidatesSettledRef.current = false
    restoreScrollRef.current = null
    restoreProductIdRef.current = null
    restoreViewportTopRef.current = null
    restoreAppendCountRef.current = 0
    pendingLiveRestoreQueryKeyRef.current = null
    hydratedQueryKeyRef.current = null
    cursorQueryKeyRef.current = null
    failedCursorRef.current = null
    autoExpiredRefreshRef.current.clear()
    filteredExpiredPartnerCountRef.current = 0
    setInitialLoadError(null)
    setAppendError(null)
    setListOptions(prev => ({ ...prev, affordable: false }))
  }
  // A cached pre-Catalog session may still hold a legacy label. Once the
  // dynamic registry is available, migrate that local selection to stable code.
  useEffect(() => {
    const dynamic = registry?.productCategories
    if (!dynamic?.length || category === '全部') return
    if (dynamic.some(item => item.code === category)) return
    const mapped = dynamic.find(item => item.label === category)
    // Unknown URL categories must not silently broaden to all products.
    if (mapped) setStoreCategory(mapped.code)
    else if (!urlCategory) setStoreCategory('全部')
  }, [category, registry?.productCategories, setStoreCategory, urlCategory])

  /** Organic readiness owns the first commit; recommendations never block it. */
  const maybeComposePage1 = useCallback(() => {
    if (composedRef.current) return
    if (page1OrganicRef.current == null) return
    const organic = page1OrganicRef.current
    page1OrganicRef.current = null
    const result = composeStoreFeed({
      organic,
      sponsored: candidatesSettledRef.current ? candidatesRef.current.sponsored : [],
      editorial: candidatesSettledRef.current ? candidatesRef.current.editorial : [],
      searchQuery,
      seenProductIds: seenRef.current,
    })
    seenRef.current = result.seenProductIds
    composedRef.current = true
    setFeedItems(result.items)
  }, [searchQuery])

  /** Append the next cursor page's organic, deduped against the session seen set. */
  const appendOrganicPage = useCallback((items: Product[]) => {
    const seen = seenRef.current
    const appended: FeedOutputItem<Product>[] = []
    for (const product of items) {
      if (seen.has(product.id)) continue
      seen.add(product.id)
      appended.push({ kind: 'organic', productId: product.id, product })
    }
    setFeedItems((prev) => [...prev, ...appended])
  }, [])

  /**
   * Recovery for a cursor the server can no longer honour (409
   * PRODUCT_CURSOR_EXPIRED). Not every run change invalidates a cursor — an
   * older-but-retained run keeps its cursors valid (they stay pinned to it).
   * Expiry comes from the pinned run actually disappearing (retention cleanup),
   * from a no-run fallback cursor drifting into the first completed run, or
   * from a filter/contract mismatch. Whatever the cause, appending on a dead
   * cursor would silently truncate the feed, so page 1 is refetched instead.
   * Bumping the epoch first guarantees the request that just failed can never
   * overwrite the fresh result.
   */
  const recoverFromExpiredCursor = useCallback((queryKey: string) => {
    organicEpochRef.current += 1
    setLoading(true)
    setInitialLoadError(null)
    setAppendError(null)
    setNextCursor(null)
    setHasMore(false)
    setFeedItems([])
    seenRef.current = new Set()
    page1OrganicRef.current = null
    composedRef.current = false
    cursorQueryKeyRef.current = null
    // A refreshed cursor changes the feed, not the mobile return target.
    // The current query/identity guard still owns this recovery request.
    if (window.innerWidth >= 768 || restoreProductIdRef.current === null) {
      restoreScrollRef.current = null
      restoreProductIdRef.current = null
      restoreViewportTopRef.current = null
    } else {
      // A retry of the replacement first page must keep this anchor even
      // after an earlier, non-empty first page settled the live scope.
      pendingLiveRestoreQueryKeyRef.current = queryKey
    }
    hydratedQueryKeyRef.current = null
    // Candidates are audience/query scoped, not run scoped, so they are kept and
    // marked settled: page 1 must be able to compose immediately with whatever
    // already arrived, without waiting for another candidate round trip.
    candidatesSettledRef.current = true
    // The paused cursor belonged to the dead run; a fresh page 1 will issue new ones.
    failedCursorRef.current = null
    filteredExpiredPartnerCountRef.current = 0
  }, [])

  const fetchProducts = useCallback(async (
    cursor: string | null,
    append: boolean,
    queryKey = getProductQueryKey(category, searchQuery, effectiveListOptions),
    recoveryAttempt = 0,
  ) => {
    // Stale-response guard: a category/search switch while a list request is
    // in flight must never land old-filter results (AC-CAT-017).
    let epoch = organicEpochRef.current
    const signal = organicControllerRef.current?.signal
    if (signal?.aborted) return
    try {
      const params: StoreProductQuery = { pageSize: PAGE_SIZE }
      if (cursor) params.cursor = cursor
      if (searchQuery) params.q = searchQuery
      if (category !== '全部') {
        if (categoryCode) params.categoryCode = categoryCode
        else params.category = category
      }
      if (effectiveListOptions.sort !== 'default') params.sort = effectiveListOptions.sort
      if (effectiveListOptions.sellerScope !== 'all') params.sellerScope = effectiveListOptions.sellerScope
      if (effectiveListOptions.inStock) params.inStock = true
      if (effectiveListOptions.instant) params.instant = true
      if (effectiveListOptions.affordable) params.affordable = true
      const data = await listStoreProducts(params, signal)
      if (signal?.aborted || epoch !== organicEpochRef.current) return
      const activeItems = effectiveListOptions.sellerScope === 'partner'
        ? data.items.filter((item) => isPartnerEntitlementActive(item.merchandising?.merchantPartner))
        : data.items
      if (effectiveListOptions.sellerScope === 'partner') {
        const droppedExpired = data.items.length - activeItems.length
        if (droppedExpired > 0) {
          filteredExpiredPartnerCountRef.current += droppedExpired
        }
      }
      const hasAnyVisibleAfterResponse = append
        ? seenRef.current.size > 0 || activeItems.length > 0
        : activeItems.length > 0
      const allPartnerItemsExpired =
        effectiveListOptions.sellerScope === 'partner'
        && !data.hasMore
        && !hasAnyVisibleAfterResponse
        && filteredExpiredPartnerCountRef.current > 0
      if (allPartnerItemsExpired) {
        hydratedQueryKeyRef.current = null
        cursorQueryKeyRef.current = null
        seenRef.current = new Set()
        composedRef.current = false
        page1OrganicRef.current = null
        setFeedItems([])
        setNextCursor(null)
        setHasMore(false)
        setAppendError(null)
        setInitialLoadError('请重试以获取最新的卖家商品。')
        return
      }
      // A successful fetch clears any pause recorded for this cursor.
      failedCursorRef.current = null
      if (!append) setInitialLoadError(null)
      setAppendError(null)
      setNextCursor(data.nextCursor)
      setHasMore(data.hasMore)
      cursorQueryKeyRef.current = data.hasMore && data.nextCursor ? queryKey : null
      if (pendingLiveRestoreQueryKeyRef.current === queryKey && (activeItems.length > 0 || !data.hasMore)) {
        pendingLiveRestoreQueryKeyRef.current = null
        // A mobile anchor still needs the missing-product notice on an empty result.
        if (!hasAnyVisibleAfterResponse && (window.innerWidth >= 768 || restoreProductIdRef.current === null)) {
          restoreScrollRef.current = null
          restoreProductIdRef.current = null
        }
      }
      if (!append) {
        // First page commits immediately with whichever candidates are ready.
        // Do not mark malformed pagination (hasMore=true, nextCursor=null) as
        // hydrated so a manual retry can refetch page 1.
        hydratedQueryKeyRef.current = data.hasMore && !data.nextCursor ? null : queryKey
        page1OrganicRef.current = activeItems
        maybeComposePage1()
      } else {
        appendOrganicPage(activeItems)
      }
    } catch (error) {
      if (signal?.aborted || epoch !== organicEpochRef.current) return
      const expired = getApiErrorCode(error) === 'PRODUCT_CURSOR_EXPIRED'
      // One automatic retry only. A 409 on the retried page 1 means recovery
      // cannot succeed (e.g. the server keeps rejecting), so stop and surface
      // the failure instead of looping on the same response.
      const seekingAnchor = window.innerWidth < 768 && restoreProductIdRef.current !== null
      if (expired && recoveryAttempt < MAX_CURSOR_RECOVERY_ATTEMPTS && !(seekingAnchor && recoveredCursorRef.current)) {
        if (seekingAnchor) recoveredCursorRef.current = true
        recoverFromExpiredCursor(queryKey)
        // Adopt the post-recovery epoch: the retry below owns the loading flags
        // and must not be discarded by the guard in `finally`.
        epoch = organicEpochRef.current
        try {
          await fetchProducts(null, false, queryKey, recoveryAttempt + 1)
        } catch {
          // The retry reports its own failure; nothing left to escalate here.
        }
        return
      }
      const message = getApiErrorMessage(error, '商品加载失败，请稍后重试')
      if (!append) {
        hydratedQueryKeyRef.current = null
        cursorQueryKeyRef.current = null
        seenRef.current = new Set()
        composedRef.current = false
        page1OrganicRef.current = null
        setFeedItems([])
        setNextCursor(null)
        setHasMore(false)
        setInitialLoadError(message)
      } else {
        showToast('商品加载失败', 'error')
        setAppendError(message)
      }
      // Pause auto-loading for this exact cursor. The prefetch effect re-runs
      // whenever `loadMore` changes identity (it does, because the failure
      // clears `loadingMore`), so without this the same failed append would be
      // resubmitted immediately and forever.
      if (cursor) failedCursorRef.current = cursor
    } finally {
      if (signal?.aborted || epoch !== organicEpochRef.current) return
      setLoading(false)
      setLoadingMore(false)
      loadingMoreRef.current = false
    }
  }, [searchQuery, category, categoryCode, effectiveListOptions, showToast, maybeComposePage1, appendOrganicPage, recoverFromExpiredCursor])

  useEffect(() => {
    const requestId = ++candidateRequestRef.current

    // Reset candidate readiness for this query. `composedRef` is owned by the
    // query/category reset effect (it must survive cache-restore on mount).
    candidatesSettledRef.current = false
    candidatesRef.current = { sponsored: [], editorial: [] }

    const selectedCategoryHasNoStableCode = category !== '全部' && !categoryCode
    if (searchQuery || listFiltered || selectedCategoryHasNoStableCode || waitingForCategory) {
      // Search mode: no injection (D-UX-02). Sorted/filtered lists likewise:
      // a placement would break the requested order or bypass the filter. Settle immediately with no
      // candidates so page-1 organic composes as a plain feed. A legacy-only
      // category label also cannot safely scope candidates, so fail closed
      // instead of injecting home placements into a category result.
      candidatesSettledRef.current = true
      maybeComposePage1()
      return () => { candidateRequestRef.current += 1 }
    }

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 2500)
    void loadStoreCandidates(categoryCode, controller.signal)
      .catch(() => ({ sponsored: [], editorial: [] }))
      .then(candidates => {
        clearTimeout(timeout)
        if (controller.signal.aborted || requestId !== candidateRequestRef.current) return
        candidatesRef.current = candidates
        candidatesSettledRef.current = true
        maybeComposePage1()
      })

    return () => {
      clearTimeout(timeout)
      controller.abort()
      // Unmount/cleanup cancel guard: bump the request id so in-flight
      // async continuations see a stale requestId and never setState.
      candidateRequestRef.current += 1
    }
  }, [identityKey, category, categoryCode, waitingForCategory, searchQuery, listFiltered, maybeComposePage1, reloadKey])

  const saveStorePageCache = useCallback((scrollY = window.scrollY, lastProductId?: number, anchorViewportTop?: number) => {
    const liveIdentity = currentStoreIdentity()
    if (liveIdentity !== feedIdentity || hydratedQueryKeyRef.current !== getProductQueryKey(category, searchQuery, effectiveListOptions, liveIdentity)) return
    setStorePageCache({
      feedItems,
      seenIds: [...seenRef.current],
      category,
      searchQuery,
      listOptions: effectiveListOptions,
      nextCursor,
      hasMore,
      scrollY,
      audience,
      identityKey: liveIdentity,
      lastProductId: lastProductId ?? null,
      anchorViewportTop: anchorViewportTop ?? null,
    })
  }, [category, audience, feedIdentity, feedItems, hasMore, nextCursor, searchQuery, effectiveListOptions])

  useEffect(() => {
    const queryKey = getProductQueryKey(category, searchQuery, effectiveListOptions, identityKey)
    if (waitingForCategory) return

    if (reloadKey !== lastReloadKeyRef.current) {
      lastReloadKeyRef.current = reloadKey
      hydratedQueryKeyRef.current = null
    }

    const previous = scheduledQueryRef.current
    const debounceSearch = previous != null && previous.category === category
      && previous.identityKey === identityKey && previous.searchQuery !== searchQuery
      && Boolean(searchQuery)
    scheduledQueryRef.current = { category, identityKey, searchQuery }

    if (hydratedQueryKeyRef.current === queryKey) {
      const controller = new AbortController()
      organicControllerRef.current = controller
      const anchor = restoreProductIdRef.current
      if (window.innerWidth < 768 && anchor !== null && !restoreLiveScope && seenRef.current.has(anchor)) {
        // Keep the warm feed available offline. Only a successful visibility
        // check can invalidate the cached card, never a transport failure.
        const { signal } = controller
        void Promise.resolve().then(async () => {
          if (signal.aborted) return
          const unavailable = await isStoreProductUnavailable(anchor, signal)
          if (signal.aborted || hydratedQueryKeyRef.current !== queryKey || !unavailable) return
          unavailableAnchorRef.current = anchor
          setFeedItems(items => items.filter(item => item.productId !== anchor))
          if (restoreProductIdRef.current !== anchor) showToast(MISSING_ANCHOR, 'warning')
        }).catch(() => { /* Preserve the offline snapshot. */ })
      }
      setLoading(false)
      setLoadingMore(false)
      loadingMoreRef.current = false
      return () => {
        controller.abort()
        organicEpochRef.current += 1
      }
    }
    // 搜索词 / 分类 / audience 变化：重置列表、游标与滚动缓存（AC-CAT-017）。
    // 递增 epoch 使任何在途旧列表响应失效（stale-response guard）。
    const preservingLiveRestore = pendingLiveRestoreQueryKeyRef.current === queryKey
    unavailableAnchorRef.current = null
    recoveredCursorRef.current = false
    if (!preservingLiveRestore) {
      pendingLiveRestoreQueryKeyRef.current = null
    }
    organicEpochRef.current += 1
    const controller = new AbortController()
    organicControllerRef.current = controller
    hydratedQueryKeyRef.current = null
    cursorQueryKeyRef.current = null
    setInitialLoadError(null)
    setAppendError(null)
    setLoading(true)
    setFeedItems([])
    setNextCursor(null)
    setHasMore(false)
    setLoadingMore(false)
    loadingMoreRef.current = false
    seenRef.current = new Set()
    page1OrganicRef.current = null
    // `candidatesSettledRef` is owned by the candidate effect (it resets to
    // false on non-search and settles true on search/candidate arrival). Do not
    // reset it here — doing so after the candidate effect's synchronous search
    // settle would block the first-page compose.
    composedRef.current = false
    // New query/category: any paused cursor belongs to the previous result set.
    failedCursorRef.current = null
    filteredExpiredPartnerCountRef.current = 0
    if (!preservingLiveRestore) {
      restoreScrollRef.current = null
      restoreProductIdRef.current = null
      restoreViewportTopRef.current = null
      restoreAppendCountRef.current = 0
      if (typeof window !== 'undefined') {
        window.sessionStorage.removeItem('monexus:restore-store-scroll')
        window.sessionStorage.removeItem('monexus:restore-product-id')
        window.sessionStorage.removeItem('monexus:restore-scroll-y')
      }
      window.scrollTo?.({ top: 0, behavior: 'instant' })
    }
    const start = () => {
      if (pendingSearchRef.current) clearTimeout(pendingSearchRef.current.timer)
      pendingSearchRef.current = null
      // No timer for initial/category/explicit submissions. A microtask lets
      // StrictMode discard its first effect before any organic HTTP is sent.
      void Promise.resolve().then(() => {
        if (!controller.signal.aborted) return fetchProducts(null, false, queryKey)
      })
    }
    const timer = debounceSearch ? setTimeout(start, 250) : undefined
    if (timer !== undefined) pendingSearchRef.current = { timer, start }
    else start()
    return () => {
      clearTimeout(timer)
      pendingSearchRef.current = null
      controller.abort()
      organicEpochRef.current += 1
    }
  }, [identityKey, category, fetchProducts, searchQuery, effectiveListOptions, waitingForCategory, reloadKey, restoreLiveScope, showToast])

  // Enter flushes a pending debounce. An identical in-flight or completed
  // query keeps its controller and cursor instead of being aborted/restarted.
  useEffect(() => { pendingSearchRef.current?.start() }, [searchSubmission])

  useEffect(() => {
    // 关键守卫：挂载时如果当前有在途的滚动恢复意图，严禁以首帧的 window.scrollY(0) 冲刷缓存
    if (restoreScrollRef.current !== null || restoreProductIdRef.current !== null) {
      return
    }
    saveStorePageCache()
  }, [saveStorePageCache])

  /**
   * @param manual true only for an explicit user action (the 加载更多 button or
   * a retry click). Automatic paths (prefetch effect, infinite-scroll sentinel)
   * must respect a cursor paused by a previous failure.
   */
  const loadMore = useCallback((manual = false) => {
    const currentQueryKey = getProductQueryKey(category, searchQuery, effectiveListOptions, identityKey)
    if (loadingMoreRef.current || loadingMore || loading || !hasMore || !nextCursor) return
    if (cursorQueryKeyRef.current !== currentQueryKey) return
    if (!manual && failedCursorRef.current === nextCursor) return
    if (manual) recoveredCursorRef.current = false
    if (isMobile && !manual && restoreProductIdRef.current !== null) {
      if (restoreAppendCountRef.current >= MAX_MOBILE_RESUME_APPENDS) return
      restoreAppendCountRef.current += 1
    }
    failedCursorRef.current = null
    setAppendError(null)
    loadingMoreRef.current = true
    setLoadingMore(true)
    fetchProducts(nextCursor, true, currentQueryKey)
  }, [category, effectiveListOptions, fetchProducts, hasMore, identityKey, isMobile, loading, loadingMore, nextCursor, searchQuery])

  useEffect(() => {
    const target = loadMoreRef.current
    if (!target || !hasMore) return

    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) loadMore()
    }, { rootMargin: '1600px 0px' })

    observer.observe(target)
    return () => observer.disconnect()
  }, [hasMore, loadMore])

  const fallbackGridWidth = typeof window === 'undefined' ? 1024 : window.innerWidth
  const columnCount = getColumnCount(gridWidth || fallbackGridWidth, isMobile)
  const cardHeight = isMobile ? CARD_HEIGHT_MOBILE : CARD_HEIGHT_DESKTOP
  const gridGap = isMobile ? GRID_GAP_MOBILE : GRID_GAP_DESKTOP
  const rowStride = cardHeight + gridGap
  const rowCount = Math.ceil(feedItems.length / columnCount)
  const virtualMetricsRef = useRef({ rowCount, rowStride })
  virtualMetricsRef.current = { rowCount, rowStride }

  const commitViewport = useCallback((next: { scrollY: number; height: number; gridTop: number }) => {
    setViewport((prev) => {
      const { rowCount: rc, rowStride: rs } = virtualMetricsRef.current
      if (rc > 0) {
        const prevRange = computeVisibleRows(prev, rc, rs)
        const nextRange = computeVisibleRows(next, rc, rs)
        if (prevRange.startRow === nextRange.startRow && prevRange.endRow === nextRange.endRow) {
          return prev
        }
      }
      if (prev.scrollY === next.scrollY && prev.height === next.height && prev.gridTop === next.gridTop) {
        return prev
      }
      return next
    })
  }, [])

  useEffect(() => {
    const updateViewport = () => {
      scrollFrameRef.current = null
      // 正在执行滚动恢复时，避免首帧原生滚动位置 0 冲掉虚拟列表视口
      if ((restoreScrollRef.current !== null || restoreProductIdRef.current !== null) && window.scrollY === 0) {
        return
      }
      const gridTop = gridRef.current
        ? gridRef.current.getBoundingClientRect().top + window.scrollY
        : 0
      commitViewport({ scrollY: window.scrollY, height: window.innerHeight, gridTop })
    }

    const scheduleUpdate = () => {
      if (scrollFrameRef.current !== null) return
      scrollFrameRef.current = window.requestAnimationFrame(updateViewport)
    }

    scheduleUpdate()
    window.addEventListener('scroll', scheduleUpdate, { passive: true })
    window.addEventListener('resize', scheduleUpdate)

    return () => {
      if (scrollFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollFrameRef.current)
        scrollFrameRef.current = null
      }
      window.removeEventListener('scroll', scheduleUpdate)
      window.removeEventListener('resize', scheduleUpdate)
    }
  }, [commitViewport])


  useEffect(() => {
    const target = gridRef.current
    if (!target) return

    setGridWidth(target.clientWidth)
    const observer = new ResizeObserver(([entry]) => {
      setGridWidth(entry.contentRect.width)
    })

    observer.observe(target)
    return () => observer.disconnect()
  }, [feedItems.length])

  useEffect(() => {
    const mq = window.matchMedia(MOBILE_MEDIA_QUERY)
    const update = () => setIsMobile(mq.matches)
    update()
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [])

  useEffect(() => {
    if (!gridRef.current) return
    setViewport({
      scrollY: window.scrollY,
      height: window.innerHeight,
      gridTop: gridRef.current.getBoundingClientRect().top + window.scrollY,
    })
  }, [gridWidth, feedItems.length])

  useEffect(() => {
    const headerControls = headerControlsRef.current
    const toolbar = toolbarRef.current
    if ((!headerControls && !toolbar) || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      const grid = gridRef.current
      if (!grid) return
      const nextGridTop = grid.getBoundingClientRect().top + window.scrollY
      setViewport((prev) => (Math.abs(prev.gridTop - nextGridTop) <= 1 ? prev : { ...prev, gridTop: nextGridTop }))
    })
    const observeTarget = (el: HTMLDivElement | null) => {
      if (!el) return
      try {
        observer.observe(el, { box: 'border-box' })
      } catch {
        observer.observe(el)
      }
    }
    observeTarget(headerControls)
    observeTarget(toolbar)
    return () => observer.disconnect()
  }, [])

  // Feed height changes (loading skeleton → items) or responsive category strip
  // height shifts move the grid's anchor point. Recompute gridTop from the live
  // DOM position so the virtual window never starts from a stale value.
  useEffect(() => {
    const grid = gridRef.current
    if (!grid) return
    setViewport((prev) => ({
      ...prev,
      gridTop: grid.getBoundingClientRect().top + window.scrollY,
    }))
  }, [searchQuery, loading, feedItems.length, isMobile, registry?.productCategories?.length])

  useLayoutEffect(() => {
    const targetScrollY = restoreScrollRef.current
    const targetProductId = restoreProductIdRef.current
    const mobileAnchor = isMobile && targetProductId !== null
    if ((targetScrollY === null && targetProductId === null) || loading || initialLoadError
      || (feedItems.length === 0 && !mobileAnchor)) return

    let frame = 0
    let attempts = 0
    let cancelled = false

    const restore = () => {
      if (cancelled) return

      const targetIndex = targetProductId === null ? -1 : feedItems.findIndex((it) => it.productId === targetProductId)
      let calculatedTargetY = targetScrollY ?? 0
      if (targetIndex >= 0 && (mobileAnchor || targetScrollY == null || targetScrollY === 0)) {
        const row = Math.floor(targetIndex / columnCount)
        const gridOffset = gridRef.current ? gridRef.current.getBoundingClientRect().top + window.scrollY : 0
        // Recompute from the new row after filtering/revalidation. The old absolute
        // scroll position is only a fallback when the original card is not found.
        const maxAnchorTop = Math.max(RESUME_HEADER_CLEARANCE, window.innerHeight - Math.min(rowStride, window.innerHeight / 2))
        const viewportTop = mobileAnchor
          ? Math.max(RESUME_HEADER_CLEARANCE, Math.min(restoreViewportTopRef.current ?? RESUME_HEADER_CLEARANCE, maxAnchorTop))
          : RESUME_HEADER_CLEARANCE
        calculatedTargetY = Math.max(0, gridOffset + row * rowStride - viewportTop)
      }

      const maxScrollY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
      const hasRetryableCursor = hasMore && nextCursor !== null
      const needsMorePagesForTarget = mobileAnchor
        ? targetIndex < 0 && unavailableAnchorRef.current !== targetProductId
        : maxScrollY < calculatedTargetY || (targetProductId !== null && !targetScrollY && targetIndex < 0)
      const canStillSeek = hasRetryableCursor
        && (!mobileAnchor || Boolean(appendError) || restoreAppendCountRef.current < MAX_MOBILE_RESUME_APPENDS)
      if (needsMorePagesForTarget && (loadingMore || canStillSeek)) {
        // Keep the anchor through transport errors. A manual retry uses the
        // same paused cursor; expiry recovery may instead rebuild page one.
        if (!loadingMore && !appendError && canStillSeek) loadMore()
        return
      }
      if (maxScrollY < calculatedTargetY && attempts < 15) {
        attempts += 1
        frame = window.requestAnimationFrame(restore)
        return
      }

      const nextScrollY = Math.min(calculatedTargetY, maxScrollY)
      window.scrollTo({ top: nextScrollY, behavior: 'instant' })

      if (gridRef.current) {
        setViewport({
          scrollY: nextScrollY,
          height: window.innerHeight,
          gridTop: gridRef.current.getBoundingClientRect().top + window.scrollY,
        })
      }

      // 如果提供了 targetProductId，且卡片已在 DOM 中挂载，检查是否处于视口内
      if (targetProductId != null) {
        const cardEl = document.querySelector(`[data-testid="store-product-card-${targetProductId}"]`) as HTMLElement | null
        if (cardEl) {
          const rect = cardEl.getBoundingClientRect()
          // 仅当卡片完全不在可见视口范围内时，微调至最近边界（nearest），避免剧烈居中跳跃
          if (rect.bottom < 0 || rect.top > window.innerHeight) {
            cardEl.scrollIntoView({ behavior: 'instant', block: 'nearest' })
          }
        }
      }

      // 允许 3 个动画帧给虚拟列表完成行挂载并校准最终滚动位置
      if (attempts >= 3) {
        const finalY = window.scrollY || window.pageYOffset || 0
        if (gridRef.current) {
          setViewport({
            scrollY: finalY,
            height: window.innerHeight,
            gridTop: gridRef.current.getBoundingClientRect().top + finalY,
          })
        }
        restoreScrollRef.current = null
        restoreProductIdRef.current = null
        restoreViewportTopRef.current = null
        restoreAppendCountRef.current = 0
        if (mobileAnchor && targetIndex < 0) {
          showToast(MISSING_ANCHOR, 'warning')
        }
        if (typeof window !== 'undefined') {
          window.sessionStorage.removeItem('monexus:restore-store-scroll')
          window.sessionStorage.removeItem('monexus:restore-product-id')
          window.sessionStorage.removeItem('monexus:restore-scroll-y')
        }
      } else {
        attempts += 1
        frame = window.requestAnimationFrame(restore)
      }
    }

    restore()

    return () => {
      cancelled = true
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [appendError, columnCount, feedItems, hasMore, initialLoadError, isMobile, loadMore, loading, loadingMore, nextCursor, rowStride, showToast])

  function openDetail(product: Product) {
    const currentY = window.scrollY || window.pageYOffset || 0
    const anchor = gridRef.current?.querySelector<HTMLElement>(`[data-testid="store-product-card-${product.id}"]`)
    saveStorePageCache(currentY, product.id, anchor?.getBoundingClientRect().top)
    if (typeof window !== 'undefined') {
      window.sessionStorage.setItem('monexus:restore-store-scroll', '1')
      window.sessionStorage.setItem('monexus:restore-product-id', String(product.id))
      window.sessionStorage.setItem('monexus:restore-scroll-y', String(currentY))
    }
  }

  // 动态 productCategories（稳定 code）为权威筛选值；旧 backend 无该字段时
  // 回退 legacy productTypes（value=label）——与 fetchProducts 的 categoryCode/
  // category 回退一一对应。
  const dynamicCategories = registry?.productCategories ?? []
  const categories = [
    '全部',
    ...(dynamicCategories.length
      ? dynamicCategories.map(cat => cat.code)
      : (registry?.productTypes.map(type => type.value) ?? [])),
  ]

  function getCategoryLabel(value: string) {
    if (value === '全部') return value
    if (dynamicCategories.length) {
      return dynamicCategories.find(cat => cat.code === value)?.label ?? value
    }
    return registry?.productTypes.find(type => type.value === value)?.label ?? value
  }

  function getCategoryIconKey(value: string) {
    if (value === '全部') return null
    return dynamicCategories.find(cat => cat.code === value)?.iconKey ?? null
  }

  function resetToolbarFilters() {
    setListOptions(DEFAULT_LIST_OPTIONS)
  }

  function clearAllStoreFilters() {
    if (pendingSearchRef.current) {
      clearTimeout(pendingSearchRef.current.timer)
      pendingSearchRef.current = null
    }
    setListOptions(DEFAULT_LIST_OPTIONS)
    setSearchQuery('')
    setCategory('全部')
  }

  function toggleListOption(key: 'inStock' | 'instant' | 'affordable') {
    setListOptions(prev => ({ ...prev, [key]: !prev[key] }))
  }

  const { startRow, endRow } = computeVisibleRows(viewport, rowCount, rowStride)
  const visibleStartIndex = startRow * columnCount
  const visibleEndIndex = endRow < startRow
    ? visibleStartIndex
    : Math.min(feedItems.length, (endRow + 1) * columnCount)
  const visibleFeedItems = feedItems.slice(visibleStartIndex, visibleEndIndex)
  const virtualGridHeight = rowCount > 0
    ? rowCount * cardHeight + (rowCount - 1) * gridGap
    : 0

  // P1-2c: while staying on the partner scope, schedule one page-level refresh
  // at the earliest partner entitlement expiry (including any item that crossed
  // expiry between response/render and passive effect commit) without looping.
  const earliestPartnerExpiry = useMemo(() => {
    if (effectiveListOptions.sellerScope !== 'partner' || loading || initialLoadError) return null
    let earliest: number | null = null
    for (const item of feedItems) {
      const expiry = parsePartnerExpiry(item.product.merchandising?.merchantPartner)
      if (expiry !== null && (earliest === null || expiry < earliest)) {
        earliest = expiry
      }
    }
    return earliest
  }, [effectiveListOptions.sellerScope, feedItems, initialLoadError, loading])

  useEffect(() => {
    if (effectiveListOptions.sellerScope !== 'partner' || earliestPartnerExpiry === null) return
    const queryKey = getProductQueryKey(category, searchQuery, effectiveListOptions, identityKey)
    const refreshKey = `${queryKey}::${earliestPartnerExpiry}`
    if (autoExpiredRefreshRef.current.has(refreshKey)) return
    const triggerRefresh = () => {
      if (autoExpiredRefreshRef.current.has(refreshKey)) return
      autoExpiredRefreshRef.current.add(refreshKey)
      hydratedQueryKeyRef.current = null
      cursorQueryKeyRef.current = null
      failedCursorRef.current = null
      setFeedItems((prev) =>
        prev.filter((item) => isPartnerEntitlementActive(item.product.merchandising?.merchantPartner)),
      )
      setNextCursor(null)
      setHasMore(false)
      setReloadKey((k) => k + 1)
    }
    return subscribeExpiry(earliestPartnerExpiry, triggerRefresh)
  }, [category, earliestPartnerExpiry, effectiveListOptions, identityKey, searchQuery])

  useEffect(() => {
    const prefetchStartIndex = Math.max(0, feedItems.length - columnCount * PREFETCH_ROWS)
    if (visibleEndIndex >= prefetchStartIndex) loadMore()
  }, [columnCount, loadMore, feedItems.length, visibleEndIndex])

  const isFeedEmpty = feedItems.length === 0
  const hasPendingPage = hasMore && nextCursor !== null
  const malformedPagination = isFeedEmpty && hasMore && nextCursor === null && !loading
  const emptyAppendFailed = isFeedEmpty && hasPendingPage && Boolean(appendError)
  const waitingForNextVisiblePage = isFeedEmpty && hasPendingPage && !appendError
  const hasAnyStoreCondition = listFiltered || Boolean(searchQuery) || category !== '全部'
  const sellerScopeEmptySpotIcon = effectiveListOptions.sellerScope === 'platform'
    ? 'seller-platform'
    : effectiveListOptions.sellerScope === 'partner'
      ? 'seller-partner'
      : effectiveListOptions.sellerScope === 'merchant'
        ? 'merchant-shop'
        : 'empty-search'

  const skeletonGrid = (
    // P2-3：骨架与最终网格同几何（列数/gap/卡高）且共享同一 pt-2
    // 起点容器——加载完成零跳动（R2）
    <div className="pt-2">
      <div className="grid" style={{ gridTemplateColumns: `repeat(${columnCount}, minmax(0, 1fr))`, gap: gridGap }} role="status" aria-label="加载中">
        {Array.from({ length: columnCount * 2 }).map((_, i) => (
          <div key={i} className="card p-0 overflow-hidden rounded-[16px] flex flex-col" style={{ height: cardHeight }}>
            <Skeleton className="h-[156px] md:h-[214px] w-full rounded-none shrink-0" />
            <div className="px-2.5 pt-2.5 pb-2.5 md:px-4 md:pt-3 md:pb-3 flex flex-col flex-grow gap-2">
              <Skeleton className="h-4 md:h-[19px] w-3/4" />
              <Skeleton className="h-3 w-1/2" />
              <Skeleton className="h-3 w-2/5" />
              <Skeleton className="h-3 w-3/5" />
              <div className="mt-2 md:mt-2.5 flex items-center justify-between">
                <Skeleton className="h-5 w-20" />
                <Skeleton className="h-3.5 w-12" />
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  )

  const sellerSelector = (
    <div
      role="group"
      aria-label="按卖家范围筛选"
      data-testid="store-seller-scope-group"
      className={isMobile ? 'grid grid-cols-2 gap-2' : 'inline-flex items-center gap-1.5 shrink-0 lg:mr-auto'}
    >
      {SELLER_SCOPE_OPTIONS.map((option) => {
        const active = effectiveListOptions.sellerScope === option.key
        const Icon = option.fallbackIcon
        return (
          <button
            key={option.key}
            type="button"
            aria-pressed={active}
            onClick={() => setListOptions((prev) => ({ ...prev, sellerScope: option.key }))}
            data-testid={`store-filter-seller-${option.key}`}
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1.5 max-md:min-h-11 max-md:justify-center max-md:whitespace-normal max-md:px-1 text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              active
                ? 'border-[var(--color-primary)] bg-[var(--color-primary-tint)] text-[var(--color-primary)] font-semibold'
                : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-muted)] hover:border-[var(--color-primary-border-subtle)] hover:text-[var(--color-text)]'
            }`}
          >
            {Icon && <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
            {option.label}
          </button>
        )
      })}
    </div>
  )
  const instantFilter = (
    <button
      type="button"
      aria-pressed={effectiveListOptions.instant}
      onClick={() => toggleListOption('instant')}
      data-testid="store-filter-instant"
      className={`inline-flex items-center gap-1 rounded-full border px-3 py-1.5 max-md:min-h-11 text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
        effectiveListOptions.instant
          ? 'border-[var(--color-cta)] bg-[color-mix(in_srgb,var(--color-cta)_10%,transparent)] text-[var(--color-cta)] font-semibold'
          : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-muted)] hover:border-[var(--color-primary-border-subtle)] hover:text-[var(--color-text)]'
      }`}
    >
      <Zap className="w-3 h-3" aria-hidden="true" />
      自动秒发
    </button>
  )

  return (
    <div className="space-y-4 md:space-y-6">
      {isMobile && festival.phase !== 'off' && (
        <FestivalMobileHeader
          phase={festival.phase}
          resetStatus={festival.newYearReset.status}
          showBenefitEntry={festival.newYearReset.showEntry}
          onOpenBenefit={festival.newYearReset.openDrawer}
        />
      )}

      {festival.newYearReset.showEntry && festival.newYearReset.status && (
        !isMobile || festival.decorHidden || festival.phase === 'off'
      ) && (
        <NewYearResetBanner
          status={festival.newYearReset.status}
          collapsed={festival.newYearReset.bannerCollapsed}
          decorHidden={festival.decorHidden}
          festivalPhaseOff={festival.phase === 'off'}
          onOpen={festival.newYearReset.openDrawer}
          onCollapse={festival.newYearReset.collapseBanner}
        />
      )}

      {/* Guest welcome hero — signed-in users go straight to search & catalog; check-in lives in navbar / drawer */}
      {!isLoggedIn && (
        <div className="flex flex-col items-center justify-center text-center max-md:pt-0 max-md:pb-0 pt-2 pb-2 relative">
          <div className="mb-1.5 md:mb-2">
            <FluidOrb
              size={isMobile ? 40 : 56}
              color={
                theme === 'dark'
                  ? '#818CF8'
                  : theme === 'soft'
                    ? '#F43F5E'
                    : theme === 'ink'
                      ? '#475569'
                      : '#6366F1'
              }
            />
          </div>
          <h2 className="font-heading text-xl sm:text-4xl font-bold tracking-tight mb-1 sm:mb-2 text-[var(--color-text)]">
            发现实用好物。
          </h2>
          <p className="text-xs sm:text-base text-[var(--color-text-muted)] max-md:line-clamp-1">
            做任务赚积分，在这里免费兑换你需要的数字资源。
          </p>
        </div>
      )}

      {/* Search + full-width categories & sort/filter toolbar */}
      <div ref={headerControlsRef} className="space-y-2.5 md:space-y-4">
        <div className="max-w-3xl mx-auto w-full space-y-2">
          <div className="relative group">
            <Search className="w-4 h-4 md:w-5 md:h-5 absolute left-3.5 md:left-5 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] group-focus-within:text-[var(--color-primary)] group-focus-within:scale-110 transition duration-200 pointer-events-none" />
            <input
              type="text"
              value={draftSearchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) submitSearch()
              }}
              placeholder={isMobile ? '搜索商品、服务...' : '搜账号、卡密、教程...'}
              aria-label="搜索商品"
              className="w-full pl-10 md:pl-12 pr-12 md:pr-14 py-2.5 md:py-3.5 bg-[var(--color-surface)] border border-[var(--color-border)] rounded-xl md:rounded-2xl shadow-xs hover:border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] focus:outline-none focus:border-[var(--color-primary)] focus:[box-shadow:var(--shadow-focus)] transition text-base text-[var(--color-text)] placeholder:text-[var(--color-text-muted)]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-1 top-1/2 -translate-y-1/2 min-w-[44px] min-h-[44px] inline-flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text)] active:scale-90 rounded-full hover:bg-[color-mix(in_srgb,var(--color-border)_50%,transparent)] transition duration-150 cursor-pointer animate-in fade-in zoom-in-75"
                aria-label="清除搜索词"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

        </div>

        <div className="flex flex-col gap-2.5">
          <div className="min-w-0 w-full">
            <CategorySlidingNav
              categories={categories}
              activeCategory={category}
              onSelectCategory={setCategory}
              getCategoryLabel={getCategoryLabel}
              getCategoryIconKey={getCategoryIconKey}
              align="start"
            />
          </div>

          <div
            ref={toolbarRef}
            className={isMobile
              ? `grid w-full gap-1.5 ${isLoggedIn ? 'grid-cols-[1fr_1fr_1.35fr_1.35fr]' : 'grid-cols-3'}`
              : 'flex items-center gap-2 w-full max-lg:flex-nowrap max-lg:justify-between lg:flex-wrap lg:justify-end shrink-0'}
            data-testid="storefront-filter-toolbar"
          >
            <div
              data-testid="storefront-filter-chips"
              className={isMobile ? 'contents' : 'flex items-center gap-2 hide-scrollbar scroll-fade-x max-lg:flex-1 max-lg:min-w-0 max-lg:overflow-x-auto max-lg:flex-nowrap max-lg:py-0.5 lg:contents'}
            >
              {!isMobile && sellerSelector}
              <button
                type="button"
                aria-pressed={effectiveListOptions.inStock}
                onClick={() => toggleListOption('inStock')}
                aria-label="仅看有货"
                data-testid="store-filter-instock"
                className={`inline-flex items-center gap-1 rounded-full border px-3 py-1.5 max-md:min-h-11 max-md:px-1 max-md:justify-center text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  effectiveListOptions.inStock
                    ? 'border-[var(--color-primary)] bg-[var(--color-primary-tint)] text-[var(--color-primary)] font-semibold'
                    : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-muted)] hover:border-[var(--color-primary-border-subtle)] hover:text-[var(--color-text)]'
                }`}
              >
                {isMobile ? '有货' : '仅看有货'}
              </button>
              {!isMobile && instantFilter}
              {isLoggedIn && (
                <button
                  type="button"
                  aria-pressed={effectiveListOptions.affordable}
                  onClick={() => toggleListOption('affordable')}
                  aria-label="积分可兑"
                  data-testid="store-filter-affordable"
                  className={`inline-flex items-center gap-1 rounded-full border px-3 py-1.5 max-md:min-h-11 max-md:px-1 max-md:justify-center text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    effectiveListOptions.affordable
                      ? 'border-[var(--color-primary)] bg-[var(--color-primary-tint)] text-[var(--color-primary)] font-semibold'
                      : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-muted)] hover:border-[var(--color-primary-border-subtle)] hover:text-[var(--color-text)]'
                  }`}
                >
                  {isMobile ? '可兑' : '积分可兑'}
                </button>
              )}
              {isMobile && (
                <MobileStoreFilters
                  count={Number(effectiveListOptions.sellerScope !== 'all') + Number(effectiveListOptions.instant)}
                  canReset={listFiltered}
                  onReset={resetToolbarFilters}
                >
                  {sellerSelector}
                  {instantFilter}
                </MobileStoreFilters>
              )}
            </div>
            <div className={isMobile ? 'contents' : 'shrink-0 flex items-center gap-1.5 lg:contents'}>
              <StoreSortMenu compact={isMobile} value={effectiveListOptions.sort} onChange={(sort) => setListOptions(prev => ({ ...prev, sort }))} />
              {!isMobile && listFiltered && (
                <button
                  type="button"
                  onClick={resetToolbarFilters}
                  aria-label="重置工具栏筛选"
                  title="重置卖家、排序和快捷筛选"
                  className="text-xs font-medium text-[var(--color-text-muted)] hover:text-[var(--color-primary)] px-1.5 py-1 max-md:min-h-10 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  重置
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Product Grid — one blended feed (SPEC-CMI-UX-001 §4): sponsored/
          editorial cards carry a text+aria disclosure, organic cards unchanged. */}

      {isMobile && appendError && feedItems.length > 0 && restoreProductIdRef.current !== null && hasPendingPage && (
        <div className="card flex flex-wrap items-center justify-between gap-2 px-3 py-2" role="status">
          <p className="text-sm text-[var(--color-text-muted)]">还没恢复到刚才的商品。</p>
          <button
            type="button"
            className="btn-secondary min-h-11 px-3 text-sm"
            data-testid="store-resume-retry"
            onClick={() => loadMore(true)}
          >
            重试定位
          </button>
        </div>
      )}

      {/* Product Grid */}
      {urlCategory && !registry && registryStatus === 'error' ? (
        <EmptyState
          icon={SearchX}
          spotIcon="empty-search"
          title="商品分类加载失败"
          description="请重新加载后查看此分类"
          action={
            <button type="button" className="btn-secondary px-6 py-2" onClick={() => void loadRegistry()}>
              重新加载
            </button>
          }
        />
      ) : loading ? (
        skeletonGrid
      ) : initialLoadError && isFeedEmpty ? (
        <ErrorState
          title={isLiveEntitlementScope(effectiveListOptions.sellerScope) ? '商品列表暂时无法更新' : '商品加载失败'}
          description={isLiveEntitlementScope(effectiveListOptions.sellerScope) ? '请重试以获取最新的卖家商品。' : initialLoadError}
          retryText={isMobile && restoreProductIdRef.current !== null ? '重试定位' : isLiveEntitlementScope(effectiveListOptions.sellerScope) ? '重新加载' : '重试'}
          onRetry={() => setReloadKey((k) => k + 1)}
          testId="store-load-error"
        />
      ) : emptyAppendFailed ? (
        <ErrorState
          title="商品加载失败"
          description="后续商品未能加载，请重试。"
          onRetry={() => loadMore(true)}
          retryText="重试加载"
          retryPending={loadingMore}
          testId="store-empty-append-error"
        />
      ) : malformedPagination ? (
        <ErrorState
          title="商品加载失败"
          description="分页状态异常，请重试。"
          onRetry={() => setReloadKey((k) => k + 1)}
          retryText="重试加载"
          retryPending={loading}
          testId="store-empty-append-error"
        />
      ) : waitingForNextVisiblePage ? (
        skeletonGrid
      ) : isFeedEmpty ? (
        !isLoggedIn && hasAnyStoreCondition ? (
          <EmptyState
            icon={listFiltered ? SlidersHorizontal : searchQuery ? SearchX : LayoutGrid}
            spotIcon={listFiltered ? sellerScopeEmptySpotIcon : searchQuery ? 'empty-search' : 'empty-box'}
            title="当前条件下暂无可浏览商品"
            description="你可以调整筛选条件，或登录后继续浏览。"
            action={
              <div className="flex flex-wrap items-center justify-center gap-3">
                <button type="button" className="btn-primary px-6 py-2" onClick={() => navigate('/login')}>
                  登录查看
                </button>
                <button type="button" className="btn-secondary px-6 py-2" onClick={clearAllStoreFilters}>
                  清除全部条件
                </button>
              </div>
            }
          />
        ) : listFiltered ? (
          <EmptyState
            icon={SlidersHorizontal}
            spotIcon={sellerScopeEmptySpotIcon}
            title="当前筛选条件下暂无商品"
            description="尝试调整卖家范围、分类或其他筛选条件。"
            action={
              <button type="button" className="btn-secondary px-6 py-2" onClick={clearAllStoreFilters}>
                清除全部条件
              </button>
            }
          />
        ) : searchQuery ? (
          <EmptyState
            icon={SearchX}
            spotIcon="empty-search"
            title={`没有找到「${searchQuery}」相关的商品`}
            description="换个关键词试试，或浏览其他分类"
            action={
              category !== '全部' ? (
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <button type="button" className="btn-secondary px-6 py-2" onClick={() => setSearchQuery('')}>
                    清除搜索
                  </button>
                  <button type="button" className="btn-secondary px-6 py-2" onClick={clearAllStoreFilters}>
                    清除全部条件
                  </button>
                </div>
              ) : (
                <button type="button" className="btn-secondary px-6 py-2" onClick={() => setSearchQuery('')}>
                  清除搜索
                </button>
              )
            }
          />
        ) : category !== '全部' ? (
          <EmptyState
            icon={LayoutGrid}
            spotIcon="empty-box"
            title="这个分类暂时没有商品"
            description="去看看全部商品"
            action={
              <button type="button" className="btn-secondary px-6 py-2" onClick={() => setCategory('全部')}>
                查看全部
              </button>
            }
          />
        ) : !isLoggedIn ? (
          <EmptyState
            icon={LogIn}
            spotIcon="empty-login"
            title="登录后继续浏览"
            description="登录后可使用完整的商城浏览与兑换功能。"
            action={
              <button type="button" className="btn-primary px-6 py-2" onClick={() => navigate('/login')}>
                登录 / 注册
              </button>
            }
          />
        ) : (
          <EmptyState icon={SearchX} spotIcon="empty-box" title="暂时还没有上架商品" description="稍后再来看看" />
        )
      ) : (
        <>
          <div className="pt-2">
            <div
              ref={gridRef}
              className="relative w-full"
              style={{ height: virtualGridHeight }}
            >
              <div
                className="absolute left-0 right-0 grid"
                style={{
                  top: startRow * rowStride,
                  gridTemplateColumns: `repeat(${columnCount}, minmax(0, 1fr))`,
                  gap: gridGap,
                }}
              >
                {visibleFeedItems.map((item, i) => {
                  const initialCard = visibleStartIndex + i < columnCount * 2
                  const disclosure: FeedDisclosure | undefined = item.kind === 'sponsored'
                    ? { kind: 'sponsored', label: '推广' }
                    : item.kind === 'editorial'
                      ? { kind: 'editorial', label: '精选', publicReason: item.publicReason }
                      : undefined
                  const card = <StoreProductCard
                        product={item.product}
                        href={`/product/${item.productId}`}
                        onNavigate={openDetail}
                        disclosure={disclosure}
                        imageLoading={initialCard ? 'eager' : 'lazy'}
                        imageFetchPriority={visibleStartIndex + i === 0 ? 'high' : 'auto'}
                        preferPresetThumbnail={isMobile}
                      />
                  return <div key={item.productId}>{card}</div>
                })}
              </div>
            </div>
          </div>

          {hasMore && (
            <div ref={loadMoreRef} className="flex flex-col items-center gap-2 pt-4">
              {appendError && (
                <p role="alert" data-testid="store-load-more-error" className="text-xs text-[var(--color-danger)]">
                  {appendError}
                </p>
              )}
              <button
                onClick={() => {
                  setAppendError(null)
                  loadMore(true)
                }}
                disabled={loadingMore}
                data-testid="store-load-more"
                className="btn-secondary px-10 py-3"
              >
                {loadingMore ? '加载中...' : appendError ? '重试加载更多' : '加载更多'}
              </button>
            </div>
          )}
        </>
      )}
      <BackToTop />
    </div>
  )
}
