import { expect, test } from '@playwright/test'
import { API_BASE, E2E_PRODUCT_COVER, loginAs, loginAsApi, SEED_ACCOUNTS } from './helpers'

const PAGE_SIZE = 60
const INTRO_PRODUCT_NAME = `E2E介绍商品-${Date.now()}`
let introProductId = 0

/**
 * M9-A5：商城“加载更多”追加分页 + 商品详情移除评价区。
 * 前置：商城需要 ≥ PAGE_SIZE + 1 个上架商品才会出现第 2 页。dev 库不足时通过管理员 API
 * 一次性补齐占位商品，并显式走当前草稿→发布门禁，重复执行不再新建。
 */
test.beforeAll(async ({ request }) => {
  const { accessToken } = await loginAsApi(request, SEED_ACCOUNTS.admin)
  const listRes = await request.get(`${API_BASE}/api/products?pageSize=100`)
  expect(listRes.ok()).toBe(true)
  const listBody = await listRes.json()
  const products: unknown[] = listBody.items
  const missing = PAGE_SIZE + 1 - products.length

  for (let i = 0; i < missing; i++) {
    const createRes = await request.post(`${API_BASE}/api/admin/products`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      data: {
        name: `E2E 分页占位商品 ${Date.now()}-${i + 1}`,
        description: 'E2E 分页测试自动创建的占位商品，可忽略。',
        type: '充值卡密',
        price: 99999,
        deliveryMode: 'instant_fixed',
        stockMode: 'unlimited',
        fixedContent: 'https://example.test/e2e-pagination-placeholder',
        fixedContentType: 'url',
        imageUrl: E2E_PRODUCT_COVER,
        images: [E2E_PRODUCT_COVER],
      },
    })
    expect(createRes.ok()).toBe(true)
    const created = await createRes.json() as { id: number }
    const editorRes = await request.get(`${API_BASE}/api/admin/products/${created.id}/editor`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
    expect(editorRes.ok(), await editorRes.text()).toBe(true)
    const editorBody = await editorRes.json() as { product: { contentVersion: number } }
    const visibilityRes = await request.patch(`${API_BASE}/api/admin/products/${created.id}/content`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      data: {
        expectedContentVersion: editorBody.product.contentVersion,
        visibility: 'public',
        images: [{ kind: 'static', path: E2E_PRODUCT_COVER }],
      },
    })
    expect(visibilityRes.ok(), await visibilityRes.text()).toBe(true)
    const publishRes = await request.post(`${API_BASE}/api/admin/products/${created.id}/publish`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
    expect(publishRes.ok(), await publishRes.text()).toBe(true)
  }

  const introCreate = await request.post(`${API_BASE}/api/admin/products`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    data: {
      name: INTRO_PRODUCT_NAME,
      description: 'E2E 介绍区目标商品',
      type: '充值卡密',
      price: 1,
      deliveryMode: 'instant_fixed',
      stockMode: 'unlimited',
      fixedContent: 'https://example.test/e2e-intro',
      fixedContentType: 'url',
      imageUrl: E2E_PRODUCT_COVER,
      images: [E2E_PRODUCT_COVER],
    },
  })
  expect(introCreate.ok(), await introCreate.text()).toBe(true)
  const introCreated = await introCreate.json() as { id: number }
  introProductId = introCreated.id
  const introEditor = await request.get(`${API_BASE}/api/admin/products/${introProductId}/editor`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  expect(introEditor.ok(), await introEditor.text()).toBe(true)
  const introEditorBody = await introEditor.json() as { product: { contentVersion: number } }
  const introPatch = await request.patch(`${API_BASE}/api/admin/products/${introProductId}/content`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    data: {
      expectedContentVersion: introEditorBody.product.contentVersion,
      visibility: 'public',
      richDescription: '<p>E2E 明确介绍正文</p>',
      images: [{ kind: 'static', path: E2E_PRODUCT_COVER }],
    },
  })
  expect(introPatch.ok(), await introPatch.text()).toBe(true)
  const introPublish = await request.post(`${API_BASE}/api/admin/products/${introProductId}/publish`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  expect(introPublish.ok(), await introPublish.text()).toBe(true)
})

