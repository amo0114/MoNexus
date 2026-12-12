/**
 * StorePage — sellerScope filtering, empty-page append recovery, live scope
 * revalidation, and guest empty/reset behaviour.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { AuthUser } from '../types/merchant'
import { beginPendingAuthSessionCommit } from '../auth/pendingAuthSession'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import { clearStorePageCache } from './storePageCache'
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
  clearStorePageCache()
  useAuthStore.getState().logout()
})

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
