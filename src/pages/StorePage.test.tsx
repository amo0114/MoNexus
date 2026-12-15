/**
 * StorePage audience isolation: the public store route stays mounted across
 * login/logout, so the in-memory feed must drop the previous audience and
 * reload page-1. Logout already clears the module cache; this suite covers
 * the mounted-page leak (member cards remaining / being saved as guest).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { AuthUser } from '../types/merchant'
import { beginPendingAuthSessionCommit } from '../auth/pendingAuthSession'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import { MOBILE_MEDIA_QUERY } from '../hooks/mobileViewport'
import { clearStorePageCache, getStorePageCache } from './storePageCache'
import StorePage from './StorePage'

const { apiGet } = vi.hoisted(() => ({
  apiGet: vi.fn(),
}))

vi.mock('../api/client', () => ({
  default: { get: (...args: unknown[]) => apiGet(...args) },
}))

const resizeObserveCalls: Array<{ target: Element; options?: ResizeObserverOptions }> = []

class ResizeObserverStub {
  observe(target: Element, options?: ResizeObserverOptions): void {
    resizeObserveCalls.push({ target, options })
  }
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
  const w = window as unknown as Record<string, unknown>
  w.scrollTo = () => {}
}

installJsdomStubs()

const MEMBER_USER: AuthUser = {
  id: 7,
  email: 'member@test.local',
  nickname: 'Member',
  role: 'user',
  status: 'active',
  points: 100,
  merchant: null,
}

function makeProduct(id: number, name: string) {
  return {
    id,
    name,
    description: `${name} 的商品描述`,
    type: '网络节点',
    category: { id: 1, code: 'network_nodes', label: '网络节点' },
    icon: 'network',
    imageUrl: `http://cdn.example/p${id}.png`,
    price: 100 + id,
    stock: 10,
    sales: id,
  }
}

const MEMBER_PRODUCT = makeProduct(101, '会员专属商品')
const GUEST_PRODUCT = makeProduct(201, '公开商品')

function mockListByAudience() {
  apiGet.mockImplementation((url: string) => {
    if (url === '/storefront/candidates') {
      return Promise.resolve({ data: { version: 1, generatedAt: '2026-10-25T00:00:00Z', sponsored: [], editorial: [] } })
    }
    if (url === '/products') {
      const items = useAuthStore.getState().isLoggedIn ? [MEMBER_PRODUCT] : [GUEST_PRODUCT]
      return Promise.resolve({ data: { items, nextCursor: null, hasMore: false } })
    }
    throw new Error(`unexpected api.get url: ${url}`)
  })
}

function cachedProductIds() {
  const cached = getStorePageCache<{ feedItems: Array<{ productId: number }> }>()
  return (cached?.feedItems ?? []).map((item) => item.productId)
}

function createMemberAccessToken(): string {
  const payload = btoa(JSON.stringify({
    userId: MEMBER_USER.id,
    sid: 'store-page-member-session',
    exp: Math.floor(Date.now() / 1000) + 60,
  }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
  return `header.${payload}.signature`
}

function loginMemberForTest(): void {
  const accessToken = createMemberAccessToken()
  const authEpoch = useAuthStore.getState().beginIdentityTransition()
  const loginSucceeded = useAuthStore.getState().login(
    MEMBER_USER,
    accessToken,
    authEpoch,
    beginPendingAuthSessionCommit(accessToken),
  )
  if (!loginSucceeded) throw new Error('Expected the member test session to start')
}

beforeEach(() => {
  resizeObserveCalls.length = 0
  apiGet.mockReset()
  clearStorePageCache()
  localStorage.clear()
  useAuthStore.setState({ user: null, accessToken: null, sessionId: null, isLoggedIn: false, authEpoch: 0 })
  useAppStore.setState({ storeQuery: '', storeCategory: '全部', registry: null })
})

afterEach(() => {
  apiGet.mockReset()
  clearStorePageCache()
  useAuthStore.setState({ user: null, accessToken: null, sessionId: null, isLoggedIn: false, authEpoch: 0 })
})

describe('StorePage audience on logout', () => {
  it('clears a rendered member feed after logout and reloads the guest page-1 list', async () => {
    mockListByAudience()
    loginMemberForTest()

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    await screen.findByTestId('store-product-card-101', {}, { timeout: 3000 })
    expect(screen.queryByTestId('store-product-card-201')).not.toBeInTheDocument()

    act(() => {
      useAuthStore.getState().logout()
    })

    await waitFor(
      () => {
        expect(screen.queryByTestId('store-product-card-101')).not.toBeInTheDocument()
      },
      { timeout: 3000 },
    )

    await screen.findByTestId('store-product-card-201', {}, { timeout: 3000 })
    expect(screen.queryByTestId('store-product-card-101')).not.toBeInTheDocument()

    await waitFor(() => {
      const cached = getStorePageCache()
      expect(cached?.audience).toBe('guest')
      expect(cachedProductIds()).toEqual([201])
    })
  })

  it('drops an in-flight member page-1 after logout instead of saving it as guest', async () => {
    let resolveMemberList: ((value: unknown) => void) | undefined
    apiGet.mockImplementation((url: string) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-10-25T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products') {
        if (useAuthStore.getState().isLoggedIn) {
          return new Promise((resolve) => {
            resolveMemberList = resolve
          })
        }
        return Promise.resolve({
          data: { items: [GUEST_PRODUCT], nextCursor: null, hasMore: false },
        })
      }
      throw new Error(`unexpected api.get url: ${url}`)
    })

    loginMemberForTest()
    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    await waitFor(() => expect(apiGet.mock.calls.some(([url]) => url === '/products')).toBe(true), {
      timeout: 3000,
    })

    act(() => {
      useAuthStore.getState().logout()
    })
    expect(screen.queryByTestId('store-product-card-101')).not.toBeInTheDocument()

    await act(async () => {
      resolveMemberList?.({
        data: { items: [MEMBER_PRODUCT], nextCursor: null, hasMore: false },
      })
    })

    await screen.findByTestId('store-product-card-201', {}, { timeout: 3000 })
    expect(screen.queryByTestId('store-product-card-101')).not.toBeInTheDocument()

    await waitFor(() => {
      const cached = getStorePageCache()
      expect(cached?.audience).toBe('guest')
      expect(cachedProductIds()).not.toContain(101)
    })
  })
})

describe('StorePage scroll restoration and BackToTop', () => {
  beforeEach(() => {
    installJsdomStubs()
    clearStorePageCache()
    useAuthStore.setState({ isLoggedIn: false, user: null, token: null })
    useAppStore.setState({ storeQuery: '', storeCategory: '全部', registry: null, tabbarHidden: false })
    apiGet.mockReset()
    apiGet.mockImplementation((url: string) => {
      if (url === '/products') {
        return Promise.resolve({
          data: {
            items: [
              {
                id: 1,
                name: '商品1',
                price: 10,
                stock: 10,
                imageUrl: 'http://cdn/1.png',
              },
            ],
            nextCursor: null,
            hasMore: false,
          },
        })
      }
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-10-25T00:00:00Z', sponsored: [], editorial: [] } })
      }
      return Promise.reject(new Error(`unexpected: ${url}`))
    })
  })

  afterEach(() => {
    clearStorePageCache()
  })

  it('renders BackToTop button inside StorePage', async () => {
    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    await screen.findByTestId('back-to-top-button')
    expect(screen.getByTestId('back-to-top-button')).toBeInTheDocument()
  })
})

describe('StorePage list options', () => {
  it('forwards filter and sort toggles to the server and keeps its order', async () => {
    const cheap = makeProduct(301, '低价商品')
    const pricey = makeProduct(302, '高价商品')
    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-10-25T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products') {
        // Deliberately not price-ordered: the page must render what the server returned.
        const items = config?.params?.sort ? [pricey, cheap] : [cheap, pricey]
        return Promise.resolve({ data: { items, nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected api.get url: ${url}`)
    })
    loginMemberForTest()

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )
    await screen.findByTestId('store-product-card-301', {}, { timeout: 3000 })

    fireEvent.click(screen.getByTestId('store-filter-affordable'))
    fireEvent.click(screen.getByTestId('store-sort-select'))
    fireEvent.click(screen.getByRole('option', { name: '积分从低到高' }))

    // On tablet/desktop chips keep the existing horizontal strip (contents on wide screens),
    // while StoreSortMenu stays pinned outside so its dropdown menu is never clipped.
    const chipsContainer = screen.getByTestId('storefront-filter-chips')
    const sortTrigger = screen.getByTestId('store-sort-select')
    expect(chipsContainer.contains(screen.getByTestId('store-filter-instock'))).toBe(true)
    expect(chipsContainer.contains(screen.getByTestId('store-filter-instant'))).toBe(true)
    expect(chipsContainer.contains(screen.getByTestId('store-filter-affordable'))).toBe(true)
    expect(chipsContainer.contains(sortTrigger)).toBe(false)
    expect(
      resizeObserveCalls.some(
        (call) => call.target.contains(chipsContainer) && call.options?.box === 'border-box',
      ),
    ).toBe(true)

    await waitFor(() => {
      const productCalls = apiGet.mock.calls.filter(([url]) => url === '/products')
      expect(productCalls.at(-1)?.[1]?.params).toMatchObject({ affordable: true, sort: 'price_asc' })
    })
    for (const [url, config] of apiGet.mock.calls) {
      if (url === '/products') expect(config?.params).not.toHaveProperty('maxPrice')
    }
    await waitFor(() => {
      const cards = screen.getAllByTestId(/^store-product-card-/).map((el) => el.dataset.testid)
      expect(cards).toEqual(['store-product-card-302', 'store-product-card-301'])
    })
    expect(apiGet.mock.calls.filter(([url]) => url === '/storefront/candidates')).toHaveLength(1)
  })

  it('forwards sellerScope filter selection (platform / partner / merchant) and resets to all', async () => {
    const platformProduct = {
      ...makeProduct(351, '平台自营商品'),
      merchant: null,
      merchandising: { hot: null, platformOwned: true, platformPick: null, merchantPartner: null },
    }
    const partnerProduct = {
      ...makeProduct(352, '合作旗舰商品'),
      merchant: { id: 10, name: '合作商家' },
      merchandising: {
        hot: null,
        platformOwned: false,
        platformPick: null,
        merchantPartner: { label: '平台合作伙伴' as const, validUntil: '2099-12-31T23:59:59.000Z' },
      },
    }
    const merchantProduct = {
      ...makeProduct(353, '普通商家商品'),
      merchant: { id: 12, name: '普通小店' },
      merchandising: { hot: null, platformOwned: false, platformPick: null, merchantPartner: null },
    }
    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-10-25T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products') {
        if (config?.params?.sellerScope === 'platform') {
          return Promise.resolve({ data: { items: [platformProduct], nextCursor: null, hasMore: false } })
        }
        if (config?.params?.sellerScope === 'partner') {
          return Promise.resolve({ data: { items: [partnerProduct], nextCursor: null, hasMore: false } })
        }
        if (config?.params?.sellerScope === 'merchant') {
          return Promise.resolve({ data: { items: [merchantProduct], nextCursor: null, hasMore: false } })
        }
        return Promise.resolve({ data: { items: [GUEST_PRODUCT], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected api.get url: ${url}`)
    })

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    await screen.findByTestId('store-product-card-201', {}, { timeout: 3000 })

    fireEvent.click(screen.getByTestId('store-filter-seller-platform'))
    await screen.findByTestId('store-product-card-351', {}, { timeout: 3000 })
    expect(apiGet.mock.calls.filter(([url]) => url === '/products').at(-1)?.[1]?.params).toMatchObject({ sellerScope: 'platform' })

    fireEvent.click(screen.getByTestId('store-filter-seller-partner'))
    await screen.findByTestId('store-product-card-352', {}, { timeout: 3000 })
    expect(screen.getByTestId('merch-partner-mark')).toBeInTheDocument()
    expect(apiGet.mock.calls.filter(([url]) => url === '/products').at(-1)?.[1]?.params).toMatchObject({ sellerScope: 'partner' })

    fireEvent.click(screen.getByTestId('store-filter-seller-merchant'))
    await screen.findByTestId('store-product-card-353', {}, { timeout: 3000 })
    expect(apiGet.mock.calls.filter(([url]) => url === '/products').at(-1)?.[1]?.params).toMatchObject({ sellerScope: 'merchant' })

    fireEvent.click(screen.getByTestId('store-filter-seller-all'))
    await screen.findByTestId('store-product-card-201', {}, { timeout: 3000 })
    expect(apiGet.mock.calls.filter(([url]) => url === '/products').at(-1)?.[1]?.params).not.toHaveProperty('sellerScope')
  })

  it('revalidates cached partner list on remount instead of keeping stale/expired partner items', async () => {
    const activePartnerProduct = {
      ...makeProduct(401, '合作旗舰节点'),
      merchant: { id: 10, name: '星云科技' },
      merchandising: {
        hot: null,
        platformOwned: false,
        platformPick: null,
        merchantPartner: { label: '平台合作伙伴' as const, validUntil: '2099-12-31T23:59:59.000Z' },
      },
    }
    const revokedPartnerProduct = {
      ...makeProduct(402, '即将撤销合作商品'),
      merchant: { id: 11, name: '旧合作店' },
      merchandising: {
        hot: null,
        platformOwned: false,
        platformPick: null,
        merchantPartner: { label: '平台合作伙伴' as const, validUntil: '2099-12-31T23:59:59.000Z' },
      },
    }

    let partnerFetchCount = 0
    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-10-25T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products') {
        if (config?.params?.sellerScope === 'partner') {
          partnerFetchCount += 1
          return Promise.resolve({
            data: {
              items: partnerFetchCount === 1
                ? [activePartnerProduct, revokedPartnerProduct]
                : [activePartnerProduct],
              nextCursor: null,
              hasMore: false,
            },
          })
        }
        return Promise.resolve({ data: { items: [GUEST_PRODUCT], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected api.get url: ${url}`)
    })

    const first = render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )
    await screen.findByTestId('store-product-card-201', {}, { timeout: 3000 })
    fireEvent.click(screen.getByTestId('store-filter-seller-partner'))
    await screen.findByTestId('store-product-card-402', {}, { timeout: 3000 })
    first.unmount()

    // Simulate returning from product detail: cached partner scope stays selected,
    // and live revalidation runs immediately to drop the revoked partner product.
    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )
    expect(screen.getByTestId('store-filter-seller-partner')).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => {
      expect(partnerFetchCount).toBe(2)
      expect(screen.queryByTestId('store-product-card-402')).not.toBeInTheDocument()
      expect(screen.getByTestId('store-product-card-401')).toBeInTheDocument()
    })
  })
})

describe('StorePage error states and retry', () => {
  it('shows retryable ErrorState instead of empty state when initial load fails', async () => {
    let attempts = 0
    apiGet.mockImplementation((url: string) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-10-25T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products') {
        attempts += 1
        if (attempts === 1) return Promise.reject(new Error('network down'))
        return Promise.resolve({ data: { items: [GUEST_PRODUCT], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected api.get url: ${url}`)
    })

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    await screen.findByTestId('store-load-error', {}, { timeout: 3000 })
    expect(screen.getByText('商品加载失败')).toBeInTheDocument()
    expect(screen.queryByText('暂无商品')).not.toBeInTheDocument()
    expect(useAppStore.getState().toasts).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await screen.findByTestId('store-product-card-201', {}, { timeout: 3000 })
    expect(screen.queryByTestId('store-load-error')).not.toBeInTheDocument()
  })

  it('preserves loaded products and provides inline retry when appending next page fails', async () => {
    const page2Product = makeProduct(202, '第二页商品')
    let failPage2 = true
    apiGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/storefront/candidates') {
        return Promise.resolve({ data: { version: 1, generatedAt: '2026-10-25T00:00:00Z', sponsored: [], editorial: [] } })
      }
      if (url === '/products') {
        if (!config?.params?.cursor) {
          return Promise.resolve({ data: { items: [GUEST_PRODUCT], nextCursor: 'cursor-2', hasMore: true } })
        }
        if (failPage2) return Promise.reject(new Error('timeout'))
        return Promise.resolve({ data: { items: [page2Product], nextCursor: null, hasMore: false } })
      }
      throw new Error(`unexpected api.get url: ${url}`)
    })

    render(
      <MemoryRouter>
        <StorePage />
      </MemoryRouter>,
    )

    await screen.findByTestId('store-product-card-201', {}, { timeout: 3000 })
    if (!screen.queryByTestId('store-load-more-error')) {
      fireEvent.click(screen.getByTestId('store-load-more'))
    }

    await screen.findByTestId('store-load-more-error', {}, { timeout: 3000 })
    expect(screen.getByTestId('store-product-card-201')).toBeInTheDocument()
    expect(screen.getByTestId('store-load-more')).toHaveTextContent('重试加载更多')

    failPage2 = false
    fireEvent.click(screen.getByTestId('store-load-more'))
    await screen.findByTestId('store-product-card-202', {}, { timeout: 3000 })
    expect(screen.queryByTestId('store-load-more-error')).not.toBeInTheDocument()
  })
})

describe('StorePage mobile quick filters', () => {
  beforeEach(() => {
    vi.spyOn(window, 'matchMedia').mockImplementation(query => ({
      media: query, matches: query === MOBILE_MEDIA_QUERY, onchange: null,
      addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(),
      removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    }))
    mockListByAudience()
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('keeps stock, affordability and sorting directly accessible while combining and resetting secondary options', async () => {
    loginMemberForTest()
    useAppStore.setState({ storeQuery: '会员' })
    render(<MemoryRouter><StorePage /></MemoryRouter>)
    const toolbar = await screen.findByTestId('storefront-filter-toolbar')
    const params = () => apiGet.mock.calls.filter(([url]) => url === '/products').at(-1)?.[1]?.params
    expect(Array.from(toolbar.querySelectorAll('button'), btn => btn.textContent)).toEqual(['有货', '可兑', '筛选', '排序'])
    expect(screen.queryByTestId('store-filter-seller-all')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('store-filter-instock'))
    fireEvent.click(screen.getByTestId('store-filter-affordable'))
    fireEvent.click(screen.getByTestId('store-sort-select'))
    expect(screen.getAllByRole('option')).toHaveLength(5)
    fireEvent.click(screen.getByRole('option', { name: '好评优先' }))
    fireEvent.click(screen.getByTestId('store-filter-more'))
    expect(screen.getByRole('dialog')).toHaveAccessibleName('筛选商品')
    for (const key of ['all', 'platform', 'partner', 'merchant']) {
      expect(screen.getByTestId('store-filter-seller-' + key)).toBeInTheDocument()
    }
    fireEvent.click(screen.getByTestId('store-filter-seller-platform'))
    fireEvent.click(screen.getByTestId('store-filter-instant'))
    fireEvent.click(screen.getByRole('button', { name: '完成' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(params()).toMatchObject({
      q: '会员', sellerScope: 'platform', inStock: true, affordable: true, instant: true, sort: 'rating_desc',
    }))
    expect(screen.getByTestId('store-filter-more')).toHaveAccessibleName('筛选，已选 2 项')
    fireEvent.click(screen.getByTestId('store-filter-more'))
    fireEvent.click(screen.getByRole('button', { name: '重置工具栏筛选' }))
    await waitFor(() => expect(params()).toMatchObject({ q: '会员' }))
    await waitFor(() => {
      for (const key of ['sellerScope', 'inStock', 'affordable', 'instant', 'sort']) {
        expect(params()).not.toHaveProperty(key)
      }
    })
    expect(screen.getByRole('textbox', { name: '搜索商品' })).toHaveValue('会员')
  })

  it('does not expose the balance filter to guests', async () => {
    render(<MemoryRouter><StorePage /></MemoryRouter>)
    await screen.findByTestId('store-filter-more')
    expect(screen.queryByTestId('store-filter-affordable')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('store-filter-instock'))
    await waitFor(() => {
      const last = apiGet.mock.calls.filter(([url]) => url === '/products').at(-1)?.[1]?.params
      expect(last).toMatchObject({ inStock: true })
      expect(last).not.toHaveProperty('affordable')
    })
  })
})
