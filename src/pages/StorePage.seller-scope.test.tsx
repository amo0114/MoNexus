/**
 * StorePage — sellerScope filtering, empty-page append recovery, live scope
 * revalidation, and guest empty/reset behaviour.
 */

import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import type { AuthUser } from '../types/merchant'
import { beginPendingAuthSessionCommit } from '../auth/pendingAuthSession'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import { clearStorePageCache, setStorePageCache } from './storePageCache'
import StorePage from './StorePage'

const { apiGet } = vi.hoisted(() => ({
  apiGet: vi.fn(),
}))

vi.mock('../api/client', () => ({
  default: { get: (...args: unknown[]) => apiGet(...args) },
}))

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

class IntersectionObserverStub {
  readonly root: Element | null = null
  readonly rootMargin = ''
  readonly thresholds: ReadonlyArray<number> = []
  constructor(
    _callback?: IntersectionObserverCallback,
    _options?: IntersectionObserverInit,
  ) {}
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): IntersectionObserverEntry[] {
    return []
  }
}

function installJsdomStubs() {
  const g = globalThis as Record<string, unknown>
  if (typeof g.ResizeObserver === 'undefined') g.ResizeObserver = ResizeObserverStub
  if (typeof g.IntersectionObserver === 'undefined') g.IntersectionObserver = IntersectionObserverStub
  if (typeof g.requestAnimationFrame !== 'function') {
    g.requestAnimationFrame = (cb: FrameRequestCallback) =>
      window.setTimeout(() => cb(Date.now()), 0) as unknown as number
  }
  if (typeof g.cancelAnimationFrame !== 'function') {
    g.cancelAnimationFrame = (handle: number) => window.clearTimeout(handle)
  }
  ;(window as unknown as Record<string, unknown>).scrollTo = () => {}
}

installJsdomStubs()

const MEMBER_USER: AuthUser = {
  id: 7,
  email: 'member@test.local',
  nickname: 'Member',
  role: 'user',
  status: 'active',
  points: 1000,
  merchant: null,
}

