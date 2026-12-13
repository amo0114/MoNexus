// StoreProductCard boundary tests (R10 extraction + Digital Boutique card redesign).
//
// Covers:
//   1. the `onOpen(product)` contract reached straight from the card root;
//   2. availability/stock copy derivation (normal & compact, low-stock 1..5, unlimited, Faka, unavailable, unknown);
//   3. Digital Boutique badge/identity split (平台自营 in body seller row, 平台精选→热卖 on cover, partner mark outside link);
//   4. concise single attribute row (no organic description noise, editorial publicReason, no false "人工交付"),
//      accessible disclosure link names, rating | sales row, and <=2-row price/stock footer.

import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import type { Product } from './types'
import StoreProductCard from './StoreProductCard'

function makeProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: 1,
    name: '网络节点旗舰A',
    description: '节点描述',
    type: '充值卡密',
    icon: '',
    imageUrl: 'https://example.test/1.png',
    price: 100,
    stock: 12,
    sales: 7,
    ...overrides,
  }
}

describe('StoreProductCard', () => {
  it('opens the clicked product through onOpen exactly once', () => {
    const product = makeProduct({ id: 42, name: '目标商品' })
    const onOpen = vi.fn()
    render(<StoreProductCard product={product} onOpen={onOpen} />)

    fireEvent.click(screen.getByTestId('store-product-card-42'))

    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(onOpen).toHaveBeenCalledWith(product)
  })

  const xboard = { remaining: 3, capacityLimit: 10, sellable: true, source: 'xboard' as const }

  it.each([
    ['available local product with normal stock keeps its stock label', { availability: { status: 'available' as const }, stock: 29 }, '库存 29', false],
    ['available local product with low stock 3..5 highlights 仅剩 N 件', { availability: { status: 'available' as const }, stock: 4 }, '仅剩 4 件', false],
    ['available local product with critical stock 1..2 highlights 仅剩 N 件', { availability: { status: 'available' as const }, stock: 2 }, '仅剩 2 件', false],
    ['available unlimited local product uses compact 库存不限', { availability: { status: 'available' as const }, stockMode: 'unlimited' }, '库存不限', false],
    ['available Faka product defers quota to the detail page', { availability: { status: 'available' as const }, fakaCapacity: xboard }, '查看套餐', false],
    ['unavailable product, even with a positive representative quota', { availability: { status: 'unavailable' as const }, fakaCapacity: xboard }, '暂不可售', true],
    ['unknown capacity is neither sold out nor a number', { availability: { status: 'unknown' as const }, stock: 0, fakaCapacity: { ...xboard, source: 'unavailable' as const, remaining: null } }, '状态待确认', false],
  ])('%s', (_label, overrides, text, greyed) => {
    const onOpen = vi.fn()
    const { container } = render(<StoreProductCard product={makeProduct({ id: 20, ...overrides })} onOpen={onOpen} />)
    expect(screen.getByTestId('store-stock-20').textContent).toBe(text)
    const image = screen.getByTestId('store-product-image-20')
    // Unavailable greyscale/dimming stays on the cover media so mandatory disclosures, copy, and focus rings keep full contrast.
    expect(container.firstChild).not.toHaveClass('opacity-60')
    if (greyed) {
      expect(container.firstChild).toHaveAttribute('data-sold-out', 'true')
      expect(image).toHaveClass('opacity-60', 'grayscale')
    } else {
      expect(container.firstChild).not.toHaveAttribute('data-sold-out')
      expect(image).not.toHaveClass('opacity-60')
    }
    fireEvent.click(screen.getByTestId('store-product-card-20'))
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('falls back to legacy stock/Faka fields only when availability is absent', () => {
    render(
      <StoreProductCard
        product={makeProduct({ id: 21, fakaCapacity: { remaining: 5, capacityLimit: 10, sellable: false, source: 'xboard' } })}
        onOpen={vi.fn()}
      />,
    )
    expect(screen.getByTestId('store-stock-21').textContent).toBe('暂不可售')
  })

  it('renders a real link without nesting the partner button when href is given', () => {
    render(
      <MemoryRouter>
        <StoreProductCard
          product={makeProduct({
            id: 12,
            name: '推荐商品',
            merchandising: {
              hot: null,
              platformOwned: false,
              platformPick: null,
              merchantPartner: { label: '平台合作伙伴', validUntil: '2999-01-01T00:00:00.000Z' },
            },
          })}
          href="/product/12"
          sellerLabel="同店"
        />
      </MemoryRouter>,
    )

    const link = screen.getByRole('link', { name: '推荐商品' })
    expect(link).toHaveAttribute('href', '/product/12')
    const partner = screen.getByRole('button', { name: /平台合作伙伴/ })
    expect(link.contains(partner)).toBe(false)
    expect(partner.closest('a')).toBeNull()
    const sellerRow = screen.getByTestId('store-seller-identity-12')
    expect(sellerRow).toHaveTextContent('同店')
    expect(sellerRow).toHaveTextContent('平台合作伙伴')
    expect(sellerRow).not.toHaveClass('hidden')
    // Only the interactive partner mark sits above the stretched card link; plain row text/space stays clickable.
    expect(sellerRow).not.toHaveClass('z-30')
    expect(screen.getByTestId('merch-partner-mark')).toHaveClass('z-30')
  })

  it('compact cards keep the real link, .store-card-chip, and availability text while dropping seller row and rating', () => {
    const { container } = render(
      <MemoryRouter>
        <StoreProductCard
          product={makeProduct({ id: 30, name: '店内商品', type: '充值卡密', merchant: { id: 5, name: '某店' }, availability: { status: 'unknown' } })}
          href="/product/30"
          compact
        />
      </MemoryRouter>,
    )
    expect(screen.getByRole('link', { name: '店内商品' })).toHaveAttribute('href', '/product/30')
    expect(screen.getByTestId('store-stock-30').textContent).toBe('状态待确认')
    const categoryChip = screen.getByText('充值卡密')
    expect(categoryChip).toHaveClass('store-card-chip')
    expect(categoryChip.getAttribute('style')).toBeNull()
    expect(screen.queryByText('某店')).toBeNull()
    expect(screen.queryByText('暂无评价')).toBeNull()
    expect(screen.queryByText('节点描述')).toBeNull()
    expect(container.firstChild).toHaveClass('h-full')
    expect(container.firstChild).not.toHaveClass('h-[316px]')
  })

  it('transitions data-seller-tier from partner to merchant and hides partner mark upon expiry', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-12T00:00:00.000Z'))

    render(
      <MemoryRouter>
        <StoreProductCard
          product={makeProduct({
            id: 77,
            name: '即将到期的合作商品',
            merchant: { id: 8, name: '合作商铺' },
            merchandising: {
              hot: null,
              platformOwned: false,
              platformPick: null,
              merchantPartner: { label: '平台合作伙伴', validUntil: '2026-12-12T00:00:02.000Z' },
            },
          })}
          href="/product/77"
        />
      </MemoryRouter>,
    )

    const card = screen.getByTestId('store-product-card-77')
    expect(card).toHaveAttribute('data-seller-tier', 'partner')
    expect(screen.getByTestId('merch-partner-mark')).toBeInTheDocument()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
    })

    expect(card).toHaveAttribute('data-seller-tier', 'merchant')
    expect(screen.queryByTestId('merch-partner-mark')).not.toBeInTheDocument()
  })

  it('splits seller identity and cover badges: 平台自营 in body, 平台精选→热卖 on cover, without duplicating 平台直供', () => {
    const { rerender } = render(
      <StoreProductCard
        product={makeProduct({ id: 31, type: '充值卡密', merchant: { id: 9, name: '星光小店' } })}
        onOpen={vi.fn()}
      />,
    )

    expect(screen.getByTestId('store-product-card-31')).toHaveAttribute('data-seller-tier', 'merchant')
    expect(screen.getByTestId('store-seller-identity-31')).toHaveTextContent('星光小店')

    rerender(
      <StoreProductCard
        product={makeProduct({
          id: 31,
          type: '充值卡密',
          merchandising: {
            hot: { label: '热卖' },
            platformOwned: true,
            platformPick: { label: '平台精选', publicReason: null },
            merchantPartner: null,
          },
        })}
        onOpen={vi.fn()}
      />,
    )
    const card = screen.getByTestId('store-product-card-31')
    expect(card).toHaveAttribute('data-seller-tier', 'platform')
    expect(within(card).getAllByText('平台自营')).toHaveLength(1)
    expect(card.textContent).not.toContain('平台直供')

    const sellerRow = screen.getByTestId('store-seller-identity-31')
    expect(sellerRow).toHaveTextContent('平台自营')
    expect(sellerRow.textContent).not.toContain('热卖')
    expect(sellerRow.textContent).not.toContain('平台精选')

    const coverBadgeStrip = within(card).getByRole('list', { name: '商品标识' })
    expect(within(coverBadgeStrip).getAllByRole('listitem').map((li) => li.getAttribute('data-badge'))).toEqual([
      'platform_pick',
      'hot',
    ])
  })

  it('renders Digital Boutique concise attribute row without noisy organic description or false 人工交付', () => {
    const { rerender } = render(
      <StoreProductCard
        product={makeProduct({
          id: 88,
          name: '多规格专线节点',
          description: '全球低延迟专线，支持多端订阅管理',
          price: 1000,
          instantDelivery: false,
          offerCount: 6,
          hasPriceRange: true,
          highlights: ['独立节点', '低延迟'],
          ratingAvg: 4.9,
          ratingCount: 18,
          sales: 128,
          merchandising: { hot: { label: '热卖' }, platformOwned: true, platformPick: null, merchantPartner: null },
        })}
        onOpen={vi.fn()}
      />,
    )

    const card = screen.getByTestId('store-product-card-88')
    // Organic cards omit truncated body descriptions so the cover & price lead visually.
    expect(screen.queryByTestId('store-product-description-88')).not.toBeInTheDocument()

    const attrs = screen.getByTestId('store-product-meta-chips-88')
    // Must not falsely label instantDelivery=false as 人工交付 (mixed offers also serialize false).
    expect(attrs.textContent).not.toContain('人工交付')
    expect(attrs).toHaveTextContent('6 款规格')
    expect(attrs.children).toHaveLength(1)

    expect(card).toHaveTextContent('4.9')
    expect(card).toHaveTextContent('已售 128')
    expect(card).toHaveTextContent('1,000')
    expect(card).toHaveTextContent('积分起')

    // Instant-delivery single-offer low-stock product without ratings shows 自动秒发, 暂无评价, and single urgent 仅剩 4 件 pill in footer.
    rerender(
      <StoreProductCard
        product={makeProduct({
          id: 88,
          name: '秒发点卡',
          description: '下单自动发码',
          type: '电子卡密',
          price: 30,
          stock: 4,
          sales: 1,
          instantDelivery: true,
          offerCount: 1,
          hasPriceRange: false,
          availability: { status: 'available' },
        })}
        onOpen={vi.fn()}
      />,
    )
    expect(screen.getByTestId('store-instant-badge-88')).toHaveTextContent('自动秒发')
    expect(screen.getByTestId('store-stock-88')).toHaveTextContent('仅剩 4 件')
    expect(screen.getByTestId('store-stock-88')).toHaveAttribute('data-stock-urgency', 'low')
    expect(screen.getByTestId('store-product-meta-chips-88').textContent).not.toContain('仅剩')
    expect(card).toHaveTextContent('暂无评价')
    expect(card.textContent).not.toContain('积分起')
  })

  it('falls back to category or first highlight cleanly, and shows editorial publicReason on editorial cards', () => {
    const { rerender } = render(
      <StoreProductCard
        product={makeProduct({
          id: 91,
          name: '团队特权月卡',
          description: '',
          type: '团队特权',
          highlights: ['30 天', '团队共享'],
          price: 320,
          stock: 10,
          sales: 86,
        })}
        onOpen={vi.fn()}
      />,
    )

    expect(screen.getByTestId('store-product-meta-chips-91')).toHaveTextContent('团队特权')

    rerender(
      <StoreProductCard
        product={makeProduct({
          id: 91,
          name: '编辑精选节点',
          type: '网络节点',
          price: 320,
          stock: 10,
          sales: 86,
        })}
        disclosure={{ kind: 'editorial', label: '精选', publicReason: '本周编辑推荐低延迟专线' }}
        onOpen={vi.fn()}
      />,
    )

    expect(screen.getByTestId('store-product-description-91')).toHaveTextContent('本周编辑推荐低延迟专线')
  })

  it('compact cards keep the partner mark outside the link and hide it on live expiry while hiding shop name', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-12T00:00:00.000Z'))

    render(
      <MemoryRouter>
        <StoreProductCard
          product={makeProduct({
            id: 92,
            name: '店铺合作商品',
            merchant: { id: 12, name: '同店名不重复展示' },
            merchandising: {
              hot: null,
              platformOwned: false,
              platformPick: null,
              merchantPartner: { label: '平台合作伙伴', validUntil: '2026-12-12T00:00:02.000Z' },
            },
          })}
          href="/product/92"
          compact
        />
      </MemoryRouter>,
    )

    const card = screen.getByTestId('store-product-card-92')
    const link = screen.getByRole('link', { name: '店铺合作商品' })
    const partner = screen.getByRole('button', { name: /平台合作伙伴/ })
    expect(card).toHaveAttribute('data-seller-tier', 'partner')
    expect(link.contains(partner)).toBe(false)
    expect(partner.closest('a')).toBeNull()
    expect(screen.queryByText('同店名不重复展示')).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
    })

    expect(card).toHaveAttribute('data-seller-tier', 'merchant')
    expect(screen.queryByTestId('merch-partner-mark')).not.toBeInTheDocument()
  })

  it('truncates long fallback highlight cleanly without overflowing the single attribute row', () => {
    render(
      <StoreProductCard
        product={makeProduct({
          id: 93,
          name: '长亮点测试商品',
          description: '简短描述',
          type: '',
          highlights: ['这是一段特别长的二十四个字商家自定义商品核心卖点亮点'],
        })}
        onOpen={vi.fn()}
      />,
    )

    const attrs = screen.getByTestId('store-product-meta-chips-93')
    expect(attrs.children).toHaveLength(1)
    expect(attrs.children[0]).toHaveClass('min-w-0', 'truncate')
    expect(attrs).toHaveTextContent('这是一段特别长的二十四个字商家自定义商品核心卖点亮点')
  })

  it('keeps both fixed decision tags untruncated when instantDelivery and multi-offer appear together', () => {
    render(
      <StoreProductCard
        product={makeProduct({
          id: 94,
          name: '秒发多规格商品',
          description: '支持自动秒发',
          instantDelivery: true,
          offerCount: 3,
        })}
        onOpen={vi.fn()}
      />,
    )

    const chips = screen.getByTestId('store-product-meta-chips-94')
    expect(chips.children).toHaveLength(2)
    expect(chips.children[0]).toHaveClass('shrink-0', 'whitespace-nowrap')
    expect(chips.children[1]).toHaveClass('shrink-0', 'whitespace-nowrap')
    expect(chips).toHaveTextContent('自动秒发')
    expect(chips).toHaveTextContent('3 款规格')
  })

  it('exposes disclosure on the stretched link accessible name and shares one top overlay container with cover badges', () => {
    render(
      <MemoryRouter>
        <StoreProductCard
          product={makeProduct({
            id: 95,
            name: '组合披露商品',
            price: 19999,
            originalPrice: 29999,
            hasPriceRange: true,
            stock: 2,
            availability: { status: 'available' },
            merchandising: {
              platformOwned: true,
              platformPick: { label: '平台精选', publicReason: null },
              hot: { label: '热卖' },
              merchantPartner: null,
            },
          })}
          href="/product/95"
          disclosure={{ kind: 'sponsored', label: '推广' }}
        />
      </MemoryRouter>,
    )

    const link = screen.getByRole('link', { name: '推广，组合披露商品' })
    expect(link).toHaveAttribute('href', '/product/95')
    expect(link).toHaveClass('store-card-link')

    const disclosure = screen.getByTestId('store-disclosure-95')
    const badgeList = screen.getByRole('list', { name: '商品标识' })
    expect(disclosure.parentElement).toBe(badgeList.parentElement)
    expect(disclosure).toHaveClass('shrink-0')
    expect(badgeList).toHaveClass('flex-1', 'min-w-0')
  })

  it('scales valid 10-digit API prices adaptively without truncating any digits and hides ultra-long originalPrice on narrow mobile', () => {
    render(
      <StoreProductCard
        product={makeProduct({
          id: 96,
          name: '超高价边界测试商品',
          price: 1_999_999_999,
          originalPrice: 2_000_000_000,
          hasPriceRange: true,
          stock: 1,
          availability: { status: 'available' },
        })}
        onOpen={vi.fn()}
      />,
    )

    const priceBlock = screen.getByTestId('store-price-96')
    expect(priceBlock).toHaveTextContent('1,999,999,999积分起')
    expect(priceBlock.querySelector('.truncate')).toBeNull()

    const origPrice = screen.getByTestId('store-original-price-96')
    expect(origPrice).toHaveTextContent('2,000,000,000')
    expect(origPrice).not.toHaveClass('truncate')
    expect(origPrice).toHaveClass('hidden', 'md:inline')
  })

  it('groups short originalPrice beside current price in a non-wrapping price group and hides it below 360px', () => {
    render(
      <StoreProductCard
        product={makeProduct({
          id: 97,
          name: '常规折扣商品',
          price: 520,
          originalPrice: 640,
          stock: 29,
          availability: { status: 'available' },
        })}
        onOpen={vi.fn()}
      />,
    )

    const priceBlock = screen.getByTestId('store-price-97')
    const origPrice = screen.getByTestId('store-original-price-97')
    const stockBlock = screen.getByTestId('store-stock-97')

    expect(origPrice.parentElement).toBe(priceBlock.parentElement)
    expect(priceBlock.parentElement).toHaveClass('flex-nowrap')
    expect(origPrice).toHaveClass('max-[359px]:hidden')
    expect(stockBlock.parentElement).not.toBe(origPrice.parentElement)
    expect(stockBlock).toHaveClass('ml-auto')
  })

  it('hides originalPrice on mobile when price with range is long enough to risk 3-row overflow', () => {
    render(
      <StoreProductCard
        product={makeProduct({
          id: 98,
          name: '长价带起字商品',
          price: 99_998,
          originalPrice: 99_999,
          hasPriceRange: true,
          stock: 1,
          availability: { status: 'available' },
        })}
        onOpen={vi.fn()}
      />,
    )

    const origPrice = screen.getByTestId('store-original-price-98')
    expect(origPrice).toHaveClass('hidden', 'md:inline')
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})
