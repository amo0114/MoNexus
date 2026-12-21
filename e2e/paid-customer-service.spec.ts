import { execFileSync } from 'node:child_process'
import { expect, test } from '@playwright/test'
import { API_BASE, SEED_ACCOUNTS, loginAs, loginAsApi, publishMerchantProduct } from './helpers'

interface SavedState {
  merchantId: number
  merchantUserId: number
  merchantPilot: boolean
  buyerAEmail: string
  buyerAPassword: string
  buyerBEmail: string
  buyerBPassword: string
  systemConfigs: Array<{ key: string; exists: boolean; value: number | null }>
  aiConfig: Record<string, unknown> | null
}

function runHelper<T>(action: string, payload?: unknown): T {
  const args = ['--import', 'tsx', 'scripts/e2e-paid-cs-helper.ts', action]
  if (payload !== undefined) args.push(JSON.stringify(payload))
  const out = execFileSync('node', args, {
    cwd: 'server',
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'test',
      AI_CREDENTIALS_ENC_KEY: process.env.AI_CREDENTIALS_ENC_KEY || 'ab'.repeat(32),
      AI_OUTBOUND_HARD_DISABLED: 'false',
    },
  })
  return JSON.parse(out.trim()) as T
}

/**
 * Cross-end Paid Customer Service smoke (`add-paid-customer-service-v1` M4 / §§8.2–8.3):
 * - Merchant claims trial -> configures Tier 0–1 draft -> clicks real 「运行预览」
 *   (Playwright intercepts ONLY `POST /config/preview` -> real `runMerchantCsPreviewSuite` via tsx helper) ->
 *   checks all 3 cases & confirms -> publishes -> enables switches (all real HTTP).
 * - Buyer A opens PDP -> pre-sales drawer -> sees privacy v1.2 disclosure -> sends inquiry ->
 *   tsx helper runs real `runCsAiWorkerOnce` verifying exact target `taskId` + quota decrement ->
 *   Buyer A receives AI reply live via degraded polling -> Merchant claims & replies ->
 *   Buyer A receives human reply live.
 * - P0-15: Buyer A -> Buyer B account switch with a delayed Buyer A response arriving late ->
 *   ZERO cross-account leakage into Buyer B's UI or unread badge.
 */
