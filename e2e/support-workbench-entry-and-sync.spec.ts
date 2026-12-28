import { expect, test, type Page } from '@playwright/test'
import { API_BASE, SEED_ACCOUNTS, loginAs, loginAsApi, publishMerchantProduct } from './helpers'

const SEVEN_VIEWPORTS = [
  { name: '360x800', width: 360, height: 800, expectedCols: '1' },
  { name: '375x812', width: 375, height: 812, expectedCols: '1' },
  { name: '390x844', width: 390, height: 844, expectedCols: '1' },
  { name: '768x1024', width: 768, height: 1024, expectedCols: '1' },
  { name: '1024x768', width: 1024, height: 768, expectedCols: '2' },
  { name: '1280x800', width: 1280, height: 800, expectedCols: '3' },
  { name: '1440x900', width: 1440, height: 900, expectedCols: '3' },
] as const

const FOUR_THEMES = ['light', 'dark', 'soft', 'ink'] as const

async function assertZeroHorizontalOverflow(page: Page, label: string) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }))
  expect(
    metrics.scrollWidth,
    `${label}: horizontal overflow (${metrics.scrollWidth} > ${metrics.innerWidth})`,
  ).toBeLessThanOrEqual(metrics.innerWidth + 1)
}

test.describe('Support workbench entry, 7-viewport full-screen layout, auto-routing, and real-time sync', () => {
  test('merchant sees distinct 商家接待台 (/merchant-support) + 我的咨询 (/support) entries; buyer never sees 商家接待台; buyer & merchant sync in real time', async ({
    browser,
    request,
  }) => {
    const merchantSession = await loginAsApi(request, SEED_ACCOUNTS.merchant)
    const buyerSession = await loginAsApi(request, SEED_ACCOUNTS.user)

    const prodRes = await request.post(`${API_BASE}/api/merchant/products`, {
      headers: { Authorization: `Bearer ${merchantSession.accessToken}` },
      data: {
        name: `E2E工作台同步商品-${Date.now()}`,
        type: '网络节点',
        price: 10,
        deliveryMode: 'manual_service',
        stockMode: 'unlimited',
      },
    })
    expect(prodRes.ok(), await prodRes.text()).toBeTruthy()
    const productId = (await prodRes.json()).id as number
    await publishMerchantProduct(request, merchantSession.accessToken, productId)

    const orderRes = await request.post(`${API_BASE}/api/orders`, {
      headers: { Authorization: `Bearer ${buyerSession.accessToken}` },
      data: { productId },
    })
    expect(orderRes.ok(), await orderRes.text()).toBeTruthy()
    const orderId = (await orderRes.json()).orderId as number

    const uniqueTag = Date.now()
    const initialBody = `E2E工作台初始买家问题-${uniqueTag}`
    const merchantReplyText = `？？？-${uniqueTag}`

    const ticketRes = await request.post(`${API_BASE}/api/support/conversations`, {
      headers: {
        Authorization: `Bearer ${buyerSession.accessToken}`,
        'Idempotency-Key': `e2e-wb-${uniqueTag}`,
      },
      multipart: {
        orderId: String(orderId),
        category: 'delivery',
        body: initialBody,
      },
    })
    expect(ticketRes.ok(), await ticketRes.text()).toBeTruthy()
    const ticketNo = (await ticketRes.json()).ticketNo as string

    // 1. Buyer desktop: sees 我的咨询 (NOT 商家接待台); opens /support/:ticketNo desktop 3-col workspace
    const buyerCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const buyerPage = await buyerCtx.newPage()
    await loginAs(buyerPage, SEED_ACCOUNTS.user)
    await buyerPage.goto('/')
    await expect(buyerPage.getByTestId('nav-support')).toContainText('我的咨询')
    await expect(buyerPage.getByTestId('nav-merchant-support')).toHaveCount(0)

    await buyerPage.goto(`/support/${ticketNo}`)
    await expect(buyerPage.getByTestId('support-workspace-layout')).toBeVisible()
    await expect(buyerPage.getByTestId('support-ticket-page')).toContainText(initialBody)

    // 2. Merchant desktop: nav clearly shows 商家接待台 -> clicks directly into /merchant-support full-screen workbench
    const merchantCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const merchantPage = await merchantCtx.newPage()
    await loginAs(merchantPage, SEED_ACCOUNTS.merchant)
    await merchantPage.goto('/')
    await expect(merchantPage.getByTestId('nav-merchant-support')).toContainText('商家接待台')
    await expect(merchantPage.getByTestId('nav-support')).toContainText('我的咨询')

    await merchantPage.getByTestId('nav-merchant-support').click()
    await expect(merchantPage).toHaveURL(/\/merchant-support/)
    await expect(merchantPage.getByTestId('merchant-workbench-layout')).toHaveAttribute('data-workbench-columns', '3')

    // Open ticket in full-screen workbench (no chat SideSheet) -> verify right context rail & list preview
    await merchantPage.goto(`/merchant-support?ticket=${encodeURIComponent(ticketNo)}`)
    const sheet = merchantPage.getByTestId('merchant-support-sheet')
    await expect(sheet).toBeVisible()
    await expect(merchantPage.getByTestId('merchant-workbench-context-rail')).toBeVisible()
    const ticketRow = merchantPage.getByTestId('merchant-support-row').filter({ hasText: initialBody })
    await expect(ticketRow.getByTestId('merchant-support-row-preview')).toContainText(initialBody)

    // Merchant replies -> both merchant left rail preview and buyer detail + left rail receive the reply
    await sheet.getByLabel('回复内容').fill(merchantReplyText)
    await sheet.getByRole('button', { name: '回复买家' }).click()
    await expect(sheet.getByText(merchantReplyText)).toBeVisible()
    await expect(sheet.getByTestId('support-optimistic-message')).toHaveCount(0)
    await expect(sheet.getByTestId('support-message').filter({ hasText: merchantReplyText })).toHaveCount(1)
    await expect(
      merchantPage.getByTestId('merchant-support-row').filter({ hasText: merchantReplyText }).getByTestId('merchant-support-row-preview'),
    ).toContainText(merchantReplyText)

    // Buyer side syncs list preview AND center detail thread together
    await buyerPage.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect(buyerPage.getByTestId('support-ticket-page')).toContainText(merchantReplyText, { timeout: 12_000 })
    await expect(buyerPage.getByTestId('support-im-list')).toContainText(merchantReplyText, { timeout: 12_000 })

    // 3. F6 + T3: Enable FULL-ROSTER 11-member shop (1 owner + 10 staff with long nicknames,
    //    Redis online presence, long shop name, active CS status strip with serviceHoursText, AND
    //    cross-channel waiting-human alert = 2) simultaneously, then verify ALL 7 viewports have:
    //    - ZERO horizontal overflow
    //    - ALL top strips actually visible
    //    - Strict `elementFromPoint` hit (`topEl === el || el.contains(topEl)`) + `toBeEnabled()`
    //      inside initial viewport (`scrollTop === 0`) for `merchant-cross-channel-jump`, `回复买家`, and `标记已解决`!
    const nowIso = new Date().toISOString()
    const elevenMemberRoster = [
      {
        userId: 1001,
        role: 'owner',
        nickname: '星河云端旗舰总店店主大人',
        email: 'owner@test.local',
        dutyStatus: 'active',
        dutyStatusUpdatedAt: nowIso,
        isConnected: true,
        presenceState: 'online',
        activeLeaseCount: 2,
      },
      ...Array.from({ length: 10 }, (_, idx) => ({
        userId: 2001 + idx,
        role: 'staff',
        nickname: `金牌专席人工客服值班专员${idx + 1}号`,
        email: `staff${idx + 1}@test.local`,
        dutyStatus: idx % 3 === 0 ? 'paused' : 'active',
        dutyStatusUpdatedAt: nowIso,
        isConnected: true,
        presenceState: idx % 3 === 0 ? 'paused' : 'online',
        activeLeaseCount: 1,
      })),
    ]
    const makeFullShopPresence = (dutyTenureKey: string, selfUserId: number) => ({
      presenceMode: 'redis',
      asOf: nowIso,
      leaseTtlMs: 120_000,
      heartbeatIntervalMs: 45_000,
      shopStatus: 'human_online',
      summary: {
        totalMembers: 11,
        connectedCount: 11,
        onlineActiveCount: 8,
        onlinePausedCount: 3,
        disconnectedActiveCount: 0,
      },
      self: {
        userId: selfUserId,
        dutyStatus: 'active',
        dutyTenureKey,
        isConnected: true,
        presenceState: 'online',
        activeLeaseCount: 2,
      },
      members: [
        {
          ...elevenMemberRoster[0],
          userId: selfUserId,
        },
        ...elevenMemberRoster.slice(1),
      ],
    })
    let observedTenureKey = 'e2e-full-roster-tenure'
    let observedSelfUserId = 3
    await merchantPage.route('**/api/merchant-support/self', async (route) => {
      const real = await route.fetch()
      const base = (await real.json()) as Record<string, unknown>
      if (typeof base.dutyTenureKey === 'string') {
        observedTenureKey = base.dutyTenureKey
      }
      await route.fulfill({
        status: real.status(),
        json: {
          ...base,
          merchantName: '星河极速数字权益全天候多客服旗舰演示总店',
        },
      })
    })
    await merchantPage.route('**/api/merchant-support/customer-service/summary', async (route) => {
      await route.fulfill({
        status: 200,
        json: {
          merchantId: 1,
          servicePeriod: {
            periodGroupId: 1,
            logicalStatus: 'active',
            hasEffectiveActiveService: true,
            planType: 'pro',
            endsAt: null,
            remainingReplies: 1280,
          },
          publishedKnowledge: {
            knowledgeVersionId: 7,
            versionNo: 7,
            faqCount: 42,
            serviceHoursText: '工作日 09:00-23:30 / 周末 10:00-22:00 人工优先接待',
            publishedAt: nowIso,
          },
          switches: {
            preSalesEnabled: true,
            aiPaused: false,
            preSalesAiEnabled: true,
            afterSalesAiEnabled: true,
            aiGraceDelaySec: 30,
          },
        },
      })
    })
    await merchantPage.route('**/api/merchant-support/presence/heartbeat', async (route) => {
      const real = await route.fetch()
      const base = (await real.json()) as Record<string, unknown>
      const tenureKey = typeof base.dutyTenureKey === 'string' ? base.dutyTenureKey : observedTenureKey
      const realSelfUserId =
        typeof (base.shopPresence as { self?: { userId?: unknown } } | null | undefined)?.self?.userId === 'number'
          ? ((base.shopPresence as { self: { userId: number } }).self.userId)
          : observedSelfUserId
      observedSelfUserId = realSelfUserId
      await route.fulfill({
        status: 200,
        json: {
          ...base,
          ok: true,
          presenceMode: 'redis',
          activeLeaseCount: 2,
          shopPresence: makeFullShopPresence(tenureKey, realSelfUserId),
        },
      })
    })
    await merchantPage.route('**/api/merchant-support/presence', async (route) => {
      await route.fulfill({
        status: 200,
        json: makeFullShopPresence(observedTenureKey, observedSelfUserId),
      })
    })
    await merchantPage.route('**/api/merchant-support/unread-summary', async (route) => {
      const real = await route.fetch()
      const base = (await real.json()) as Record<string, unknown>
      await route.fulfill({
        status: real.status(),
        json: {
          ...base,
          preSalesUnread: 4,
          afterSalesUnread: 3,
          totalUnread: 7,
          preSalesWaitingHuman: 2,
          totalWaitingHuman: Math.max(2, Number(base.afterSalesWaitingHuman ?? 0) + 2),
        },
      })
    })

    // Reload open ticket workbench so ALL 4 top strips mount fresh with the 11-member full-roster data
    await merchantPage.reload()
    await expect(sheet).toBeVisible()
    await expect(merchantPage.getByTestId('merchant-cs-duty-bar')).toBeVisible()
    await expect(merchantPage.getByTestId('merchant-cs-team-presence-strip')).toBeVisible()
    await expect(merchantPage.getByTestId('merchant-cs-presence-summary')).toContainText('已连线 11/11 人')
    await expect(merchantPage.getByTestId('merchant-presence-member-2010')).toBeAttached()
    await expect(merchantPage.getByTestId('merchant-cs-status-strip')).toBeVisible()
    await expect(merchantPage.getByTestId('merchant-cs-status-strip')).toContainText('工作日 09:00-23:30')
    await expect(merchantPage.getByTestId('merchant-cross-channel-jump')).toBeVisible()

    // Populate composer draft so 回复买家 is genuinely ENABLED (not disabled due to empty textarea)
    await sheet.getByLabel('回复内容').fill('满员团队七视口真实可点验证草稿')

    async function assertHittableInViewport(
      page: Page,
      locator: ReturnType<Page['locator']>,
      label: string,
    ) {
      await expect(locator, `${label}: visible`).toBeVisible()
      await expect(locator, `${label}: enabled`).toBeEnabled()
      const hit = await locator.evaluate((el) => {
        const rect = el.getBoundingClientRect()
        const cx = rect.left + rect.width / 2
        const cy = rect.top + rect.height / 2
        const topEl = document.elementFromPoint(cx, cy)
        return {
          inViewport: rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.bottom <= window.innerHeight + 1 && rect.left >= 0 && rect.right <= window.innerWidth + 1,
          rectBottom: Math.round(rect.bottom),
          vh: window.innerHeight,
          // F8 / T3: strictly require hitting the button itself or its descendant (NEVER an obscuring ancestor!)
          hittable: Boolean(topEl && (topEl === el || el.contains(topEl))),
        }
      })
      expect(hit.inViewport, `${label}: inside viewport (bottom=${hit.rectBottom}, vh=${hit.vh})`).toBe(true)
      expect(hit.hittable, `${label}: strict elementFromPoint hit`).toBe(true)
    }

    for (const vp of SEVEN_VIEWPORTS) {
      await merchantPage.setViewportSize({ width: vp.width, height: vp.height })
      await expect(merchantPage.getByTestId('merchant-workbench-layout')).toHaveAttribute(
        'data-workbench-columns',
        vp.expectedCols,
      )
      await assertZeroHorizontalOverflow(merchantPage, `merchant-support-open-${vp.name}`)
      // P1-06: cross-channel waiting-human alert & jump button MUST be enabled & strictly hittable on EVERY viewport
      await assertHittableInViewport(
        merchantPage,
        merchantPage.getByTestId('merchant-cross-channel-jump'),
        `cross-channel-jump-${vp.name}`,
      )
      if (vp.expectedCols === '3') {
        await expect(merchantPage.getByTestId('merchant-workbench-context-rail')).toBeVisible()
      } else {
        await expect(merchantPage.getByTestId('merchant-workbench-context-toggle')).toBeVisible()
      }
      if (vp.expectedCols === '1') {
        await expect(merchantPage.getByTestId('merchant-workbench-back')).toBeVisible()
      } else {
        // F6 + T3: on 1024x768, 1280x800, 1440x900 with FULL 11-member team + ALL top strips + cross-channel alert
        // at initial scrollTop=0, BOTH enabled reply button AND enabled resolve button MUST fit unclipped inside viewport!
        const pageScrollTop = await merchantPage.getByTestId('merchant-support-page').evaluate((el) => el.scrollTop)
        expect(pageScrollTop, `initial scrollTop=0 on ${vp.name}`).toBe(0)
        await assertHittableInViewport(
          merchantPage,
          sheet.getByRole('button', { name: '回复买家' }),
          `reply-btn-${vp.name}`,
        )
        await assertHittableInViewport(
          merchantPage,
          sheet.getByRole('button', { name: '标记已解决' }),
          `resolve-btn-${vp.name}`,
        )
      }
    }

    // 4. Verify all 4 themes render cleanly with zero overflow
    await merchantPage.setViewportSize({ width: 1280, height: 800 })
    for (const theme of FOUR_THEMES) {
      await merchantPage.evaluate((t) => {
        document.documentElement.setAttribute('data-theme', t)
      }, theme)
      await assertZeroHorizontalOverflow(merchantPage, `merchant-support-theme-${theme}`)
      await expect(sheet.getByLabel('回复内容')).toBeVisible()
    }

    await merchantPage.unrouteAll({ behavior: 'ignoreErrors' })
    await buyerCtx.close()
    await merchantCtx.close()
  })

  test('bare /merchant-support auto-routes to pre_sales when preSalesWaitingHuman > 0 && afterSalesWaitingHuman === 0, and cross-channel alert jumps cleanly', async ({
    browser,
  }) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const page = await ctx.newPage()
    await loginAs(page, SEED_ACCOUNTS.merchant)

    // Patch real server unread-summary (preserving real merchantId & dutyTenureKey) + pre-sales list
    await page.route('**/api/merchant-support/unread-summary', async (route) => {
      const real = await route.fetch()
      const base = (await real.json()) as Record<string, unknown>
      await route.fulfill({
        status: real.status(),
        json: {
          ...base,
          preSalesUnread: 2,
          afterSalesUnread: 0,
          totalUnread: 2,
          preSalesWaitingHuman: 2,
          afterSalesWaitingHuman: 0,
          totalWaitingHuman: 2,
        },
      })
    })
    await page.route('**/api/merchant-support/pre-sales?*', (route) =>
      route.fulfill({
        json: {
          items: [
            {
              conversationNo: 'MNPS20261227-AUTO001',
              merchantId: 1,
              merchantName: '测试商家',
              buyer: { nickname: '待人工买家', email: 'w***@test.local' },
              sourceType: 'shop',
              initialProduct: null,
              sourceProduct: { id: 1, name: '自动定位售前商品', price: 88, imageUrl: null },
              status: 'open',
              storedStatus: 'open',
              closeReason: null,
              closedAt: null,
              graceCloseAt: null,
              receptionStatus: 'waiting_human',
              claimedBy: null,
              claimedAt: null,
              claimExpiresAt: null,
              unreadCount: 2,
              lastActivityAt: '2026-12-27T02:00:00.000Z',
              createdAt: '2026-12-27T01:55:00.000Z',
              lastMessage: {
                id: 100,
                kind: 'message',
                author: 'buyer',
                senderType: 'human',
                preview: '请问这个支持自动发货吗？',
                hasAttachments: false,
                createdAt: '2026-12-27T02:00:00.000Z',
              },
              viewerAccess: {
                mode: 'owner_handler',
                sharedReadEnabled: false,
                canReadFullText: true,
                canReplyPublic: true,
                canPostInternalNote: false,
                canClaim: true,
                canTakeover: false,
                canRelease: false,
                canAssign: false,
                canResolve: false,
                canClose: true,
                canEscalate: false,
                canEmitPublicReceipt: true,
                publicReceiptEpoch: 'unclaimed:owner:1:0',
              },
            },
          ],
          total: 1,
          page: 1,
          pageSize: 20,
        },
      }),
    )

    await page.goto('/merchant-support')
    // Automatically selects pre_sales in memory without mutating bare URL
    await expect(page.getByTestId('merchant-channel-pre-sales')).toHaveAttribute('aria-selected', 'true')
    expect(page.url()).not.toContain('channel=')
    await expect(page.getByTestId('merchant-pre-sales-row-preview').first()).toContainText('请问这个支持自动发货吗？')

    // Switch manually to after_sales -> cross-channel waiting-human alert appears
    await page.getByTestId('merchant-channel-after-sales').click()
    await expect(page.getByTestId('merchant-cross-channel-waiting-alert')).toContainText('售前咨询有 2 条未认领待人工会话')
    await assertZeroHorizontalOverflow(page, 'merchant-support-cross-channel-alert')

    // One-click jump switches cleanly back to pre_sales waiting_human
    await page.getByTestId('merchant-cross-channel-jump').click()
    await expect(page.getByTestId('merchant-channel-pre-sales')).toHaveAttribute('aria-selected', 'true')
    await expect(
      page.getByRole('tablist', { name: '售前咨询筛选' }).getByRole('tab', { name: /待人工/ }),
    ).toHaveAttribute('aria-selected', 'true')

    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await ctx.close()
  })
})