function createMemberAccessToken(userId = MEMBER_USER.id, sid = 'store-seller-scope-session'): string {
  const payload = btoa(JSON.stringify({
    userId,
    sid,
    exp: Math.floor(Date.now() / 1000) + 3600,
  }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
  return `header.${payload}.signature`
}

function loginMemberForTest(user = MEMBER_USER, sid = 'store-seller-scope-session'): void {
  const accessToken = createMemberAccessToken(user.id, sid)
  const authEpoch = useAuthStore.getState().beginIdentityTransition()
  const ok = useAuthStore.getState().login(
    user,
    accessToken,
    authEpoch,
    beginPendingAuthSessionCommit(accessToken),
  )
  if (!ok) throw new Error('Expected member test session to start')
}

function makeProduct(id: number, name: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name,
    description: `${name} 描述`,
    type: '网络节点',
    category: { id: 1, code: 'network_nodes', label: '网络节点' },
    icon: 'network',
    imageUrl: `/assets/presets/v4/preset_network_node.webp`,
    price: 100 + id,
    stock: 10,
    sales: id,
    merchant: null,
    merchandising: {
      hot: null,
      platformOwned: true,
      platformPick: null,
      merchantPartner: null,
    },
    ...overrides,
  }
}

function productCalls() {
  return apiGet.mock.calls.filter(([url]) => url === '/products')
}

function cursorExpiredError() {
  return {
    isAxiosError: true,
    response: {
      status: 409,
      data: { error: { code: 'PRODUCT_CURSOR_EXPIRED', message: '游标已过期' } },
    },
  }
}

function serverError(status = 503, message = '服务暂时不可用') {
  return {
    isAxiosError: true,
    response: {
      status,
      data: { error: { code: 'INTERNAL_ERROR', message } },
    },
  }
}

beforeEach(() => {
  apiGet.mockReset()
  clearStorePageCache()
  window.sessionStorage.clear()
  useAuthStore.getState().logout()
  useAppStore.setState({
    storeCategory: '全部',
    storeQuery: '',
    storeSearchSubmission: 0,
    registry: {
      productCategories: [
        { id: 1, code: 'network_nodes', label: '网络节点', iconKey: 'network', sortOrder: 1 },
      ],
      productTypes: [],
    } as unknown as ReturnType<typeof useAppStore.getState>['registry'],
    registryStatus: 'ready',
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  clearStorePageCache()
  useAuthStore.getState().logout()
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makePartnerProduct(id: number, name: string, validUntil = '2099-12-31T23:59:59.000Z', merchantId = 10) {
  return makeProduct(id, name, {
    merchant: { id: merchantId, name: '合作商家' },
    merchandising: {
      hot: null,
      platformOwned: false,
      platformPick: null,
      merchantPartner: { label: '平台合作伙伴', validUntil },
    },
  })
}

function makeMerchantProduct(id: number, name: string, merchantId = 20) {
  return makeProduct(id, name, {
    merchant: { id: merchantId, name: '普通商铺' },
    merchandising: {
      hot: null,
      platformOwned: false,
      platformPick: null,
      merchantPartner: null,
    },
  })
}

describe('StorePage empty-page append failure recovery (P1-1)', () => {
  it('F01: automatically advances from an empty page with cursor to a non-empty terminal page', async () => {
    const recovered = makeProduct(501, '第二页有货平台商品')
    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products') {
        if (!config?.params?.cursor) {
          return Promise.resolve({ data: { items: [], nextCursor: 'cursor-page-2', hasMore: true } })
        }
        return Promise.resolve({ data: { items: [recovered], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected url: ${url}`)
    })

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    await screen.findByTestId('store-product-card-501', {}, { timeout: 3000 })
    expect(productCalls()).toHaveLength(2)
    expect(productCalls()[1]?.[1]?.params).toMatchObject({ cursor: 'cursor-page-2' })
    expect(screen.queryByTestId('store-empty-append-error')).not.toBeInTheDocument()
  })

  it('F02 & F03 & F07: surfaces retryable ErrorState on empty-page 503 without looping and retries original cursor', async () => {
    loginMemberForTest()
    const recovered = makeProduct(502, '重试恢复商品')
    let page2Attempts = 0
    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products') {
        if (config?.params?.sellerScope === 'platform' && config?.params?.inStock) {
          if (!config?.params?.cursor) {
            return Promise.resolve({ data: { items: [], nextCursor: 'cursor-platform-2', hasMore: true } })
          }
          page2Attempts += 1
          if (page2Attempts === 1) {
            return Promise.reject(serverError(503))
          }
          return Promise.resolve({ data: { items: [recovered], nextCursor: null, hasMore: false } })
        }
        return Promise.resolve({ data: { items: [makeProduct(500, '初始商品')], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected url: ${url}`)
    })

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    await screen.findByTestId('store-product-card-500')
    fireEvent.click(screen.getByTestId('store-filter-seller-platform'))
    fireEvent.click(screen.getByTestId('store-filter-instock'))

    const errorEl = await screen.findByTestId('store-empty-append-error', {}, { timeout: 3000 })
    expect(errorEl).toHaveAttribute('role', 'alert')
    expect(screen.queryByText('当前筛选条件下暂无商品')).not.toBeInTheDocument()
    expect(screen.queryByText('登录查看')).not.toBeInTheDocument()
    expect(page2Attempts).toBe(1)

    // F07: waiting does not auto-retry the failed cursor in a loop.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60))
    })
    expect(page2Attempts).toBe(1)

    // F03: clicking retry re-requests the exact same cursor (not page 1) and keeps active filters.
    const callsBeforeRetry = productCalls().length
    fireEvent.click(screen.getByRole('button', { name: '重试加载' }))
    await screen.findByTestId('store-product-card-502', {}, { timeout: 3000 })
    const retryCalls = productCalls().slice(callsBeforeRetry)
    expect(retryCalls).toHaveLength(1)
    expect(retryCalls[0]?.[1]?.params).toMatchObject({
      sellerScope: 'platform',
      inStock: true,
      cursor: 'cursor-platform-2',
    })
    expect(screen.queryByTestId('store-empty-append-error')).not.toBeInTheDocument()
  })

  it('F04: traverses multiple consecutive empty pages before rendering products', async () => {
    const thirdPageItem = makeProduct(504, '第三页商品')
    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products') {
        const cursor = config?.params?.cursor
        if (!cursor) return Promise.resolve({ data: { items: [], nextCursor: 'c2', hasMore: true } })
        if (cursor === 'c2') return Promise.resolve({ data: { items: [], nextCursor: 'c3', hasMore: true } })
        return Promise.resolve({ data: { items: [thirdPageItem], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected url: ${url}`)
    })

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    await screen.findByTestId('store-product-card-504', {}, { timeout: 3000 })
    expect(productCalls().map((c) => c[1]?.params?.cursor ?? null)).toEqual([null, 'c2', 'c3'])
  })

  it('F05: shows business empty state only after consecutive empty pages reach hasMore=false', async () => {
    loginMemberForTest()
    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products') {
        if (!config?.params?.cursor) {
          return Promise.resolve({ data: { items: [], nextCursor: 'c2', hasMore: true } })
        }
        return Promise.resolve({ data: { items: [], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected url: ${url}`)
    })

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    await screen.findByText('暂时还没有上架商品', {}, { timeout: 3000 })
    expect(screen.queryByTestId('store-empty-append-error')).not.toBeInTheDocument()
    expect(productCalls()).toHaveLength(2)
  })

  it('F06: recovers once from PRODUCT_CURSOR_EXPIRED during empty-page append', async () => {
    const recovered = makeProduct(506, '游标过期恢复商品')
    let page1Count = 0
    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products') {
        if (!config?.params?.cursor) {
          page1Count += 1
          if (page1Count === 1) {
            return Promise.resolve({ data: { items: [], nextCursor: 'stale-cursor', hasMore: true } })
          }
          return Promise.resolve({ data: { items: [recovered], nextCursor: null, hasMore: false } })
        }
        return Promise.reject(cursorExpiredError())
      }
      throw new Error(`unexpected url: ${url}`)
    })

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    await screen.findByTestId('store-product-card-506', {}, { timeout: 3000 })
    expect(page1Count).toBe(2)
    expect(screen.queryByTestId('store-empty-append-error')).not.toBeInTheDocument()
  })

  it('F08: clears empty-page append error and stale cursor when switching filters', async () => {
    loginMemberForTest()
    const merchantProduct = makeProduct(508, '商家正常商品', {
      merchant: { id: 9, name: '星尘店' },
      merchandising: { hot: null, platformOwned: false, platformPick: null, merchantPartner: null },
    })
    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products') {
        if (config?.params?.sellerScope === 'platform') {
          if (!config?.params?.cursor) {
            return Promise.resolve({ data: { items: [], nextCursor: 'fail-cursor', hasMore: true } })
          }
          return Promise.reject(serverError(503))
        }
        return Promise.resolve({ data: { items: [merchantProduct], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected url: ${url}`)
    })

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    await screen.findByTestId('store-product-card-508')
    fireEvent.click(screen.getByTestId('store-filter-seller-platform'))
    await screen.findByTestId('store-empty-append-error', {}, { timeout: 3000 })

    fireEvent.click(screen.getByTestId('store-filter-seller-merchant'))
    await screen.findByTestId('store-product-card-508', {}, { timeout: 3000 })
    expect(screen.queryByTestId('store-empty-append-error')).not.toBeInTheDocument()
    const lastParams = productCalls().at(-1)?.[1]?.params as Record<string, unknown>
    expect(lastParams).toMatchObject({ sellerScope: 'merchant' })
    expect(lastParams).not.toHaveProperty('cursor')
  })

  it('F09: preserves non-empty list and shows bottom retry button when append fails', async () => {
    const firstItem = makeProduct(509, '首页已有商品')
    const secondItem = makeProduct(510, '第二页恢复商品')
    let appendCalls = 0
    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products') {
        if (!config?.params?.cursor) {
          return Promise.resolve({ data: { items: [firstItem], nextCursor: 'page-2-cursor', hasMore: true } })
        }
        appendCalls += 1
        if (appendCalls === 1) return Promise.reject(serverError(503))
        return Promise.resolve({ data: { items: [secondItem], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected url: ${url}`)
    })

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    await screen.findByTestId('store-product-card-509', {}, { timeout: 3000 })
    await screen.findByTestId('store-load-more-error', {}, { timeout: 3000 })
    expect(screen.getByTestId('store-product-card-509')).toBeInTheDocument()
    expect(screen.queryByTestId('store-empty-append-error')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('store-load-more'))
    await screen.findByTestId('store-product-card-510', {}, { timeout: 3000 })
    expect(screen.queryByTestId('store-load-more-error')).not.toBeInTheDocument()
  })

  it('handles malformed pagination (hasMore=true, nextCursor=null) with a retryable error instead of infinite skeleton', async () => {
    const recovered = makeProduct(511, '恢复正常商品')
    let calls = 0
    apiGet.mockImplementation((url: string) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products') {
        calls += 1
        if (calls === 1) return Promise.resolve({ data: { items: [], nextCursor: null, hasMore: true } })
        return Promise.resolve({ data: { items: [recovered], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected url: ${url}`)
    })

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    await screen.findByTestId('store-empty-append-error', {}, { timeout: 3000 })
    fireEvent.click(screen.getByRole('button', { name: '重试加载' }))
    await screen.findByTestId('store-product-card-511', {}, { timeout: 3000 })
  })
})

describe('StorePage sellerScope filtering matrix (S01-S08)', () => {
  it('S01-S05 & S08: switches platform/partner/merchant/all without stale cursors and combines toolbar filters', async () => {
    loginMemberForTest()
    const platformItem = makeProduct(601, '平台自营A')
    const partnerItem = makePartnerProduct(602, '合作伙伴B')
    const merchantItem = makeMerchantProduct(603, '普通商家C')
    const allItem = makeProduct(604, '全量商品D')

    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products') {
        const scope = config?.params?.sellerScope
        if (scope === 'platform') return Promise.resolve({ data: { items: [platformItem], nextCursor: 'p-cur', hasMore: false } })
        if (scope === 'partner') return Promise.resolve({ data: { items: [partnerItem], nextCursor: 'pt-cur', hasMore: false } })
        if (scope === 'merchant') return Promise.resolve({ data: { items: [merchantItem], nextCursor: 'm-cur', hasMore: false } })
        return Promise.resolve({ data: { items: [allItem], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected url: ${url}`)
    })

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    await screen.findByTestId('store-product-card-604')
    expect(productCalls().at(-1)?.[1]?.params).not.toHaveProperty('sellerScope')

    fireEvent.click(screen.getByTestId('store-filter-seller-platform'))
    await screen.findByTestId('store-product-card-601')
    expect(productCalls().at(-1)?.[1]?.params).toMatchObject({ sellerScope: 'platform' })
    expect(productCalls().at(-1)?.[1]?.params).not.toHaveProperty('cursor')

    fireEvent.click(screen.getByTestId('store-filter-seller-partner'))
    await screen.findByTestId('store-product-card-602')
    expect(screen.getByTestId('merch-partner-mark')).toBeInTheDocument()
    expect(productCalls().at(-1)?.[1]?.params).toMatchObject({ sellerScope: 'partner' })
    expect(productCalls().at(-1)?.[1]?.params).not.toHaveProperty('cursor')

    fireEvent.click(screen.getByTestId('store-filter-seller-merchant'))
    await screen.findByTestId('store-product-card-603')
    expect(productCalls().at(-1)?.[1]?.params).toMatchObject({ sellerScope: 'merchant' })
    expect(productCalls().at(-1)?.[1]?.params).not.toHaveProperty('cursor')

    // S08: combine sellerScope with inStock, instant, affordable, sort
    fireEvent.click(screen.getByTestId('store-filter-instock'))
    fireEvent.click(screen.getByTestId('store-filter-instant'))
    fireEvent.click(screen.getByTestId('store-filter-affordable'))
    fireEvent.click(screen.getByTestId('store-sort-select'))
    fireEvent.click(screen.getByRole('option', { name: '销量优先' }))
    await waitFor(() => {
      expect(productCalls().at(-1)?.[1]?.params).toMatchObject({
        sellerScope: 'merchant',
        inStock: true,
        instant: true,
        affordable: true,
        sort: 'sales',
      })
    })

    fireEvent.click(screen.getByTestId('store-filter-seller-all'))
    await waitFor(() => {
      const params = productCalls().at(-1)?.[1]?.params as Record<string, unknown>
      expect(params).not.toHaveProperty('sellerScope')
      expect(params).toMatchObject({ inStock: true, instant: true, affordable: true, sort: 'sales' })
    })
  })

  it('S06 & S07: ignores late candidates and stale aborted sellerScope responses during rapid switches', async () => {
    const candidateDeferred = deferred<{ data: unknown }>()
    const partnerDeferred = deferred<{ data: unknown }>()
    const merchantDeferred = deferred<{ data: unknown }>()
    const sponsoredProduct = makeProduct(699, '迟到推广商品')
    const stalePartner = makePartnerProduct(610, '旧合作响应')
    const freshMerchant = makeMerchantProduct(611, '新商家响应')

    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') return candidateDeferred.promise
      if (url === '/products') {
        if (config?.params?.sellerScope === 'partner') return partnerDeferred.promise
        if (config?.params?.sellerScope === 'merchant') return merchantDeferred.promise
        return Promise.resolve({ data: { items: [makeProduct(609, '初始')], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected url: ${url}`)
    })

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )
    await screen.findByTestId('store-product-card-609')

    fireEvent.click(screen.getByTestId('store-filter-seller-partner'))
    await waitFor(() => {
      expect(productCalls().some((c) => c[1]?.params?.sellerScope === 'partner')).toBe(true)
    })

    fireEvent.click(screen.getByTestId('store-filter-seller-merchant'))
    await waitFor(() => {
      expect(productCalls().some((c) => c[1]?.params?.sellerScope === 'merchant')).toBe(true)
    })

    // Resolve fresh merchant first, then late candidates and stale partner response.
    merchantDeferred.resolve({ data: { items: [freshMerchant], nextCursor: null, hasMore: false } })
    await screen.findByTestId('store-product-card-611')

    await act(async () => {
      candidateDeferred.resolve({
        data: {
          version: 1,
          generatedAt: '2026-12-12T00:00:00Z',
          sponsored: [{ productId: 699, product: sponsoredProduct }],
          editorial: [],
        },
      })
      partnerDeferred.resolve({ data: { items: [stalePartner], nextCursor: null, hasMore: false } })
      await Promise.resolve()
    })

    expect(screen.getByTestId('store-product-card-611')).toBeInTheDocument()
    expect(screen.queryByTestId('store-product-card-610')).not.toBeInTheDocument()
    expect(screen.queryByTestId('store-product-card-699')).not.toBeInTheDocument()
  })
})

describe('StorePage live-scope revalidation & expiry (P1-2b, P1-2c, R01-R10)', () => {
  function seedCachedLiveScope(
    sellerScope: 'partner' | 'merchant',
    items: Array<ReturnType<typeof makeProduct>>,
    options: { cursor?: string | null; scrollY?: number; lastProductId?: number | null } = {},
  ) {
    const auth = useAuthStore.getState()
    const identityKey = JSON.stringify([auth.isLoggedIn ? auth.user?.id : 'guest', auth.sessionId, auth.authEpoch])
    setStorePageCache({
      feedItems: items.map((product) => ({ kind: 'organic', productId: product.id, product })),
      seenIds: items.map((p) => p.id),
      category: '全部',
      searchQuery: '',
      listOptions: { sort: 'default', sellerScope, inStock: false, instant: false, affordable: false },
      nextCursor: options.cursor ?? 'old-cached-cursor',
      hasMore: Boolean(options.cursor ?? 'old-cached-cursor'),
      scrollY: options.scrollY ?? 480,
      audience: auth.isLoggedIn ? 'member' : 'guest',
      identityKey,
      lastProductId: options.lastProductId ?? items[0]?.id ?? null,
    })
  }

  it('R01, R02, R03, R06: never shows stale partner items when revalidation fails, drops cached cursor, and recovers on retry', async () => {
    const revokedPartner = makePartnerProduct(701, '已撤销合作商品')
    const livePartner = makePartnerProduct(702, '最新合作商品')
    seedCachedLiveScope('partner', [revokedPartner], { cursor: 'stale-partner-cursor' })

    const firstAttempt = deferred<{ data: unknown }>()
    let partnerCalls = 0
    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products' && config?.params?.sellerScope === 'partner') {
        partnerCalls += 1
        if (partnerCalls === 1) return firstAttempt.promise
        return Promise.resolve({ data: { items: [livePartner], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected url: ${url}`)
    })

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    // Scope stays selected, cached revoked item is NOT shown while revalidating.
    expect(screen.getByTestId('store-filter-seller-partner')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByTestId('store-product-card-701')).not.toBeInTheDocument()

    await waitFor(() => {
      expect(partnerCalls).toBe(1)
    })
    // R06: cached cursor is dropped on revalidation.
    expect(productCalls()[0]?.[1]?.params).not.toHaveProperty('cursor')

    // R02: failure shows retryable error and never leaks stale cached partner product.
    firstAttempt.reject(serverError(503))
    const errEl = await screen.findByTestId('store-load-error', {}, { timeout: 3000 })
    expect(errEl).toHaveTextContent('商品列表暂时无法更新')
    expect(screen.queryByTestId('store-product-card-701')).not.toBeInTheDocument()

    // R03: manual retry refetches page 1 without cursor and renders fresh partner item.
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    await screen.findByTestId('store-product-card-702', {}, { timeout: 3000 })
    expect(partnerCalls).toBe(2)
    expect(productCalls()[1]?.[1]?.params).not.toHaveProperty('cursor')
    expect(screen.queryByTestId('store-product-card-701')).not.toBeInTheDocument()
  })

  it('R04: merchant scope remount drops merchant that was upgraded to partner', async () => {
    const upgradedMerchant = makeMerchantProduct(704, '已升级为合作的商家')
    const remainingMerchant = makeMerchantProduct(705, '仍为普通商家')
    seedCachedLiveScope('merchant', [upgradedMerchant, remainingMerchant])

    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products' && config?.params?.sellerScope === 'merchant') {
        return Promise.resolve({ data: { items: [remainingMerchant], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected url: ${url}`)
    })

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    expect(screen.getByTestId('store-filter-seller-merchant')).toHaveAttribute('aria-pressed', 'true')
    await screen.findByTestId('store-product-card-705')
    expect(screen.queryByTestId('store-product-card-704')).not.toBeInTheDocument()
  })

  it('R05: keeps partner scope selected and refetches page 1 even when all cached items are expired', async () => {
    const expiredCached = makePartnerProduct(706, '已过期缓存合作商品', '2020-01-01T00:00:00.000Z')
    const renewedPartner = makePartnerProduct(706, '续期后的合作商品', '2099-12-31T23:59:59.000Z')
    seedCachedLiveScope('partner', [expiredCached])

    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products' && config?.params?.sellerScope === 'partner') {
        return Promise.resolve({ data: { items: [renewedPartner], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected url: ${url}`)
    })

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    expect(screen.getByTestId('store-filter-seller-partner')).toHaveAttribute('aria-pressed', 'true')
    await screen.findByTestId('store-product-card-706')
    expect(screen.getByText('续期后的合作商品')).toBeInTheDocument()
  })

  it('R07: switching scope while revalidation is in flight ignores stale failure and stale response', async () => {
    const cachedPartner = makePartnerProduct(707, '旧合作')
    const freshMerchant = makeMerchantProduct(708, '新商家')
    seedCachedLiveScope('partner', [cachedPartner])

    const partnerReq = deferred<{ data: unknown }>()
    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products') {
        if (config?.params?.sellerScope === 'partner') return partnerReq.promise
        if (config?.params?.sellerScope === 'merchant') {
          return Promise.resolve({ data: { items: [freshMerchant], nextCursor: null, hasMore: false } })
        }
      }
      throw new Error(`unexpected url: ${url}`)
    })

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    await waitFor(() => {
      expect(productCalls().some((c) => c[1]?.params?.sellerScope === 'partner')).toBe(true)
    })

    fireEvent.click(screen.getByTestId('store-filter-seller-merchant'))
    await screen.findByTestId('store-product-card-708')

    // Reject the aborted partner request; it must not overwrite merchant list with an error.
    await act(async () => {
      partnerReq.reject(serverError(500))
      await Promise.resolve()
    })

    expect(screen.getByTestId('store-product-card-708')).toBeInTheDocument()
    expect(screen.queryByTestId('store-load-error')).not.toBeInTheDocument()
  })

  it('R08 & R10: StrictMode remount sends a single effective live revalidation and preserves scroll restore intent', async () => {
    const livePartner = makePartnerProduct(709, '严格模式合作商品')
    seedCachedLiveScope('partner', [livePartner], { scrollY: 320, lastProductId: 709 })

    const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products' && config?.params?.sellerScope === 'partner') {
        return Promise.resolve({ data: { items: [livePartner], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected url: ${url}`)
    })

    render(
      <StrictMode>
        <MemoryRouter>
          <StorePage />
        </MemoryRouter>
      </StrictMode>,
    )

    await screen.findByTestId('store-product-card-709')
    expect(productCalls()).toHaveLength(1)
    // Scroll restore ran rather than resetting scroll to top before live revalidation finished.
    expect(scrollToSpy).not.toHaveBeenCalledWith({ top: 0, behavior: 'instant' })
  })

  it('R09: identity logout during live revalidation drops previous account results', async () => {
    loginMemberForTest()
    const memberPartner = makePartnerProduct(710, '会员态合作商品')
    const guestPartner = makePartnerProduct(711, '游客态合作商品')
    seedCachedLiveScope('partner', [memberPartner])

    const memberReq = deferred<{ data: unknown }>()
    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products' && config?.params?.sellerScope === 'partner') {
        if (useAuthStore.getState().isLoggedIn) return memberReq.promise
        return Promise.resolve({ data: { items: [guestPartner], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected url: ${url}`)
    })

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    await waitFor(() => {
      expect(productCalls()).toHaveLength(1)
    })

    await act(async () => {
      useAuthStore.getState().logout()
    })

    await screen.findByTestId('store-product-card-711')
    await act(async () => {
      memberReq.resolve({ data: { items: [memberPartner], nextCursor: null, hasMore: false } })
      await Promise.resolve()
    })
    expect(screen.queryByTestId('store-product-card-710')).not.toBeInTheDocument()
    expect(screen.getByTestId('store-product-card-711')).toBeInTheDocument()
  })

  it('P1-2c: multiple partner products expiring together trigger one refresh, and clock-skew expired repeats do not loop', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-12T00:00:00.000Z'))

    const expiringA = makePartnerProduct(720, '同商家商品A', '2026-12-12T00:00:05.000Z', 50)
    const expiringB = makePartnerProduct(721, '同商家商品B', '2026-12-12T00:00:05.000Z', 50)
    const stillValid = makePartnerProduct(722, '仍有效合作商品', '2026-12-12T01:00:00.000Z', 51)

    let partnerFetches = 0
    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products') {
        if (config?.params?.sellerScope === 'partner') {
          partnerFetches += 1
          if (partnerFetches === 1) {
            return Promise.resolve({ data: { items: [expiringA, expiringB, stillValid], nextCursor: null, hasMore: false } })
          }
          // Second fetch drops the expired merchant and keeps only stillValid.
          return Promise.resolve({ data: { items: [stillValid], nextCursor: null, hasMore: false } })
        }
        return Promise.resolve({ data: { items: [makeProduct(719, '默认')], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected url: ${url}`)
    })

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(screen.getByTestId('store-product-card-719')).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(screen.getByTestId('store-filter-seller-partner'))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(screen.getByTestId('store-product-card-720')).toBeInTheDocument()
    expect(screen.getByTestId('store-product-card-721')).toBeInTheDocument()
    expect(partnerFetches).toBe(1)

    // Advance 5s: both 720 and 721 expire at the same timestamp -> exactly ONE refresh.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(partnerFetches).toBe(2)
    expect(screen.queryByTestId('store-product-card-720')).not.toBeInTheDocument()
    expect(screen.queryByTestId('store-product-card-721')).not.toBeInTheDocument()
    expect(screen.getByTestId('store-product-card-722')).toBeInTheDocument()
  })

  it('P1-2c clock-skew guard: server repeating already-expired partner items shows retryable error with zero loop', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-12T00:00:00.000Z'))

    const skewItem = makePartnerProduct(730, '时钟偏差商品', '2026-12-12T00:00:02.000Z', 60)
    let partnerFetches = 0
    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products') {
        if (config?.params?.sellerScope === 'partner') {
          partnerFetches += 1
          // Server keeps returning the item whose validUntil has passed on client clock.
          return Promise.resolve({ data: { items: [skewItem], nextCursor: null, hasMore: false } })
        }
        return Promise.resolve({ data: { items: [makeProduct(729, '默认')], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected url: ${url}`)
    })

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.click(screen.getByTestId('store-filter-seller-partner'))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(screen.getByTestId('store-product-card-730')).toBeInTheDocument()
    expect(partnerFetches).toBe(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(partnerFetches).toBe(2)
    expect(screen.queryByTestId('store-product-card-730')).not.toBeInTheDocument()
    expect(screen.getByTestId('store-load-error')).toBeInTheDocument()

    // Advancing further time must NOT trigger an infinite auto-refresh loop.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
      await Promise.resolve()
    })
    expect(partnerFetches).toBe(2)
  })

  it('P1-01: refreshes partner list when item expires between response commit and passive effect', async () => {
    vi.useFakeTimers()
    const beforeExpiry = Date.parse('2026-12-12T00:00:00.000Z')
    const afterExpiry = Date.parse('2026-12-12T00:00:00.010Z')
    vi.setSystemTime(beforeExpiry)

    const borderlineItem = makePartnerProduct(740, '临界到期合作商品', '2026-12-12T00:00:00.005Z', 70)
    const renewedItem = makePartnerProduct(741, '刷新后有效合作商品', '2026-12-12T01:00:00.000Z', 71)
    let partnerCalls = 0
    let crossedBoundary = false

    const realDateNow = Date.now.bind(Date)
    vi.spyOn(Date, 'now').mockImplementation(() => {
      if (!crossedBoundary && document.querySelector('[data-testid="store-product-card-740"]')) {
        crossedBoundary = true
        vi.setSystemTime(afterExpiry)
        return afterExpiry
      }
      return crossedBoundary ? afterExpiry : realDateNow()
    })

    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products') {
        if (config?.params?.sellerScope === 'partner') {
          partnerCalls += 1
          if (partnerCalls === 1) {
            return Promise.resolve({ data: { items: [borderlineItem], nextCursor: null, hasMore: false } })
          }
          return Promise.resolve({ data: { items: [renewedItem], nextCursor: null, hasMore: false } })
        }
        return Promise.resolve({ data: { items: [makeProduct(739, '默认')], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected url: ${url}`)
    })

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.click(screen.getByTestId('store-filter-seller-partner'))
      for (let i = 0; i < 8; i++) {
        await Promise.resolve()
      }
    })

    expect(crossedBoundary).toBe(true)
    expect(partnerCalls).toBe(2)
    expect(screen.queryByTestId('store-product-card-740')).not.toBeInTheDocument()
    expect(screen.getByTestId('store-product-card-741')).toBeInTheDocument()
  })

  it('P1-02: preserves scroll restore target across empty first page and slow (>15 rAF) deep pagination', async () => {
    const originalScrollHeight = Object.getOwnPropertyDescriptor(document.documentElement, 'scrollHeight')
    const originalInnerHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight')
    let currentScrollHeight = 2000
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      configurable: true,
      get: () => currentScrollHeight,
    })
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      get: () => 800,
    })

    try {
      // Case A: empty first page with valid cursor, second page has target item -> reaches scrollY=320.
      const page2Item = makeMerchantProduct(750, '第二页商家商品')
      seedCachedLiveScope('merchant', [page2Item], { scrollY: 320, lastProductId: 750 })
      const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})

      apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
        if (url === '/storefront/candidates') {
          return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
        }
        if (url === '/products' && config?.params?.sellerScope === 'merchant') {
          if (!config?.params?.cursor) {
            return Promise.resolve({ data: { items: [], nextCursor: 'merchant-page-2', hasMore: true } })
          }
          return Promise.resolve({ data: { items: [page2Item], nextCursor: null, hasMore: false } })
        }
        throw new Error(`unexpected url: ${url}`)
      })

      const first = render(
        <MemoryRouter>
          <StorePage />
        </MemoryRouter>,
      )

      await screen.findByTestId('store-product-card-750')
      await waitFor(() => {
        expect(scrollToSpy).toHaveBeenCalledWith({ top: 320, behavior: 'instant' })
      })
      first.unmount()

      // Case B (P1-02 & P2-03): deep target scrollY=8100 where page 2 spans >=20 real rAF frames.
      apiGet.mockReset()
      scrollToSpy.mockClear()
      currentScrollHeight = 4000
      const rafQueue = new Map<number, FrameRequestCallback>()
      let nextRafId = 1
      const originalRaf = window.requestAnimationFrame
      const originalCancelRaf = window.cancelAnimationFrame
      window.requestAnimationFrame = (cb: FrameRequestCallback) => {
        const id = nextRafId++
        rafQueue.set(id, cb)
        return id
      }
      window.cancelAnimationFrame = (id: number) => {
        rafQueue.delete(id)
      }
      const flushRafFrames = async (count: number) => {
        for (let i = 0; i < count; i++) {
          await act(async () => {
            const batch = [...rafQueue.entries()]
            rafQueue.clear()
            for (const [, cb] of batch) cb(performance.now())
            await Promise.resolve()
          })
        }
      }

      try {
        const page1Deep = makeMerchantProduct(751, '深页首屏')
        const page2Deep = makeMerchantProduct(752, '深页目标')
        const slowPage2 = deferred<{ data: unknown }>()
        seedCachedLiveScope('merchant', [page1Deep, page2Deep], { scrollY: 8100, lastProductId: 752 })

        apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
          if (url === '/storefront/candidates') {
            return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
          }
          if (url === '/products' && config?.params?.sellerScope === 'merchant') {
            if (!config?.params?.cursor) {
              return Promise.resolve({ data: { items: [page1Deep], nextCursor: 'deep-cursor-2', hasMore: true } })
            }
            return slowPage2.promise
          }
          throw new Error(`unexpected url: ${url}`)
        })

        const second = render(
          <MemoryRouter>
            <StorePage />
          </MemoryRouter>,
        )

        await waitFor(() => {
          expect(productCalls().some((c) => c[1]?.params?.cursor === 'deep-cursor-2')).toBe(true)
        })
        // Explicitly drive 20 animation frames while page 2 is still in flight; restore must not truncate.
        await flushRafFrames(20)
        expect(scrollToSpy).not.toHaveBeenCalledWith({ top: 3200, behavior: 'instant' })

        // Page 2 finishes and expands document height; scroll restore now reaches 8100.
        currentScrollHeight = 10000
        await act(async () => {
          slowPage2.resolve({ data: { items: [page2Deep], nextCursor: null, hasMore: false } })
          await Promise.resolve()
        })
        await flushRafFrames(5)
        expect(scrollToSpy).toHaveBeenCalledWith({ top: 8100, behavior: 'instant' })
        second.unmount()

        // Case C (P2-01): page 2 fails with 503, 20 rAF frames pass, manual retry succeeds -> reaches 8100.
        apiGet.mockReset()
        scrollToSpy.mockClear()
        currentScrollHeight = 4000
        const page1Retry = makeMerchantProduct(753, '重试首屏')
        const page2Retry = makeMerchantProduct(754, '重试目标')
        let retryAppendCalls = 0
        seedCachedLiveScope('merchant', [page1Retry, page2Retry], { scrollY: 8100, lastProductId: 754 })

        apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
          if (url === '/storefront/candidates') {
            return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
          }
          if (url === '/products' && config?.params?.sellerScope === 'merchant') {
            if (!config?.params?.cursor) {
              return Promise.resolve({ data: { items: [page1Retry], nextCursor: 'retry-cursor-2', hasMore: true } })
            }
            retryAppendCalls += 1
            if (retryAppendCalls === 1) return Promise.reject(serverError(503))
            return Promise.resolve({ data: { items: [page2Retry], nextCursor: null, hasMore: false } })
          }
          throw new Error(`unexpected url: ${url}`)
        })

        render(
          <MemoryRouter>
            <StorePage />
          </MemoryRouter>,
        )

        await screen.findByTestId('store-load-more-error')
        await flushRafFrames(20)
        expect(scrollToSpy).not.toHaveBeenCalledWith({ top: 3200, behavior: 'instant' })

        currentScrollHeight = 10000
        fireEvent.click(screen.getByTestId('store-load-more'))
        await screen.findByTestId('store-product-card-754')
        await flushRafFrames(5)
        expect(scrollToSpy).toHaveBeenCalledWith({ top: 8100, behavior: 'instant' })
      } finally {
        window.requestAnimationFrame = originalRaf
        window.cancelAnimationFrame = originalCancelRaf
      }
    } finally {
      if (originalScrollHeight) Object.defineProperty(document.documentElement, 'scrollHeight', originalScrollHeight)
      if (originalInnerHeight) Object.defineProperty(window, 'innerHeight', originalInnerHeight)
    }
  })

  it('P2-01: shows retryable error instead of empty state when expired partner items span multiple pages', async () => {
    const expired1 = makePartnerProduct(760, '过期页1', '2020-01-01T00:00:00.000Z', 80)
    const expired2 = makePartnerProduct(761, '过期页2', '2020-01-01T00:00:00.000Z', 81)

    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products') {
        if (config?.params?.sellerScope === 'partner') {
          if (!config?.params?.cursor) {
            return Promise.resolve({ data: { items: [expired1], nextCursor: 'exp-page-2', hasMore: true } })
          }
          return Promise.resolve({ data: { items: [expired2], nextCursor: null, hasMore: false } })
        }
        return Promise.resolve({ data: { items: [makeProduct(759, '初始')], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected url: ${url}`)
    })

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    await screen.findByTestId('store-product-card-759')
    fireEvent.click(screen.getByTestId('store-filter-seller-partner'))

    const errorEl = await screen.findByTestId('store-load-error', {}, { timeout: 3000 })
    expect(errorEl).toHaveTextContent('商品列表暂时无法更新')
    expect(screen.queryByText('当前条件下暂无可浏览商品')).not.toBeInTheDocument()
    expect(screen.queryByText('登录查看')).not.toBeInTheDocument()
  })
})

