import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { MemoryRouter } from 'react-router-dom'
import { computeCheckoutPointSplit } from '../../lib/pointBuckets'
import ProductDetailMobile from './ProductDetailMobile'
import ProductDetailDesktop from './ProductDetailDesktop'
import type { ProductDetail as Product } from '../../types/product'

const createProductWithOffers = (offerCount = 6): Product => ({
  id: 101,
  name: '超级加速服务 VIP 专线超长名称用于测试截断效果',
  description: '全平台支持，高速低延迟',
  type: '网络服务',
  icon: 'zap',
  imageUrl: '',
  price: 100,
  stock: 50,
  stockMode: 'limited',
  sales: 120,
  merchant: {
    id: 1,
    name: '极速互联官方自营店',
    logoUrl: '',
    ratingAvg: 4.9,
    ratingCount: 88,
    productCount: 12,
  },
  offers: Array.from({ length: offerCount }, (_, idx) => ({
    id: 1001 + idx,
    name: `套餐 ${String.fromCharCode(65 + idx)} - 30天${idx === 4 ? '（特别尊享版超长规格说明文字）' : ''}`,
    price: (idx + 1) * 50,
    originalPrice: (idx + 1) * 60,
    status: idx === 2 ? 'sold_out' : 'active',
    deliveryMode: idx % 2 === 0 ? 'instant_inventory' : 'manual_service',
    stockMode: 'limited',
    stock: idx === 2 ? 0 : 20,
    sales: 10 * (idx + 1),
    validityDays: (idx + 1) * 30,
  })),
})