test('store loads the next cursor page; detail page has gallery and no review section', async ({ page }) => {
  await loginAs(page, SEED_ACCOUNTS.user)

  // 虚拟网格只渲染视口附近的商品卡片，DOM 数量不再等于已加载商品总数。
  const cards = page.getByText(/^已售 \d+$/)
  await expect.poll(async () => cards.count(), { timeout: 15_000 }).toBeGreaterThan(0)

  // 滚到“加载更多”附近：IntersectionObserver 会触发 cursor 下一页请求，按钮仍作为手动兜底保留。
  const loadMore = page.getByTestId('store-load-more')
  await expect(loadMore).toBeVisible()
  const nextPageResponse = page.waitForResponse((response) =>
    response.url().includes('/api/products') &&
    response.url().includes('cursor=') &&
    response.status() === 200
  )
  // 滚到页面底部触发分页：不用 loadMore.scrollIntoViewIfNeeded()，避免最后一页加载完
  // hasMore 变 false 卸载按钮时打断 Playwright 的元素稳定性等待。
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  const response = await nextPageResponse
  const body = await response.json()
  expect(body.items.length).toBeGreaterThan(0)

  // 在当前滚动位置等待虚拟网格完成 rAF 视口窗口重绘后，打开第一个可见商品详情，返回应恢复滚动位置。
  // 卡片跳转已改为卡内真实链接（无障碍改造）：定位当前可见卡片的链接并用真实点击触发，
  // 直接对卡片容器 dispatch 合成点击不会经过子级 Link，无法再触发跳转。
  let visibleLinkTestId: string | null = null
  await expect.poll(async () => {
    visibleLinkTestId = await page.evaluate(() => {
      const saleNodes = [...document.querySelectorAll('span')]
        .filter(el => /^已售 \d+$/.test(el.textContent || ''))
      for (const node of saleNodes) {
        const card = node.closest('.cursor-pointer')
        if (!card) continue
        const rect = card.getBoundingClientRect()
        if (rect.bottom <= 0 || rect.top >= window.innerHeight) continue
        const link = card.querySelector('a[data-testid^="store-product-link-"]')
        if (link) return link.getAttribute('data-testid')
      }
      return null
    })
    return visibleLinkTestId
  }, { timeout: 10_000 }).toBeTruthy()
  const cardLink = page.getByTestId(visibleLinkTestId!)
  await cardLink.scrollIntoViewIfNeeded()
  // 以点击瞬间的位置为恢复基准：真实点击前会先把目标链接滚入视口，
  // openDetail 保存的是点击时的 scrollY，断言不能再用滚动调整前的位置比较。
  const scrollBeforeDetail = await page.evaluate(() => window.scrollY)
  expect(scrollBeforeDetail).toBeGreaterThan(0)
  await cardLink.click()
  await expect(page).toHaveURL(/\/product\/\d+/, { timeout: 10_000 })

  // 详情页有图集，无评价区（M9 已移除假评价）
  await expect(page.getByTestId('product-gallery')).toBeVisible({ timeout: 10_000 })
  await expect(page.getByText('买家评价')).toHaveCount(0)
  await expect(page.getByText(/共 \d+ 条评价/)).toHaveCount(0)

  await page.goBack()
  await expect(page).toHaveURL(/\/$/, { timeout: 10_000 })
  await expect
    .poll(async () => page.evaluate(() => window.scrollY), { timeout: 10_000 })
    .toBeGreaterThan(scrollBeforeDetail - 200)

  await page.goto(`/product/${introProductId}`)
  const details = page.getByRole('tabpanel', { name: '商品详情', exact: true })
  await expect(details).toBeVisible({ timeout: 10_000 })
  await expect(details.getByText('E2E 明确介绍正文')).toBeVisible()
})