function LocationProbe() {
  const loc = useLocation()
  return <div data-testid="location-probe">{`${loc.pathname}${loc.search}`}</div>
}

describe('StorePage guest empty states & reset semantics (P2-4, G01-G10)', () => {
  it('G01-G03 & G10: guest empty states use uniform anti-enumeration copy across scopes and navigate to /login', async () => {
    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products') {
        if (config?.params?.sellerScope) {
          return Promise.resolve({ data: { items: [], nextCursor: null, hasMore: false } })
        }
        return Promise.resolve({ data: { items: [makeProduct(801, '游客可见商品')], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected url: ${url}`)
    })

    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<><StorePage /><LocationProbe /></>} />
          <Route path="/login" element={<div data-testid="login-page">登录页</div>} />
        </Routes>
      </MemoryRouter>,
    )

    await screen.findByTestId('store-product-card-801')

    for (const [scope, spotTestId] of [
      ['platform', 'ui-spot-icon-seller-platform'],
      ['partner', 'ui-spot-icon-seller-partner'],
      ['merchant', 'ui-spot-icon-merchant-shop'],
    ] as const) {
      fireEvent.click(screen.getByTestId(`store-filter-seller-${scope}`))
      await screen.findByText('当前条件下暂无可浏览商品')
      expect(screen.getByText('你可以调整筛选条件，或登录后继续浏览。')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: '登录查看' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: '清除全部条件' })).toBeInTheDocument()
      // Toolbar uses crisp Lucide line icon; empty state keeps 3D spot icon
      const filterBtn = screen.getByTestId(`store-filter-seller-${scope}`)
      expect(filterBtn.querySelector('svg')).not.toBeNull()
      expect(filterBtn.querySelector(`[data-testid="${spotTestId}"]`)).toBeNull()
      expect(screen.getAllByTestId(spotTestId)).toHaveLength(1)
      // Anti-enumeration: never mention member-only counts or restricted existence.
      const bodyText = document.body.textContent ?? ''
      expect(bodyText).not.toContain('会员专属')
      expect(bodyText).not.toContain('暂无权限')
    }

    // No extra count endpoints were called for guest.
    expect(apiGet.mock.calls.every(([url]) => url === '/products' || url === '/storefront/candidates')).toBe(true)

    // G10: clicking 登录查看 navigates to /login.
    fireEvent.click(screen.getByRole('button', { name: '登录查看' }))
    await screen.findByTestId('login-page')
  })

  it('G04: guest error state never falls back to login prompt or empty copy', async () => {
    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products') {
        if (config?.params?.sellerScope === 'platform') return Promise.reject(serverError(500))
        return Promise.resolve({ data: { items: [makeProduct(804, '初始商品')], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected url: ${url}`)
    })

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    await screen.findByTestId('store-product-card-804')
    fireEvent.click(screen.getByTestId('store-filter-seller-platform'))

    await screen.findByTestId('store-load-error')
    expect(screen.queryByText('登录查看')).not.toBeInTheDocument()
    expect(screen.queryByText('当前条件下暂无可浏览商品')).not.toBeInTheDocument()
  })

  it('G05, G06, G07, G08: member empty hides login CTA; toolbar reset keeps search/category; clearAll removes only category URL param', async () => {
    loginMemberForTest()
    useAppStore.setState({
      registry: {
        productCategories: [
          { id: 1, code: 'network_nodes', label: '网络节点', iconKey: 'network', sortOrder: 1 },
        ],
        productTypes: [],
      } as unknown as ReturnType<typeof useAppStore.getState>['registry'],
      registryStatus: 'ready',
    })
    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products') {
        if (config?.params?.sellerScope === 'platform') {
          return Promise.resolve({ data: { items: [], nextCursor: null, hasMore: false } })
        }
        return Promise.resolve({ data: { items: [makeProduct(805, '全部商品')], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected url: ${url}`)
    })

    render(
      <MemoryRouter initialEntries={['/?category=network_nodes&ref=campaign']}>
        <StorePage />
        <LocationProbe />
      </MemoryRouter>,
    )

    await screen.findByTestId('store-product-card-805')
    const searchInput = screen.getByLabelText('搜索商品')
    fireEvent.change(searchInput, { target: { value: '节点' } })
    fireEvent.keyDown(searchInput, { key: 'Enter' })
    fireEvent.click(screen.getByTestId('store-filter-seller-platform'))
    fireEvent.click(screen.getByTestId('store-filter-instock'))

    await screen.findByText('当前筛选条件下暂无商品')
    // G05: logged-in member never sees guest login button.
    expect(screen.queryByRole('button', { name: '登录查看' })).not.toBeInTheDocument()

    // G06: toolbar reset resets only toolbar options, keeping search and category intact.
    fireEvent.click(screen.getByRole('button', { name: '重置工具栏筛选' }))
    await waitFor(() => {
      const last = productCalls().at(-1)?.[1]?.params as Record<string, unknown>
      expect(last).not.toHaveProperty('sellerScope')
      expect(last).not.toHaveProperty('inStock')
      expect(last).toMatchObject({ q: '节点', categoryCode: 'network_nodes' })
    })
    expect(screen.getByTestId('location-probe')).toHaveTextContent('/?category=network_nodes&ref=campaign')

    // Re-apply platform scope so empty state returns, then click 清除全部条件 (G07 & G08).
    fireEvent.click(screen.getByTestId('store-filter-seller-platform'))
    await screen.findByText('当前筛选条件下暂无商品')
    fireEvent.click(screen.getByRole('button', { name: '清除全部条件' }))

    await waitFor(() => {
      const last = productCalls().at(-1)?.[1]?.params as Record<string, unknown>
      expect(last).not.toHaveProperty('sellerScope')
      expect(last).not.toHaveProperty('q')
      expect(last).not.toHaveProperty('categoryCode')
      expect(last).not.toHaveProperty('inStock')
      expect(last).not.toHaveProperty('instant')
      expect(last).not.toHaveProperty('affordable')
      expect(last).not.toHaveProperty('sort')
    })
    // G08: category removed from URL while unrelated query param `ref=campaign` is preserved.
    expect(screen.getByTestId('location-probe')).toHaveTextContent('/?ref=campaign')
  })

  it('G09: clearing all conditions cancels a pending 250ms search debounce so stale keyword never fires', async () => {
    vi.useFakeTimers()
    loginMemberForTest()
    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-12-12T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products') {
        if (config?.params?.sellerScope === 'platform') {
          return Promise.resolve({ data: { items: [], nextCursor: null, hasMore: false } })
        }
        return Promise.resolve({ data: { items: [makeProduct(809, '商品')], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected url: ${url}`)
    })

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.click(screen.getByTestId('store-filter-seller-platform'))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(screen.getByText('当前筛选条件下暂无商品')).toBeInTheDocument()

    // Type keyword (starts 250ms debounce), then clear search & reset toolbar before debounce elapses.
    fireEvent.change(screen.getByLabelText('搜索商品'), { target: { value: '未发送关键词' } })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    fireEvent.click(screen.getByRole('button', { name: '清除搜索词' }))
    fireEvent.click(screen.getByRole('button', { name: '重置工具栏筛选' }))

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
      await Promise.resolve()
      await Promise.resolve()
    })

    const queriesSent = productCalls().map((c) => c[1]?.params?.q).filter(Boolean)
    expect(queriesSent).not.toContain('未发送关键词')
    expect(screen.getByTestId('store-product-card-809')).toBeInTheDocument()
  })
})