describe('ProductDetailPhase3 - Mobile SKU Drawer and Bottom Bar', () => {
  it('renders mobile bottom bar with active offer name, price, shortfall and change button', () => {
    const product = createProductWithOffers(3)
    const onSelectOffer = vi.fn()
    const onRedeem = vi.fn()

    render(
      <MemoryRouter>
        <ProductDetailMobile
          onOpenSupport={vi.fn()}
          product={product}
          gallery={<div data-testid="mock-gallery">Gallery</div>}
          share={<button>Share</button>}
          reviews={<div>Reviews</div>}
          template={null}
          activeOffer={product.offers![0]}
          selectedOfferId={product.offers![0].id}
          onSelectOffer={onSelectOffer}
          onRedeem={onRedeem}
          redeemLabel="立即兑换"
          purchaseDisabled={false}
          stockLabel="20"
          stockTitle="库存"
          shortfall={30}
        />
      </MemoryRouter>
    )

    const buyBar = screen.getByTestId('mobile-buy-bar')
    expect(buyBar).toBeInTheDocument()

    // Active offer name displayed in bottom bar
    expect(buyBar.querySelector('.pm-bottom-offer-name')).toHaveTextContent('套餐 A - 30天')
    // Price displayed in bottom bar
    expect(buyBar.querySelector('.pm-bottom-price .odometer')).toHaveAttribute('aria-label', '50 积分')
    // Shortfall shown once, in the bar
    expect(within(buyBar).getByTestId('product-points-shortfall')).toHaveTextContent('还差 30 积分')
    // Change button displayed since offers.length > 1
    const changeBtn = screen.getByRole('button', { name: '更换套餐' })
    expect(changeBtn).toBeInTheDocument()
  })

  it.each([
    { checkinBalance: 0, checkinCapBps: 2000, generalBalance: 50 },
    { checkinBalance: 100, checkinCapBps: 0, generalBalance: 35 },
    { checkinBalance: 100, checkinCapBps: 199, generalBalance: 50 },
  ])('labels a zero deduction as an estimate in both mobile surfaces: %o', (balances) => {
    const product = createProductWithOffers(2)
    const offer = product.offers![0]
    const split = computeCheckoutPointSplit({ price: offer.price, ...balances })
    render(
      <MemoryRouter>
        <ProductDetailMobile
          onOpenSupport={vi.fn()}
          product={product} activeOffer={offer} selectedOfferId={offer.id}
          gallery={null} share={null} reviews={null} template={null}
          onSelectOffer={vi.fn()} onRedeem={vi.fn()} redeemLabel={split.sufficient ? '立即兑换' : '余额不足，去充值'}
          purchaseDisabled={false} stockLabel="20" stockTitle="库存"
          pointSplit={split} shortfall={split.generalShortfall}
        />
      </MemoryRouter>,
    )
    const bar = screen.getByTestId('mobile-buy-bar')
    fireEvent.click(screen.getByRole('button', { name: '更换套餐' }))
    for (const surface of [bar, screen.getByRole('dialog')]) {
      expect(surface).toHaveTextContent('预计抵 0 纽粒，需 50 通用积分')
      if (balances.generalBalance < 50) expect(surface).toHaveTextContent('还差 15 通用积分')
      else expect(surface).not.toHaveTextContent('还差')
    }
  })

  it('hides the bar estimate when showing recent order while retaining the sheet estimate', () => {
    const product = createProductWithOffers(2)
    const offer = product.offers![0]
    const split = computeCheckoutPointSplit({ price: offer.price, generalBalance: 30, checkinBalance: 10, checkinCapBps: 2000 })
    const onViewRecentOrder = vi.fn()
    render(
      <MemoryRouter>
        <ProductDetailMobile
          onOpenSupport={vi.fn()}
          product={product} activeOffer={offer} selectedOfferId={offer.id}
          gallery={null} share={null} reviews={null} template={null}
          onSelectOffer={vi.fn()} onRedeem={vi.fn()} onViewRecentOrder={onViewRecentOrder}
          redeemLabel="余额不足，去充值" purchaseDisabled={false}
          stockLabel="20" stockTitle="库存"
          pointSplit={split} shortfall={split.generalShortfall}
        />
      </MemoryRouter>,
    )
    const bar = screen.getByTestId('mobile-buy-bar')
    expect(screen.getByTestId('product-mobile')).not.toHaveClass('pm-with-point-summary')
    expect(bar).not.toHaveTextContent('预计抵')
    expect(bar).not.toHaveTextContent('还差')
    expect(screen.getByTestId('mobile-buy-bar-cta')).toHaveTextContent('查看本次订单')
    fireEvent.click(screen.getByTestId('mobile-buy-bar-cta'))
    expect(onViewRecentOrder).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: '更换套餐' }))
    const sheet = screen.getByRole('dialog')
    expect(sheet).toHaveTextContent('预计抵 10 纽粒，需 40 通用积分')
    expect(sheet).toHaveTextContent('还差 10 通用积分')
  })

  it('hides the legacy bar shortfall when showing recent order while retaining the sheet shortfall', () => {
    const product = createProductWithOffers(2)
    const offer = product.offers![0]
    render(
      <MemoryRouter>
        <ProductDetailMobile
          onOpenSupport={vi.fn()}
          product={product} activeOffer={offer} selectedOfferId={offer.id}
          gallery={null} share={null} reviews={null} template={null}
          onSelectOffer={vi.fn()} onRedeem={vi.fn()} onViewRecentOrder={vi.fn()}
          redeemLabel="余额不足，去充值" purchaseDisabled={false}
          stockLabel="20" stockTitle="库存"
          shortfall={30}
        />
      </MemoryRouter>,
    )
    const bar = screen.getByTestId('mobile-buy-bar')
    expect(bar).not.toHaveTextContent('还差')
    expect(screen.getByTestId('mobile-buy-bar-cta')).toHaveTextContent('查看本次订单')
    fireEvent.click(screen.getByRole('button', { name: '更换套餐' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('还差 30 积分')
  })

  it('hides change button when product has only 1 offer', () => {
    const product = createProductWithOffers(1)
    render(
      <MemoryRouter>
        <ProductDetailMobile
          onOpenSupport={vi.fn()}
          product={product}
          gallery={<div>Gallery</div>}
          share={<button>Share</button>}
          reviews={<div>Reviews</div>}
          template={null}
          activeOffer={product.offers![0]}
          selectedOfferId={product.offers![0].id}
          onSelectOffer={vi.fn()}
          onRedeem={vi.fn()}
          redeemLabel="立即兑换"
          purchaseDisabled={false}
          stockLabel="20"
          stockTitle="库存"
          shortfall={0}
        />
      </MemoryRouter>
    )

    expect(screen.queryByRole('button', { name: '更换套餐' })).toBeNull()
  })

  it('opens SKU drawer when clicking change button and allows selecting offers', () => {
    const product = createProductWithOffers(4)
    const onSelectOffer = vi.fn()
    const onRedeem = vi.fn()

    render(
      <MemoryRouter>
        <ProductDetailMobile
          onOpenSupport={vi.fn()}
          product={product}
          gallery={<div>Gallery</div>}
          share={<button>Share</button>}
          reviews={<div>Reviews</div>}
          template={null}
          activeOffer={product.offers![0]}
          selectedOfferId={product.offers![0].id}
          onSelectOffer={onSelectOffer}
          onRedeem={onRedeem}
          redeemLabel="立即兑换"
          purchaseDisabled={false}
          stockLabel="20"
          stockTitle="库存"
          shortfall={50}
        />
      </MemoryRouter>
    )

    // Initially drawer is closed
    expect(screen.queryByTestId('mobile-sku-sheet-list')).toBeNull()

    // Click change button
    const changeBtn = screen.getByRole('button', { name: '更换套餐' })
    fireEvent.click(changeBtn)

    // Drawer is now open
    const sheetList = screen.getByTestId('mobile-sku-sheet-list')
    expect(sheetList).toBeInTheDocument()

    // Offer A is selected
    const optionA = screen.getByTestId('mobile-sku-sheet-option-1001')
    expect(optionA).toHaveAttribute('aria-pressed', 'true')
    expect(optionA).toHaveClass('pm-sku-sheet-item-selected')

    // Offer C is sold out (status: 'sold_out', stock: 0)
    const optionC = screen.getByTestId('mobile-sku-sheet-option-1003')
    expect(optionC).toBeDisabled()
    expect(optionC).toHaveClass('pm-sku-sheet-item-disabled')
    expect(optionC).toHaveTextContent('暂不可售')

    // Click offer B to switch
    const optionB = screen.getByTestId('mobile-sku-sheet-option-1002')
    fireEvent.click(optionB)
    expect(onSelectOffer).toHaveBeenCalledWith(1002)

    // Shortfall shown in drawer footer
    expect(document.querySelector('.pm-sku-sheet-shortfall')).toHaveTextContent('还差 50 积分')

    // Click confirm in drawer
    const confirmBtn = screen.getByRole('button', { name: '立即兑换' })
    fireEvent.click(confirmBtn)
    expect(onRedeem).toHaveBeenCalledTimes(1)
  })
})

describe('ProductDetailPhase3 - Desktop Offers Collapse', () => {
  it('renders all offers without collapse toggle when offers <= 4', () => {
    const product = createProductWithOffers(4)
    render(
      <MemoryRouter>
        <ProductDetailDesktop
          onOpenSupport={vi.fn()}
          product={product}
          gallery={<div>Gallery</div>}
          share={<button>Share</button>}
          reviews={<div>Reviews</div>}
          template={null}
          activeOffer={product.offers![0]}
          selectedOfferId={product.offers![0].id}
          onSelectOffer={vi.fn()}
          onRedeem={vi.fn()}
          redeemLabel="立即兑换"
          purchaseDisabled={false}
          stockLabel="20"
          stockTitle="库存"
          shortfall={0}
        />
      </MemoryRouter>
    )

    const selector = screen.getByTestId('sku-selector')
    expect(selector.children.length).toBe(4)
    expect(screen.queryByTestId('desktop-offers-toggle')).toBeNull()
  })

  it('collapses offers when offers > 4, allowing expand and re-collapse', () => {
    const product = createProductWithOffers(6)
    const onSelectOffer = vi.fn()

    render(
      <MemoryRouter>
        <ProductDetailDesktop
          onOpenSupport={vi.fn()}
          product={product}
          gallery={<div>Gallery</div>}
          share={<button>Share</button>}
          reviews={<div>Reviews</div>}
          template={null}
          activeOffer={product.offers![0]}
          selectedOfferId={product.offers![0].id}
          onSelectOffer={onSelectOffer}
          onRedeem={vi.fn()}
          redeemLabel="立即兑换"
          purchaseDisabled={false}
          stockLabel="20"
          stockTitle="库存"
          shortfall={0}
        />
      </MemoryRouter>
    )

    const selector = screen.getByTestId('sku-selector')
    // In collapsed state, exactly 4 offers are rendered
    expect(selector.children.length).toBe(4)

    // Toggle button is present with count
    const toggleBtn = screen.getByTestId('desktop-offers-toggle')
    expect(toggleBtn).toBeInTheDocument()
    expect(toggleBtn).toHaveTextContent('展开更多套餐 (共 6 种可选)')
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'false')

    // Click toggle to expand
    fireEvent.click(toggleBtn)
    expect(selector.children.length).toBe(6)
    expect(toggleBtn).toHaveTextContent('收起部分套餐')
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true')

    // Click toggle to collapse again
    fireEvent.click(toggleBtn)
    expect(selector.children.length).toBe(4)
    expect(toggleBtn).toHaveTextContent('展开更多套餐 (共 6 种可选)')
  })

  it('guarantees currently selected offer is visible in collapsed view even if index >= 4', () => {
    const product = createProductWithOffers(6)
    // Select the 6th offer (index 5, id 1006)
    const selectedOffer = product.offers![5]

    render(
      <MemoryRouter>
        <ProductDetailDesktop
          onOpenSupport={vi.fn()}
          product={product}
          gallery={<div>Gallery</div>}
          share={<button>Share</button>}
          reviews={<div>Reviews</div>}
          template={null}
          activeOffer={selectedOffer}
          selectedOfferId={selectedOffer.id}
          onSelectOffer={vi.fn()}
          onRedeem={vi.fn()}
          redeemLabel="立即兑换"
          purchaseDisabled={false}
          stockLabel="20"
          stockTitle="库存"
          shortfall={0}
        />
      </MemoryRouter>
    )

    // Collapsed: exactly 4 offers rendered
    const selector = screen.getByTestId('sku-selector')
    expect(selector.children.length).toBe(4)

    // The 6th offer (id 1006) must be present in DOM despite being collapsed
    const option1006 = screen.getByTestId('sku-option-1006')
    expect(option1006).toBeInTheDocument()
    expect(option1006).toHaveAttribute('aria-pressed', 'true')
  })

  it('renders fallback when product has no offers', () => {
    const product = createProductWithOffers(0)
    render(
      <MemoryRouter>
        <ProductDetailDesktop
          onOpenSupport={vi.fn()}
          product={product}
          gallery={<div>Gallery</div>}
          share={<button>Share</button>}
          reviews={<div>Reviews</div>}
          template={null}
          activeOffer={undefined}
          selectedOfferId={undefined}
          onSelectOffer={vi.fn()}
          onRedeem={vi.fn()}
          redeemLabel="立即兑换"
          purchaseDisabled={true}
          stockLabel="0"
          stockTitle="库存"
          shortfall={0}
        />
      </MemoryRouter>
    )

    expect(screen.getByText('暂无可售套餐')).toBeInTheDocument()
    expect(screen.queryByTestId('desktop-offers-toggle')).toBeNull()
  })
})