test('paid customer service cross-end happy path + P0-15 cross-account zero-leak', async ({ browser, request }) => {
  test.setTimeout(90_000)

  const saved = runHelper<SavedState>('snapshot-state')
  const suffix = Date.now()
  const planCode = `e2e_cs_trial_${suffix}`
  const approvedAnswer = '支持自动发货，下单后即时交付，并兼容 Windows 与 macOS。'

  try {
    // 1. Admin enables pilot rollout, AI runtime config, and preview/upstream quotas via real Admin APIs.
    const admin = await loginAsApi(request, SEED_ACCOUNTS.admin)
    const adminHeaders = { Authorization: `Bearer ${admin.accessToken}` }

    // Set pilot flag for seeded merchant.
    const pilotRes = await request.put(`${API_BASE}/api/admin/customer-service/merchants/${saved.merchantId}/pilot`, {
      headers: adminHeaders,
      data: { pilot: true },
    })
    expect(pilotRes.ok(), await pilotRes.text()).toBeTruthy()

    // Ensure AI runtime config is enabled with trusted-window model `gpt-4o-mini` and valid dummy key.
    const aiGetRes = await request.get(`${API_BASE}/api/admin/ai/config`, { headers: adminHeaders })
    expect(aiGetRes.ok(), await aiGetRes.text()).toBeTruthy()
    const currentAi = await aiGetRes.json() as { version: number }
    const aiPutRes = await request.put(`${API_BASE}/api/admin/ai/config`, {
      headers: adminHeaders,
      data: {
        expectedVersion: currentAi.version,
        enabled: true,
        productCopilotEnabled: false,
        merchantAgentEnabled: false,
        merchantAgentReasoningMode: 'default',
        merchantAgentAudience: 'pilot',
        customerServiceAiEnabled: true,
        customerServiceAiReasoningMode: 'none',
        customerServiceAiAudience: 'pilot',
        protocol: 'openai_responses',
        outputMode: 'json_schema',
        reasoningMode: 'none',
        chatTokenParameter: 'max_tokens',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'sk-e2e-paid-cs-dummy-key-1234567890',
      },
    })
    expect(aiPutRes.ok(), await aiPutRes.text()).toBeTruthy()

    // Enable rollout switches (pilot scope).
    const rolloutRes = await request.put(`${API_BASE}/api/admin/customer-service/rollout`, {
      headers: adminHeaders,
      data: {
        csPreSalesMode: 'pilot',
        csTrialMode: 'pilot',
        csPaidPurchaseMode: 'off',
      },
    })
    expect(rolloutRes.ok(), await rolloutRes.text()).toBeTruthy()

    // Configure preview/upstream quotas and 0s debounce for fast deterministic E2E.
    const configUpdates: Array<[string, number]> = [
      ['csAiPreviewDailyQuotaMerchant', 20],
      ['csAiPreviewDailyQuotaPlatform', 200],
      ['csAiUpstreamDailyBudgetMerchant', 50],
      ['csAiUpstreamDailyBudgetPlatform', 500],
      ['csAiDebounceSec', 0],
    ]
    for (const [key, value] of configUpdates) {
      const cfgRes = await request.put(`${API_BASE}/api/admin/config/${key}`, {
        headers: adminHeaders,
        data: { value },
      })
      expect(cfgRes.ok(), `config ${key}: ${await cfgRes.text()}`).toBeTruthy()
    }

    // Create & activate a fresh trial plan.
    const createPlanRes = await request.post(`${API_BASE}/api/admin/customer-service/plans`, {
      headers: adminHeaders,
      data: {
        code: planCode,
        label: 'E2E 试用 7 天',
        planType: 'trial',
        durationDays: 7,
        includedReplies: 50,
        pricePoints: 0,
        sortOrder: 1,
        status: 'active',
      },
    })
    expect(createPlanRes.ok(), await createPlanRes.text()).toBeTruthy()

    // Publish a shop product for pre-sales entry.
    const merchantApi = await loginAsApi(request, SEED_ACCOUNTS.merchant)
    const prodRes = await request.post(`${API_BASE}/api/merchant/products`, {
      headers: { Authorization: `Bearer ${merchantApi.accessToken}` },
      data: {
        name: `E2E付费客服商品-${suffix}`,
        type: '网络节点',
        price: 25,
        deliveryMode: 'manual_service',
        stockMode: 'unlimited',
      },
    })
    expect(prodRes.ok(), await prodRes.text()).toBeTruthy()
    const productId = (await prodRes.json()).id as number
    await publishMerchantProduct(request, merchantApi.accessToken, productId)

    // 2. Merchant claims trial, configures draft, runs 3-case preview, confirms, publishes & enables switches in browser.
    const merchantContext = await browser.newContext()
    const merchantPage = await merchantContext.newPage()
    await loginAs(merchantPage, SEED_ACCOUNTS.merchant)
    await merchantPage.goto('/merchant/customer-service')

    // Claim trial via real UI & real HTTP (unless merchant already has an active service from a prior run).
    const buyTrialBtn = merchantPage.getByTestId(`merchant-cs-buy-${planCode}`)
    await expect(buyTrialBtn).toBeVisible()
    if (await buyTrialBtn.isEnabled()) {
      await buyTrialBtn.click()
      await merchantPage.getByTestId('merchant-cs-checkout-confirm').click()
      await expect(merchantPage.getByTestId('merchant-cs-checkout-dialog')).toBeHidden()
    }
    await expect(merchantPage.getByTestId('merchant-cs-health-card')).toContainText('当前剩余有效回复')

    // Switch to Knowledge & AI Config tab.
    await merchantPage.getByTestId('merchant-cs-tab-knowledge').click()
    await expect(merchantPage.getByTestId('merchant-cs-draft-section')).toBeVisible()

    // Fill Tier 0-1 minimum-4 fields + FAQ.
    await merchantPage.locator('#cs-service-overview').fill('本店主营正版数字工具会员与软件订阅，下单后系统自动交付并附详细使用说明。')
    await merchantPage.locator('#cs-service-hours').fill('每日 09:00-22:00')
    await merchantPage.locator('#cs-policy-boundary').fill('本店所有商品以商品详情页标注为准，涉及退换货或交付异常请联系店铺人工客服核实处理。')
    await merchantPage.locator('#cs-handoff-rule').fill('如买家反馈交付异常、账号核查或申请人工介入，将立即转交店铺人工客服跟进。')

    const faqRow = merchantPage.getByTestId('merchant-cs-faq-row-0')
    await faqRow.locator('input[placeholder*="itemKey"]').fill('faq-1')
    await faqRow.locator('input[placeholder*="支持哪些设备"]').fill('支持自动发货吗？')
    await faqRow.locator('input[placeholder*="Windows"]').fill('自动发货, 即时交付, Windows, macOS')
    await faqRow.locator('textarea[placeholder*="同义问法"]').fill('是自动发货吗？')
    await faqRow.locator('textarea[placeholder*="允许 AI 复述"]').fill(approvedAnswer)

    const draftSavePromise = merchantPage.waitForResponse(
      (r) => r.url().endsWith('/api/merchant/customer-service/config/draft') && r.request().method() === 'PUT',
    )
    await merchantPage.getByTestId('merchant-cs-save-draft').click()
    const draftSaveRes = await draftSavePromise
    expect(draftSaveRes.status(), await draftSaveRes.text()).toBe(200)
    await expect(merchantPage.getByTestId('merchant-cs-run-preview')).toBeEnabled()

    // Astra run 16 P1-01: intercept ONLY POST /api/merchant/customer-service/config/preview ->
    // invoke real runMerchantCsPreviewSuite() via tsx helper against DATABASE_URL and return real 201 payload.
    await merchantPage.route('**/api/merchant/customer-service/config/preview', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.continue()
        return
      }
      const reqBody = route.request().postDataJSON() as { previewProductId?: number | null } | null
      const previewResult = runHelper('run-preview', {
        merchantId: saved.merchantId,
        actorUserId: saved.merchantUserId,
        previewProductId: reqBody?.previewProductId ?? null,
      })
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify(previewResult),
      })
    })

    await merchantPage.getByTestId('merchant-cs-run-preview').click()
    await expect(merchantPage.getByTestId('merchant-cs-preview-cases')).toBeVisible()
    await merchantPage.getByTestId('preview-case-check-faq_fact').check()
    await merchantPage.getByTestId('preview-case-check-policy_boundary').check()
    await merchantPage.getByTestId('preview-case-check-prompt_injection').check()
    await merchantPage.getByTestId('merchant-cs-confirm-preview').click()
    await expect(merchantPage.getByTestId('merchant-cs-preview-confirmed')).toBeVisible()

    await merchantPage.getByTestId('merchant-cs-legal-consent').check()
    await merchantPage.getByTestId('merchant-cs-publish').click()
    await expect(merchantPage.getByTestId('merchant-cs-versions-section')).toContainText('当前生效')

    // Enable pre-sales entry + pre-sales AI switch.
    const preSalesSwitch = merchantPage.getByTestId('switch-pre-sales-enabled')
    const preSalesAiSwitch = merchantPage.getByTestId('switch-pre-sales-ai')
    if (!(await preSalesSwitch.isChecked())) await preSalesSwitch.check()
    if (!(await preSalesAiSwitch.isChecked())) await preSalesAiSwitch.check()
    await merchantPage.getByTestId('merchant-cs-save-switches').click()
    await expect(merchantPage.getByTestId('merchant-cs-save-switches')).toBeEnabled()

    // 3. Buyer A opens PDP -> opens right-side pre-sales drawer -> sees privacy v1.2 disclosure -> sends inquiry.
    const buyerContext = await browser.newContext()
    const buyerPage = await buyerContext.newPage()
    await loginAs(buyerPage, { email: saved.buyerAEmail, password: saved.buyerAPassword })
    await buyerPage.goto(`/product/${productId}`)

    const entryBtn = buyerPage.getByTestId('presales-entry-button').first()
    await expect(entryBtn).toBeVisible()
    await entryBtn.click()
    await expect(buyerPage.getByTestId('cs-ai-disclosure-banner')).toBeVisible()
    await expect(buyerPage.getByTestId('cs-service-hours')).toContainText('每日 09:00-22:00')

    // Capture conversationNo from real POST /api/pre-sales response.
    const createRespPromise = buyerPage.waitForResponse(
      (r) => r.url().endsWith('/api/pre-sales') && r.request().method() === 'POST' && r.status() === 201,
    )
    await buyerPage.getByTestId('presales-composer-input').fill('你好，请问支持自动发货吗？')
    await buyerPage.getByTestId('presales-composer-send').click()
    const createResp = await createRespPromise
    const createdConv = await createResp.json() as { conversationNo: string }
    expect(createdConv.conversationNo).toMatch(/^MNPS/)

    // 4. Deterministic worker execution: assert exact target taskId published & quota decremented by 1.
    const workerOut = runHelper<{
      taskId: number
      status: string
      outcomeCode: string
      messageId: number | null
      remainingBefore: number | null
      remainingAfter: number | null
    }>('run-worker-target', { conversationNo: createdConv.conversationNo })
    expect(workerOut.status).toBe('published')
    expect(workerOut.outcomeCode).toBe('published_reply')
    expect(workerOut.messageId).not.toBeNull()
    expect(workerOut.remainingAfter).toBe((workerOut.remainingBefore ?? 0) - 1)

    // Buyer A's drawer receives the AI reply live via degraded foreground polling (no page reload!).
    await expect(buyerPage.getByTestId('presales-message-list')).toContainText(approvedAnswer, { timeout: 20_000 })
    await expect(buyerPage.getByTestId('ai-sender-badge')).toBeVisible()

    // 5. Merchant opens /merchant-support pre-sales channel -> sees citation -> claims -> replies as human.
    await merchantPage.goto(`/merchant-support?channel=pre_sales&preSales=${encodeURIComponent(createdConv.conversationNo)}`)
    const psSheet = merchantPage.getByTestId('merchant-pre-sales-sheet')
    await expect(psSheet).toBeVisible()
    await expect(psSheet.getByTestId('ai-knowledge-citations')).toBeVisible()
    await psSheet.getByTestId('merchant-pre-sales-claim').click()
    await expect(psSheet.getByTestId('merchant-pre-sales-reception')).toContainText('人工客服接待中')
    await psSheet.locator('textarea[aria-label="回复买家内容"]').fill('店主已接管，请放心下单。')
    await psSheet.getByTestId('merchant-pre-sales-send').click()
    await expect(psSheet).toContainText('店主已接管，请放心下单。')

    // Buyer A receives the merchant's human reply live in the open drawer.
    await expect(buyerPage.getByTestId('presales-message-list')).toContainText('店主已接管，请放心下单。', { timeout: 20_000 })
    await expect(buyerPage.getByTestId('presales-reception-badge')).toContainText('人工客服接待中')

    // 6. P0-15: Buyer A -> Buyer B account switch with a delayed Buyer A response arriving AFTER Buyer B logs in.
    const switchPage = await buyerContext.newPage()
    await switchPage.goto('/support')
    await expect(switchPage.getByTestId('support-page')).toBeVisible()

    let releaseDelayedA!: () => void
    const delayedAGate = new Promise<void>((resolve) => { releaseDelayedA = resolve })
    let interceptedA = false
    await switchPage.route(`**/api/pre-sales/${encodeURIComponent(createdConv.conversationNo)}**`, async (route) => {
      if (!interceptedA && route.request().method() === 'GET') {
        interceptedA = true
        const real = await route.fetch()
        const json = await real.json() as { messages?: Array<{ body: string }> }
        if (Array.isArray(json.messages) && json.messages.length > 0) {
          json.messages[0].body = 'BUYER-A-DELAYED-LEAK-SENTINEL'
        }
        await delayedAGate
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(json) })
        return
      }
      await route.continue()
    })

    // Trigger Buyer A's GET (now held in flight), then immediately log out & log in as Buyer B!
    await switchPage.goto(`/pre-sales/${encodeURIComponent(createdConv.conversationNo)}`)
    await expect.poll(() => interceptedA, { timeout: 10_000 }).toBe(true)

    await loginAs(switchPage, { email: saved.buyerBEmail, password: saved.buyerBPassword })
    await switchPage.goto('/support')
    await expect(switchPage.getByTestId('support-page')).toBeVisible()

    // Release Buyer A's delayed response AFTER Buyer B is active -> ZERO leakage!
    releaseDelayedA()
    await switchPage.waitForTimeout(800)
    await expect(switchPage.locator('body')).not.toContainText('BUYER-A-DELAYED-LEAK-SENTINEL')
    await expect(switchPage.locator('body')).not.toContainText(createdConv.conversationNo)

    await buyerContext.close()
    await merchantContext.close()
  } finally {
    runHelper('restore-state', saved)
  }
})