describe('ProductDetailPhase3 - Edge Cases & Modes', () => {
  it('handles sold-out offers by disabling buttons and displaying sold-out indicators', () => {
    const product = createProductWithOffers(2)
    // Make first offer sold out
    product.offers![0].status = 'sold_out'
    product.offers![0].stock = 0

    render(
      <MemoryRouter>
        <ProductDetailMobile
          onOpenSupport={vi.fn()}
          product={product}
          gallery={<div>Gallery</div>}
          share={<button>Share</button>}
          reviews={<div>Reviews</div>}
          template={null}
          activeOffer={product.offers![0]}
          selectedOfferId={product.offers![0].id}
          onSelectOffer={vi.fn()}
          onRedeem={vi.fn()}
          redeemLabel="暂时售罄"
          purchaseDisabled={true}
          stockLabel="0"
          stockTitle="库存"
          shortfall={0}
        />
      </MemoryRouter>
    )

    const buyBarCta = screen.getByTestId('mobile-buy-bar-cta')
    expect(buyBarCta).toBeDisabled()
    expect(buyBarCta).toHaveTextContent('暂时售罄')
  })

  it('deduplicates top favorite button, marks video gallery, and orders overview as title -> price/stock -> meta -> description', () => {
    const product = createProductWithOffers(2)
    product.ratingAvg = 4.8
    product.ratingCount = 36
    product.promoVideo = { assetId: 'vid-1', durationMs: 8000, width: 1280, height: 720, hasAudio: true }

    const { container } = render(
      <MemoryRouter>
        <ProductDetailMobile
          onOpenSupport={vi.fn()}
          product={product}
          gallery={<div data-testid="mock-gallery">Gallery</div>}
          share={<button type="button" data-testid="product-share-button">Share</button>}
          reviews={<div>Reviews</div>}
          template={null}
          activeOffer={product.offers![0]}
          selectedOfferId={product.offers![0].id}
          onSelectOffer={vi.fn()}
          onRedeem={vi.fn()}
          redeemLabel="立即兑换"
          purchaseDisabled={false}
          stockLabel="20"
          stockTitle="库存"
          shortfall={0}
        />
      </MemoryRouter>
    )

    // .pm-gallery exposes data-has-video="true" and omits duplicate favorite heart
    const galleryWrap = container.querySelector('.pm-gallery')!
    expect(galleryWrap).toHaveAttribute('data-has-video', 'true')
    const topTools = container.querySelector('.pm-gallery-tools')!
    expect(within(topTools as HTMLElement).getByRole('button', { name: '返回上一页' })).toBeInTheDocument()
    expect(within(topTools as HTMLElement).getByTestId('product-share-button')).toBeInTheDocument()
    expect(within(topTools as HTMLElement).queryByRole('button', { name: /收藏/ })).toBeNull()
    // Single favorite button lives in bottom purchase bar
    const buyBar = screen.getByTestId('mobile-buy-bar')
    expect(within(buyBar).getByRole('button', { name: /收藏/ })).toBeInTheDocument()

    // Overview DOM order: h1 -> mobile-price -> product-stock -> meta row (badge + rating-summary) -> description
    const heading = container.querySelector('.pm-overview h1')!
    const price = screen.getByTestId('mobile-price')
    const stock = screen.getByTestId('product-stock')
    const rating = screen.getByTestId('rating-summary')
    const description = container.querySelector('.pm-description')!

    expect(heading.compareDocumentPosition(price) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(price.compareDocumentPosition(stock) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(stock.compareDocumentPosition(rating) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(rating.compareDocumentPosition(description) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // Half-width parentheses in compact rating count
    expect(rating).toHaveTextContent('(36 条评价)')
    expect(rating.textContent).not.toContain('（')
  })

})

describe('ProductDetailMobile - Horizontal Tab Switching & Touch Gestures', () => {
  beforeAll(() => {
    window.scrollTo = vi.fn()
  })
  const createTestProduct = (): Product => ({
    id: 102,
    name: '测试商品名称',
    description: '测试商品基础描述信息',
    type: '网络服务',
    icon: 'zap',
    imageUrl: '',
    price: 150,
    stock: 10,
    stockMode: 'limited',
    sales: 80,
    ratingAvg: 4.8,
    ratingCount: 36,
    merchant: {
      id: 1,
      name: '测试商家',
      logoUrl: '',
      ratingAvg: 4.8,
      ratingCount: 36,
      productCount: 5,
    },
    details: {
      usageInstructions: '测试使用说明流程文字',
      purchaseNotes: '测试购买须知注意事项',
      faq: [
        { question: '支持哪些操作系统？', answer: '支持所有主流操作系统。' },
      ],
      afterSalesInstructions: '售后支持说明',
    },
    offers: [
      {
        id: 2001,
        name: '套餐一',
        price: 150,
        status: 'active',
        stock: 10,
        stockMode: 'limited',
      },
    ],
  })

  it('renders tab bar with 4 tabs and initially mounts only details section', () => {
    const product = createTestProduct()
    render(
      <MemoryRouter>
        <ProductDetailMobile
          onOpenSupport={vi.fn()}
          product={product}
          gallery={<div>Gallery</div>}
          share={<button>Share</button>}
          reviews={<div data-testid="test-reviews">用户评价内容组件</div>}
          template={null}
          activeOffer={product.offers![0]}
          selectedOfferId={product.offers![0].id}
          onSelectOffer={vi.fn()}
          onRedeem={vi.fn()}
          redeemLabel="立即兑换"
          purchaseDisabled={false}
          stockLabel="10"
          stockTitle="库存"
          shortfall={0}
        />
      </MemoryRouter>
    )

    const tabNav = screen.getByTestId('product-section-nav')
    expect(tabNav).toBeInTheDocument()

    const tabs = screen.getAllByRole('tab')
    expect(tabs).toHaveLength(4)
    expect(tabs[0]).toHaveTextContent('商品详情')
    expect(tabs[1]).toHaveTextContent('使用说明')
    expect(tabs[2]).toHaveTextContent('常见问题')
    expect(tabs[3]).toHaveTextContent('用户评价')

    // Initial tab: details is active
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true')
    expect(tabs[1]).toHaveAttribute('aria-selected', 'false')

    // Details panel is rendered
    const detailsPanel = screen.getByRole('tabpanel', { name: '商品详情' })
    expect(detailsPanel).toBeInTheDocument()
    expect(detailsPanel.querySelector('h2')).toHaveTextContent('商品介绍')

    // Other panels are NOT rendered (saving DOM depth and vertical scrolling)
    expect(screen.queryByText('测试使用说明流程文字')).not.toBeInTheDocument()
    expect(screen.queryByText('支持哪些操作系统？')).not.toBeInTheDocument()
    expect(screen.queryByTestId('test-reviews')).not.toBeInTheDocument()
  })

  it('switches between tabs upon clicking with directional slide classes', () => {
    const product = createTestProduct()
    render(
      <MemoryRouter>
        <ProductDetailMobile
          onOpenSupport={vi.fn()}
          product={product}
          gallery={<div>Gallery</div>}
          share={<button>Share</button>}
          reviews={<div data-testid="test-reviews">用户评价内容组件</div>}
          template={null}
          activeOffer={product.offers![0]}
          selectedOfferId={product.offers![0].id}
          onSelectOffer={vi.fn()}
          onRedeem={vi.fn()}
          redeemLabel="立即兑换"
          purchaseDisabled={false}
          stockLabel="10"
          stockTitle="库存"
          shortfall={0}
        />
      </MemoryRouter>
    )

    const tabs = screen.getAllByRole('tab')

    // Click "使用说明" (index 0 -> 1 = forward)
    fireEvent.click(tabs[1])
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true')
    expect(tabs[0]).toHaveAttribute('aria-selected', 'false')

    const usagePanel = screen.getByRole('tabpanel', { name: '使用说明' })
    expect(usagePanel).toBeInTheDocument()
    expect(usagePanel).toHaveClass('pm-tab-panel-enter-forward')
    expect(screen.getByText('测试使用说明流程文字')).toBeInTheDocument()
    expect(screen.queryByRole('tabpanel', { name: '商品详情' })).not.toBeInTheDocument()

    // Click "常见问题" (index 1 -> 2 = forward)
    fireEvent.click(tabs[2])
    expect(tabs[2]).toHaveAttribute('aria-selected', 'true')
    const faqPanel = screen.getByRole('tabpanel', { name: '常见问题' })
    expect(faqPanel).toBeInTheDocument()
    expect(screen.getByText('支持哪些操作系统？')).toBeInTheDocument()
    expect(screen.queryByText('测试使用说明流程文字')).not.toBeInTheDocument()

    // Click "商品详情" (index 2 -> 0 = backward)
    fireEvent.click(tabs[0])
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true')
    const backDetailsPanel = screen.getByRole('tabpanel', { name: '商品详情' })
    expect(backDetailsPanel).toBeInTheDocument()
    expect(backDetailsPanel).toHaveClass('pm-tab-panel-enter-backward')
  })

  it('switches to reviews tab when rating summary button is clicked', () => {
    const product = createTestProduct()
    render(
      <MemoryRouter>
        <ProductDetailMobile
          onOpenSupport={vi.fn()}
          product={product}
          gallery={<div>Gallery</div>}
          share={<button>Share</button>}
          reviews={<div data-testid="test-reviews">用户评价内容组件</div>}
          template={null}
          activeOffer={product.offers![0]}
          selectedOfferId={product.offers![0].id}
          onSelectOffer={vi.fn()}
          onRedeem={vi.fn()}
          redeemLabel="立即兑换"
          purchaseDisabled={false}
          stockLabel="10"
          stockTitle="库存"
          shortfall={0}
        />
      </MemoryRouter>
    )

    const ratingBtn = screen.getByTestId('rating-summary')
    fireEvent.click(ratingBtn)

    const reviewsTab = screen.getByRole('tab', { name: '用户评价' })
    expect(reviewsTab).toHaveAttribute('aria-selected', 'true')

    const reviewsPanel = screen.getByRole('tabpanel', { name: '用户评价' })
    expect(reviewsPanel).toBeInTheDocument()
    expect(screen.getByTestId('test-reviews')).toBeInTheDocument()
  })

  it('supports keyboard navigation across tabs (ArrowRight / ArrowLeft / Home / End)', () => {
    const product = createTestProduct()
    render(
      <MemoryRouter>
        <ProductDetailMobile
          onOpenSupport={vi.fn()}
          product={product}
          gallery={<div>Gallery</div>}
          share={<button>Share</button>}
          reviews={<div data-testid="test-reviews">用户评价内容组件</div>}
          template={null}
          activeOffer={product.offers![0]}
          selectedOfferId={product.offers![0].id}
          onSelectOffer={vi.fn()}
          onRedeem={vi.fn()}
          redeemLabel="立即兑换"
          purchaseDisabled={false}
          stockLabel="10"
          stockTitle="库存"
          shortfall={0}
        />
      </MemoryRouter>
    )

    const tabs = screen.getAllByRole('tab')
    tabs[0].focus()

    // Press ArrowRight -> moves to usage (index 1)
    fireEvent.keyDown(tabs[0], { key: 'ArrowRight' })
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true')

    // Press ArrowRight -> moves to faq (index 2)
    fireEvent.keyDown(tabs[1], { key: 'ArrowRight' })
    expect(tabs[2]).toHaveAttribute('aria-selected', 'true')

    // Press ArrowLeft -> moves back to usage (index 1)
    fireEvent.keyDown(tabs[2], { key: 'ArrowLeft' })
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true')

    // Press End -> moves to reviews (index 3)
    fireEvent.keyDown(tabs[1], { key: 'End' })
    expect(tabs[3]).toHaveAttribute('aria-selected', 'true')

    // Press Home -> moves to details (index 0)
    fireEvent.keyDown(tabs[3], { key: 'Home' })
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true')
  })

  it('supports touch swipe left and right between tabs', () => {
    const product = createTestProduct()
    render(
      <MemoryRouter>
        <ProductDetailMobile
          onOpenSupport={vi.fn()}
          product={product}
          gallery={<div>Gallery</div>}
          share={<button>Share</button>}
          reviews={<div data-testid="test-reviews">用户评价内容组件</div>}
          template={null}
          activeOffer={product.offers![0]}
          selectedOfferId={product.offers![0].id}
          onSelectOffer={vi.fn()}
          onRedeem={vi.fn()}
          redeemLabel="立即兑换"
          purchaseDisabled={false}
          stockLabel="10"
          stockTitle="库存"
          shortfall={0}
        />
      </MemoryRouter>
    )

    const tabs = screen.getAllByRole('tab')
    const panelsContainer = document.querySelector('.pm-tab-panels')!
    expect(panelsContainer).toBeInTheDocument()

    // Swipe left (finger moves from x: 200 to x: 100, deltaX = -100) -> advances to usage (index 1)
    fireEvent.touchStart(panelsContainer, {
      touches: [{ clientX: 200, clientY: 100 }],
    })
    fireEvent.touchEnd(panelsContainer, {
      changedTouches: [{ clientX: 100, clientY: 102 }],
    })

    expect(tabs[1]).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel', { name: '使用说明' })).toBeInTheDocument()

    // Swipe right (finger moves from x: 100 to x: 200, deltaX = +100) -> returns to details (index 0)
    fireEvent.touchStart(panelsContainer, {
      touches: [{ clientX: 100, clientY: 100 }],
    })
    fireEvent.touchEnd(panelsContainer, {
      changedTouches: [{ clientX: 200, clientY: 98 }],
    })

    expect(tabs[0]).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel', { name: '商品详情' })).toBeInTheDocument()
  })
})

describe('ProductDetail - Merchant Byline and FAQ Pipeline Hub', () => {
  it('renders merchant byline in desktop purchase panel', () => {
    const product = createProductWithOffers(2)
    render(
      <MemoryRouter>
        <ProductDetailDesktop
          onOpenSupport={vi.fn()}
          product={product}
          gallery={<div>Gallery</div>}
          share={<button>Share</button>}
          reviews={<div>Reviews</div>}
          template={null}
          activeOffer={product.offers![0]}
          selectedOfferId={product.offers![0].id}
          onSelectOffer={vi.fn()}
          onRedeem={vi.fn()}
          redeemLabel="立即兑换"
          purchaseDisabled={false}
          stockLabel="20"
          stockTitle="库存"
          shortfall={0}
        />
      </MemoryRouter>
    )

    const merchantSection = screen.getByRole('region', { name: '商家信息' })
    // No flat legacy merchant score or invented service title.
    expect(merchantSection).toHaveTextContent('极速互联官方自营店')
    expect(merchantSection).not.toHaveTextContent(/商家服务|4\.9|88 条评价/)

    // Contact button
    expect(screen.getByRole('button', { name: '客服与售后指引' })).toBeInTheDocument()
  })

  it('renders fulfillment pipeline, fallback FAQs and real help entry when product has no custom FAQs', () => {
    const product = createProductWithOffers(2)
    product.details = {
      highlights: [],
      usageInstructions: '',
      purchaseNotes: '',
      afterSalesInstructions: '',
      faq: [],
    }

    render(
      <MemoryRouter>
        <ProductDetailDesktop
          onOpenSupport={vi.fn()}
          product={product}
          gallery={<div>Gallery</div>}
          share={<button>Share</button>}
          reviews={<div>Reviews</div>}
          template={null}
          activeOffer={product.offers![0]}
          selectedOfferId={product.offers![0].id}
          onSelectOffer={vi.fn()}
          onRedeem={vi.fn()}
          redeemLabel="立即兑换"
          purchaseDisabled={false}
          stockLabel="20"
          stockTitle="库存"
          shortfall={0}
        />
      </MemoryRouter>
    )

    // Switch to FAQ tab
    const faqTab = screen.getByRole('tab', { name: '常见问题' })
    fireEvent.click(faqTab)

    // Order flow follows the delivery mode (offer 0 is instant), no fake status
    expect(screen.getByText('交易流程')).toBeInTheDocument()
    expect(screen.getByText('交易流程').parentElement?.parentElement).toHaveTextContent('自动发货')
    expect(screen.queryByText('自动直发引擎运行中')).toBeNull()

    // Platform rules stand in for the missing merchant FAQ and say so
    expect(screen.getByText('以下为平台交易规则')).toBeInTheDocument()
    expect(screen.getByText('兑换后在哪里查看交付内容？')).toBeInTheDocument()
    expect(screen.getByText('兑换后可以退款吗？')).toBeInTheDocument()
    expect(screen.queryByText(/存管|担保|全额/)).toBeNull()

    expect(screen.queryByRole('button', { name: '联系在线客服' })).toBeNull()
    expect(screen.getAllByRole('button', { name: '客服与售后指引' })).toHaveLength(1)
  })

  it('shows only the merchant FAQ and manual-service rules for a manual offer', () => {
    const product = createProductWithOffers(2)
    product.details = {
      highlights: [],
      usageInstructions: '',
      purchaseNotes: '',
      afterSalesInstructions: '',
      faq: [{ question: '商家自己的问题', answer: '商家自己的回答' }],
    }

    render(
      <MemoryRouter>
        <ProductDetailDesktop
          onOpenSupport={vi.fn()}
          product={product}
          gallery={<div>Gallery</div>}
          share={<button>Share</button>}
          reviews={<div>Reviews</div>}
          template={null}
          activeOffer={product.offers![1]}
          selectedOfferId={product.offers![1].id}
          onSelectOffer={vi.fn()}
          onRedeem={vi.fn()}
          redeemLabel="立即兑换"
          purchaseDisabled={false}
          stockLabel="20"
          stockTitle="库存"
          shortfall={0}
        />
      </MemoryRouter>
    )

    const assurances = screen.getByTestId('product-assurances')
    expect(assurances).toHaveTextContent('人工交付')
    expect(assurances).toHaveTextContent('确认收货后扣减')
    expect(assurances).not.toHaveTextContent('凭据')

    fireEvent.click(screen.getByRole('tab', { name: '常见问题' }))
    expect(screen.getByText('交易流程').parentElement?.parentElement).toHaveTextContent('商家接单')
    expect(screen.getByText('商家自己的问题')).toBeInTheDocument()
    // A merchant FAQ is never padded with platform answers.
    expect(screen.queryByText('以下为平台交易规则')).toBeNull()
    expect(screen.queryByText('下单后积分什么时候扣？')).toBeNull()
    expect(screen.queryByText('兑换后可以退款吗？')).toBeNull()
  })

  it('shows only projected shop facts inline without stale titles, demo honours or metrics', () => {
    const product = createProductWithOffers(2)
    product.merchant = {
      id: 99,
      name: '星际网络旗舰店',
      logoUrl: 'https://example.com/avatar.png',
      title: '钻石自营旗舰店',
      badges: ['🏆 5年老店', '⚡ 秒级履约', '💎 平台金牌'],
      ratingAvg: 4.95,
      sales: 8848,
      responseTime: '< 2分钟',
    }

    render(
      <MemoryRouter>
        <ProductDetailDesktop
          onOpenSupport={vi.fn()}
          product={product}
          gallery={<div>Gallery</div>}
          share={<button>Share</button>}
          reviews={<div>Reviews</div>}
          template={null}
          activeOffer={product.offers![0]}
          selectedOfferId={product.offers![0].id}
          onSelectOffer={vi.fn()}
          onRedeem={vi.fn()}
          redeemLabel="立即兑换"
          purchaseDisabled={false}
          stockLabel="20"
          stockTitle="库存"
          shortfall={0}
        />
      </MemoryRouter>
    )

    const section = screen.getByRole('region', { name: '商家信息' })
    expect(section).toHaveTextContent('星际网络旗舰店')
    expect(section).not.toHaveTextContent(/钻石自营旗舰店|5年老店|8,848|2分钟|4\.95/)
    expect(section.querySelector('img')).toBeNull()
    expect(within(section).getByRole('link', { name: /进入店铺/ })).toHaveAttribute('href', '/shops/99')
  })

  it('renders smart back button and breadcrumb navigation in desktop view', () => {
    const product = createProductWithOffers(2)
    render(
      <MemoryRouter>
        <ProductDetailDesktop
          onOpenSupport={vi.fn()}
          product={product}
          gallery={<div>Gallery</div>}
          share={<button>Share</button>}
          reviews={<div>Reviews</div>}
          template={null}
          activeOffer={product.offers![0]}
          selectedOfferId={product.offers![0].id}
          onSelectOffer={vi.fn()}
          onRedeem={vi.fn()}
          redeemLabel="立即兑换"
          purchaseDisabled={false}
          stockLabel="20"
          stockTitle="库存"
          shortfall={0}
        />
      </MemoryRouter>
    )

    const backBtn = screen.getByRole('button', { name: '返回上一页' })
    expect(backBtn).toBeInTheDocument()
    expect(backBtn).toHaveTextContent('返回')

    const breadcrumbNav = screen.getByRole('navigation', { name: '面包屑导航' })
    expect(breadcrumbNav).toBeInTheDocument()
    expect(breadcrumbNav).toHaveTextContent('首页')
    expect(breadcrumbNav).toHaveTextContent(product.type)
  })
})



describe('Product detail keyboard navigation', () => {
  const props = () => {
    const product = createProductWithOffers(2)
    return {
      product, gallery: <div>Gallery</div>, share: <button>Share</button>,
      reviews: <div>Reviews</div>, template: null, activeOffer: product.offers![0],
      selectedOfferId: product.offers![0].id, onSelectOffer: vi.fn(), onRedeem: vi.fn(),
      redeemLabel: '立即兑换', purchaseDisabled: false, stockLabel: '20', stockTitle: '库存', shortfall: 0,
    }
  }

  it('moves desktop focus, selection and panel with arrow and boundary keys', () => {
    render(<MemoryRouter><ProductDetailDesktop {...props()} /></MemoryRouter>)
    const tabs = screen.getAllByRole('tab')
    tabs[0].focus()
    fireEvent.keyDown(tabs[0], { key: 'ArrowRight' })
    expect(tabs[1]).toHaveFocus()
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', tabs[1].id)
    fireEvent.keyDown(tabs[1], { key: 'End' })
    expect(tabs.at(-1)).toHaveFocus()
    fireEvent.keyDown(tabs.at(-1)!, { key: 'ArrowRight' })
    expect(tabs[0]).toHaveFocus()
    fireEvent.keyDown(tabs[0], { key: 'ArrowLeft' })
    expect(tabs.at(-1)).toHaveFocus()
    fireEvent.keyDown(tabs.at(-1)!, { key: 'Home' })
    expect(tabs[0]).toHaveFocus()
  })

  it('returns focus to the mobile change button when Escape closes its drawer', async () => {
    render(<MemoryRouter><ProductDetailMobile {...props()} /></MemoryRouter>)
    const trigger = screen.getByRole('button', { name: '更换套餐' })
    trigger.focus()
    fireEvent.click(trigger)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    await vi.waitFor(() => expect(trigger).toHaveFocus())
    expect(screen.queryByTestId('mobile-sku-sheet-list')).toBeNull()
  })
})
