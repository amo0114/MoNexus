import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { createMockAccessToken } from './auth-fixtures'

const buyerProfile = {
  id: 901,
  email: 'disclosure-e2e@example.test',
  role: 'user',
  nickname: '告知回归买家',
  status: 'active',
  merchant: null,
  points: 100,
}

const mockRegistry = {
  productTypes: [],
  productCategories: [],
  orderStatuses: [],
  capabilities: {},
  memberTiers: [],
}

function makeTicket(messages: Array<{ id: number; body: string; aiDisclosureVersion?: string | null }>) {
  return {
    ticketNo: 'TK-DISC-E2E-1',
    channel: 'merchant',
    requesterRole: 'user',
    category: 'delivery',
    subject: '订单 #88',
    status: 'open',
    order: { id: 88, orderNo: 'ORD-88' },
    merchantName: '测试店铺',
    aiEnabled: true,
    aiDisclosureVersion: '1.2',
    serviceHoursText: '每日 09:00-21:00',
    receptionStatus: 'unclaimed',
    createdAt: '2026-12-28T01:00:00.000Z',
    lastActivityAt: '2026-12-28T01:00:00.000Z',
    lastVisibleActivityAt: '2026-12-28T01:00:00.000Z',
    resolvedAt: null,
    autoCloseAt: null,
    closedAt: null,
    closeReason: null,
    appealOutcome: null,
    escalatedAt: null,
    firstResponseDueAt: '2026-12-29T01:00:00.000Z',
    firstRespondedAt: null,
    peerReadReceipt: null,
    messages: messages.map((m) => ({
      id: m.id,
      kind: 'message',
      author: 'requester',
      senderType: 'human',
      body: m.body,
      eventCode: null,
      aiDisclosureVersion: m.aiDisclosureVersion ?? null,
      createdAt: '2026-12-28T01:00:00.000Z',
      attachments: [],
    })),
  }
}

function parseMultipartField(rawBody: string, fieldName: string): string | null {
  const escaped = fieldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = rawBody.match(new RegExp(`name="${escaped}"\\r?\\n\\r?\\n([^\\r\\n]*)`))
  return match ? match[1] : null
}

async function openDisclosureTicket(context: BrowserContext) {
  const token = createMockAccessToken(buyerProfile)
  await context.addInitScript(
    ({ mock, accessToken }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({
          state: { user: mock, accessToken, isLoggedIn: true, sessionId: 'sess-e2e-disc', authEpoch: 1 },
          version: 0,
        }),
      )
    },
    { mock: buyerProfile, accessToken: token },
  )

  const messages: Array<{ id: number; body: string; aiDisclosureVersion?: string | null }> = [
    { id: 10, body: '初始订单咨询' },
  ]
  const submittedVersions: Array<string | null> = []

  await context.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const url = new URL(route.request().url())
      const path = url.pathname
      const method = route.request().method()

      if (path === '/api/auth/me') return route.fulfill({ json: buyerProfile })
      if (path === '/api/config/registry') return route.fulfill({ json: mockRegistry })
      if (path === '/api/announcements') return route.fulfill({ json: [] })
      if (path === '/api/support/unread-summary') {
        return route.fulfill({ json: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 } })
      }
      if (path === '/api/notifications/unread-count' || path === '/api/orders/attention-count') {
        return route.fulfill({ json: { count: 0 } })
      }
      if (path === '/api/support/tickets/TK-DISC-E2E-1' && method === 'GET') {
        return route.fulfill({ json: makeTicket(messages) })
      }
      if (path === '/api/support/tickets/TK-DISC-E2E-1/read' && method === 'POST') {
        return route.fulfill({
          json: { ticketNo: 'TK-DISC-E2E-1', lastReadMessageId: messages[messages.length - 1].id, lastReadAt: new Date().toISOString() },
        })
      }
      if (path === '/api/support/tickets/TK-DISC-E2E-1/messages' && method === 'POST') {
        const raw = route.request().postData() ?? ''
        const bodyText = parseMultipartField(raw, 'body') ?? ''
        const disclosure = parseMultipartField(raw, 'aiDisclosureVersion')
        submittedVersions.push(disclosure)
        messages.push({ id: messages[messages.length - 1].id + 1, body: bodyText, aiDisclosureVersion: disclosure })
        return route.fulfill({ json: makeTicket(messages) })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'fixture' } } })
    },
  )

  const page = await context.newPage()
  await page.goto('/support/TK-DISC-E2E-1')
  const banner = page.getByTestId('cs-ai-disclosure-banner')
  await expect(banner).toBeVisible()

  const sendReply = async (text: string) => {
    const input = page.getByLabel('回复内容')
    await input.fill(text)
    const submitBtn = page.getByRole('button', { name: '发送回复' })
    // Trigger form submit directly when full-screen overlays cover viewport pointer events.
    await submitBtn.evaluate((btn: HTMLButtonElement) => btn.click())
    await expect.poll(() => submittedVersions.length, { timeout: 5_000 }).toBeGreaterThanOrEqual(messages.length - 1)
  }
  return { page, banner, submittedVersions, sendReply }
}

async function disclosurePixels(page: Page, banner: Locator) {
  const box = await banner.boundingBox()
  if (!box) throw new Error('Missing disclosure geometry')
  const png = await page.screenshot({ clip: {
    x: box.x + 2, y: box.y + 2, width: box.width - 4, height: box.height - 4,
  } })
  return page.evaluate(async (bytes) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: 'image/png' }))
    const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!
    ctx.drawImage(bitmap, 0, 0)
    const pixels = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data
    bitmap.close()
    let dark = 0
    for (let i = 0; i < pixels.length; i += 4) {
      if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) < 200) dark++
    }
    return { allWhite: pixels.every((channel) => channel === 255), dark }
  }, Array.from(png))
}

/**
 * Browser-only regression (R2 P1-03): verifies real Chromium layout, hit-testing,
 * and `getComputedStyle(el, '::before' | '::after')` occlusion detection for the
 * after-sales AI disclosure 2D viewport gate across both solid and pseudo-element overlays.
 */
test.describe('after-sales AI disclosure real-Chromium occlusion gate', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  for (const dpr of [1, 2, 3]) {
    test(`samples short repeats across disclosure text at DPR ${dpr}`, async ({ browser, baseURL }) => {
      const context = await browser.newContext({
        baseURL, deviceScaleFactor: dpr, viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
      })
      try {
        const { page, banner, sendReply, submittedVersions } = await openDisclosureTicket(context)
        const check = async (css: string, visible: boolean) => {
          await page.evaluate((paint) => {
            document.getElementById('phase-cover')?.remove()
            if (!paint) return
            const cover = document.createElement('div')
            cover.id = 'phase-cover'
            cover.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;' + paint
            document.body.append(cover)
          }, css)
          const { allWhite, dark } = await disclosurePixels(page, banner)
          expect(allWhite, css).toBe(!visible)
          if (visible) expect(dark, css).toBeGreaterThan(0)
          const index = submittedVersions.length
          await sendReply('周期遮挡回复' + index)
          await expect.poll(() => submittedVersions.length).toBe(index + 1)
          expect(submittedVersions[index], css).toBe(visible ? '1.2' : null)
        }
        for (const layer of ['background', 'mask']) {
          for (const horizontal of [false, true]) {
            const direction = horizontal ? 'left' : 'top'
            for (const pixels of [4, 3.6]) {
              const size = horizontal ? pixels / dpr + 'px 100%' : '100% ' + pixels / dpr + 'px'
              for (const offset of [0, 1 / dpr, 0.33]) {
                const css = (layer === 'mask' ? 'background:white;' : '')
                  + `${layer}:linear-gradient(to ${direction},white 75%,transparent 75%) repeat ${offset}px ${offset}px / ${size}`
                await check(css, true)
                if (offset === 0) await check(css.replaceAll('75%', '99%'), false)
              }
            }
          }
        }
        await check('', true)
        expect(submittedVersions).toHaveLength(33)
      } finally {
        await context.close()
      }
    })
  }

  test('blocks aiDisclosureVersion when covered by fixed, pointer-events:none, or opaque ::before overlay, then recovers', async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000)
    const context = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
      serviceWorkers: 'block',
    })
    try {
      const { page, banner, sendReply, submittedVersions } = await openDisclosureTicket(context)

      // 1. Unoccluded visible banner -> submits aiDisclosureVersion = "1.2"
      await sendReply('正常可见回复')
      await expect.poll(() => submittedVersions.length).toBe(1)
      expect(submittedVersions[0]).toBe('1.2')

      // 2. Opaque pointer-events:auto fixed overlay -> omits aiDisclosureVersion
      await page.evaluate(() => {
        const cover = document.createElement('div')
        cover.id = 'e2e-disc-cover'
        cover.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#fff;pointer-events:auto;'
        document.body.appendChild(cover)
      })
      await sendReply('实体顶层遮挡回复')
      await expect.poll(() => submittedVersions.length).toBe(2)
      expect(submittedVersions[1]).toBeNull()

      // 3. Opaque pointer-events:none solid DOM overlay -> omits aiDisclosureVersion
      await page.evaluate(() => {
        const cover = document.getElementById('e2e-disc-cover')
        if (cover) cover.style.pointerEvents = 'none'
      })
      await sendReply('穿透实体遮挡回复')
      await expect.poll(() => submittedVersions.length).toBe(3)
      expect(submittedVersions[2]).toBeNull()

      // 4. Transparent pointer-events:none host whose ::before paints opaque #fff -> omits aiDisclosureVersion (R2 P1-03)
      await page.evaluate(() => {
        document.getElementById('e2e-disc-cover')?.remove()
        const style = document.createElement('style')
        style.id = 'e2e-disc-pseudo-style'
        style.textContent = `
          #e2e-disc-pseudo-host {
            position: fixed;
            inset: 0;
            z-index: 2147483647;
            pointer-events: none;
            background: transparent;
          }
          #e2e-disc-pseudo-host::before {
            content: "";
            position: fixed;
            inset: 0;
            background: #ffffff;
          }
        `
        document.head.appendChild(style)
        const host = document.createElement('div')
        host.id = 'e2e-disc-pseudo-host'
        document.body.appendChild(host)
      })
      await sendReply('伪元素穿透遮挡回复')
      await expect.poll(() => submittedVersions.length).toBe(4)
      expect(submittedVersions[3]).toBeNull()

      // 5. Descendant node (`cs-ai-disclosure-notice`) ::before AND ::after opaque fixed cover -> omits aiDisclosureVersion (R3 P1-02)
      await page.evaluate(() => {
        document.getElementById('e2e-disc-pseudo-host')?.remove()
        document.getElementById('e2e-disc-pseudo-style')?.remove()
        const style = document.createElement('style')
        style.id = 'e2e-disc-child-before-style'
        style.textContent = `
          [data-testid="cs-ai-disclosure-notice"]::before {
            content: "";
            position: fixed;
            inset: 0;
            z-index: 2147483647;
            pointer-events: none;
            background: #ffffff;
          }
        `
        document.head.appendChild(style)
      })
      await sendReply('子节点before伪元素遮挡回复')
      await expect.poll(() => submittedVersions.length).toBe(5)
      expect(submittedVersions[4]).toBeNull()

      await page.evaluate(() => {
        document.getElementById('e2e-disc-child-before-style')?.remove()
        const style = document.createElement('style')
        style.id = 'e2e-disc-child-after-style'
        style.textContent = `
          [data-testid="cs-ai-disclosure-notice"]::after {
            content: "";
            position: fixed;
            inset: 0;
            z-index: 2147483647;
            pointer-events: none;
            background: #ffffff;
          }
        `
        document.head.appendChild(style)
      })
      await sendReply('子节点after伪元素遮挡回复')
      await expect.poll(() => submittedVersions.length).toBe(6)
      expect(submittedVersions[5]).toBeNull()

      // 6. R5 P1-02: solid opaque fixed pointer-events:none descendant inside banner -> omits aiDisclosureVersion
      await page.evaluate(() => {
        document.getElementById('e2e-disc-child-after-style')?.remove()
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]')
        if (!bannerEl) return
        const innerCover = document.createElement('div')
        innerCover.id = 'e2e-disc-inner-solid-cover'
        innerCover.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;background:#ffffff;'
        bannerEl.appendChild(innerCover)
      })
      await sendReply('内部实体子节点遮挡回复')
      await expect.poll(() => submittedVersions.length).toBe(7)
      expect(submittedVersions[6]).toBeNull()

      // 7. R5 P1-02: CSS filter:opacity(0) making banner fully invisible -> omits aiDisclosureVersion
      await page.evaluate(() => {
        document.getElementById('e2e-disc-inner-solid-cover')?.remove()
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        if (bannerEl) bannerEl.style.filter = 'opacity(0)'
      })
      await sendReply('滤镜完全透明回复')
      await expect.poll(() => submittedVersions.length).toBe(8)
      expect(submittedVersions[7]).toBeNull()

      // 8. R6 P1-01: direct content child filter:opacity(0) -> omits aiDisclosureVersion
      await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        if (bannerEl) {
          bannerEl.style.filter = ''
          const contentChild = bannerEl.firstElementChild as HTMLElement | null
          if (contentChild) contentChild.style.filter = 'opacity(0)'
        }
      })
      await sendReply('正文子节点滤镜透明回复')
      await expect.poll(() => submittedVersions.length).toBe(9)
      expect(submittedVersions[8]).toBeNull()

      // 9. R6 P1-01: host content-visibility:hidden -> omits aiDisclosureVersion
      await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        if (bannerEl) {
          const contentChild = bannerEl.firstElementChild as HTMLElement | null
          if (contentChild) contentChild.style.filter = ''
          bannerEl.style.setProperty('content-visibility', 'hidden')
        }
      })
      await sendReply('内容可见性隐藏回复')
      await expect.poll(() => submittedVersions.length).toBe(10)
      expect(submittedVersions[9]).toBeNull()

      // 10. R6 P1-01: host fully transparent mask-image -> omits aiDisclosureVersion
      await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        if (bannerEl) {
          bannerEl.style.removeProperty('content-visibility')
          bannerEl.style.setProperty('mask-image', 'linear-gradient(transparent, transparent)')
          bannerEl.style.setProperty('-webkit-mask-image', 'linear-gradient(transparent, transparent)')
        }
      })
      await sendReply('透明蒙版遮盖回复')
      await expect.poll(() => submittedVersions.length).toBe(11)
      expect(submittedVersions[10]).toBeNull()

      // 11. R7 P1-01 Scenario A: outer parent clipped to 4px height (only banner padding visible, all mandatory text clipped) -> omits aiDisclosureVersion
      await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        if (bannerEl) {
          bannerEl.style.removeProperty('mask-image')
          bannerEl.style.removeProperty('-webkit-mask-image')
          const parent = bannerEl.parentElement
          if (parent) {
            parent.style.height = '4px'
            parent.style.overflow = 'hidden'
          }
        }
      })
      await sendReply('外层裁切仅剩内边距回复')
      await expect.poll(() => submittedVersions.length).toBe(12)
      expect(submittedVersions[11]).toBeNull()

      // 12. R7/R8/R9/R10 P1-01: one-sided mixed-unit inset, calc() inset, off-element & bounding-box-overlapping
      // circle/ellipse/polygon/path clips with and without pointer-events:none, plus pointer-events:none control
      const r8r10Clips: Array<[string, string, string, string | null, number]> = [
        ['inset(0 100% 0 0)', '', '单侧inset裁切回复', null, 13],
        ['inset(0 calc(100% + 1px) 0 0)', '', 'calc-inset裁切回复', null, 14],
        ['circle(1px at -20px -20px)', '', '圆形离盒裁切回复', null, 15],
        ['ellipse(2px 2px at 150% 150%)', '', '椭圆离盒裁切回复', null, 16],
        ['path("M -50 -50 h 4 v 4 h -4 Z")', '', 'path离盒裁切回复', null, 17],
        ['path("M -50 -50 h 4 v 4 h -4 Z")', 'none', 'path离盒加穿透回复', null, 18],
        ['circle(1px at -20px -20px)', 'none', '圆形离盒加穿透回复', null, 19],
        ['circle(140px at -100px -100px)', '', '大圆角外裁切回复', null, 20],
        ['circle(140px at -100px -100px)', 'none', '大圆角外加穿透回复', null, 21],
        ['polygon(-100% -100%, 80% -100%, -100% 80%)', '', '三角形离盒裁切回复', null, 22],
        ['polygon(-100% -100%, 80% -100%, -100% 80%)', 'none', '三角形离盒加穿透回复', null, 23],
        ['inset(0 max(100%, 1px) 0 0)', 'none', 'max数学函数裁切回复', null, 24],
        ['inset(0 min(120%, 1000px) 0 0)', 'none', 'min数学函数裁切回复', null, 25],
        ['inset(0 clamp(1px, 100%, 1000px) 0 0)', 'none', 'clamp数学函数裁切回复', null, 26],
        ['inset(0 max(100% + 1px, 0px) 0 0)', 'none', 'max混合算术裁切回复', null, 27],
        ['inset(0 min(100% + 1px, 1000px) 0 0)', 'none', 'min混合算术裁切回复', null, 28],
        ['inset(0 clamp(0px, 100% + 1px, 1000px) 0 0)', 'none', 'clamp混合算术裁切回复', null, 29],
        ['inset(0 1px 0 0)', 'none', '1px可见矩形裁切对照回复', '1.2', 30],
        ['', 'none', '仅穿透无裁切对照回复', '1.2', 31],
      ]
      for (const [clipExpr, pointerEvents, label, expectedVersion, expectedLen] of r8r10Clips) {
        await page.evaluate(
          ({ expr, pe }) => {
            const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
            if (!bannerEl) return
            const parent = bannerEl.parentElement
            if (parent) {
              parent.style.height = ''
              parent.style.overflow = ''
            }
            const contentChild = bannerEl.firstElementChild as HTMLElement | null
            if (contentChild) {
              contentChild.style.clipPath = expr
              contentChild.style.pointerEvents = pe
            }
          },
          { expr: clipExpr, pe: pointerEvents },
        )
        await sendReply(label)
        await expect.poll(() => submittedVersions.length).toBe(expectedLen)
        expect(submittedVersions[expectedLen - 1], `${clipExpr}|pe=${pointerEvents}`).toBe(expectedVersion)
      }

      // 13. R11 P2-01 & R12 P1-03: banner host itself with pure `pointer-events:none` stays visible ('1.2'),
      // while BOTH an interactive top-layer overlay AND an ancestor's interactive/pointer-none `::after`
      // painted above the host MUST block submission (null).
      await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        if (!bannerEl) return
        const contentChild = bannerEl.firstElementChild as HTMLElement | null
        if (contentChild) {
          contentChild.style.clipPath = ''
          contentChild.style.pointerEvents = ''
        }
        bannerEl.style.pointerEvents = 'none'
      })
      await sendReply('宿主纯穿透可见对照回复')
      await expect.poll(() => submittedVersions.length).toBe(32)
      expect(submittedVersions[31]).toBe('1.2')

      await page.evaluate(() => {
        const cover = document.createElement('div')
        cover.id = 'e2e-disc-host-pe-cover'
        cover.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#fff;pointer-events:auto;'
        document.body.appendChild(cover)
      })
      await sendReply('宿主穿透被顶层遮挡回复')
      await expect.poll(() => submittedVersions.length).toBe(33)
      expect(submittedVersions[32]).toBeNull()

      // R12 P1-03: parent's interactive `::after` (`pointer-events:auto`) AND `pointer-events:none` cover over host
      await page.evaluate(() => {
        document.getElementById('e2e-disc-host-pe-cover')?.remove()
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        const parent = bannerEl?.parentElement
        if (!parent) return
        parent.setAttribute('data-e2e-parent-cover', 'auto')
        const style = document.createElement('style')
        style.id = 'e2e-disc-parent-after-style'
        style.textContent = `
          [data-e2e-parent-cover="auto"]::after {
            content: "";
            position: fixed;
            inset: 0;
            background: #ffffff;
            z-index: 2147483647;
            pointer-events: auto;
          }
          [data-e2e-parent-cover="none"]::after {
            content: "";
            position: fixed;
            inset: 0;
            background: #ffffff;
            z-index: 2147483647;
            pointer-events: none;
          }
        `
        document.head.appendChild(style)
      })
      await sendReply('宿主穿透被父级交互伪元素遮挡回复')
      await expect.poll(() => submittedVersions.length).toBe(34)
      expect(submittedVersions[33]).toBeNull()

      await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        bannerEl?.parentElement?.setAttribute('data-e2e-parent-cover', 'none')
      })
      await sendReply('宿主穿透被父级穿透伪元素遮挡回复')
      await expect.poll(() => submittedVersions.length).toBe(35)
      expect(submittedVersions[34]).toBeNull()

      // 14. R13 P1-01 & P1-02: transform-scaled `clip-path` + `pointer-events:none` AND off-box /
      // zero-width-stop / luminance-black CSS masks MUST omit `aiDisclosureVersion` while positive
      // controls (standalone `scaleX(2)` and in-box `mask-position: 0 0`) keep submitting `1.2`.
      await page.evaluate(() => {
        document.getElementById('e2e-disc-parent-after-style')?.remove()
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        bannerEl?.parentElement?.removeAttribute('data-e2e-parent-cover')
        if (!bannerEl) return
        bannerEl.style.pointerEvents = ''
        const contentChild = bannerEl.firstElementChild as HTMLElement | null
        if (!contentChild) return
        contentChild.style.transform = 'scaleX(2)'
        contentChild.style.transformOrigin = 'left top'
      })
      await sendReply('单独缩放可见对照回复')
      await expect.poll(() => submittedVersions.length).toBe(36)
      expect(submittedVersions[35]).toBe('1.2')

      await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        const contentChild = bannerEl?.firstElementChild as HTMLElement | null
        if (!contentChild) return
        contentChild.style.pointerEvents = 'none'
        contentChild.style.clipPath = 'inset(0 360px 0 0)'
      })
      await sendReply('缩放叠加穿透裁剪隐藏回复')
      await expect.poll(() => submittedVersions.length).toBe(37)
      expect(submittedVersions[36]).toBeNull()

      await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        const contentChild = bannerEl?.firstElementChild as HTMLElement | null
        if (!contentChild) return
        contentChild.style.transform = ''
        contentChild.style.transformOrigin = ''
        contentChild.style.pointerEvents = ''
      })
      await sendReply('单独裁剪隐藏回复')
      await expect.poll(() => submittedVersions.length).toBe(38)
      expect(submittedVersions[37]).toBeNull()

      await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        const contentChild = bannerEl?.firstElementChild as HTMLElement | null
        if (!contentChild) return
        contentChild.style.clipPath = ''
        contentChild.style.setProperty('mask-image', 'linear-gradient(black, black)')
        contentChild.style.setProperty('mask-repeat', 'no-repeat')
        contentChild.style.setProperty('mask-position', '1000px 0')
      })
      await sendReply('蒙版移出元素外部回复')
      await expect.poll(() => submittedVersions.length).toBe(39)
      expect(submittedVersions[38]).toBeNull()

      await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        const contentChild = bannerEl?.firstElementChild as HTMLElement | null
        if (!contentChild) return
        contentChild.style.setProperty('mask-position', '0 0')
      })
      await sendReply('蒙版归位可见对照回复')
      await expect.poll(() => submittedVersions.length).toBe(40)
      expect(submittedVersions[39]).toBe('1.2')

      await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        const contentChild = bannerEl?.firstElementChild as HTMLElement | null
        if (!contentChild) return
        contentChild.style.removeProperty('mask-repeat')
        contentChild.style.removeProperty('mask-position')
        contentChild.style.setProperty('mask-image', 'linear-gradient(to right, transparent 100%, black 100%)')
      })
      await sendReply('蒙版零宽停靠点隐藏回复')
      await expect.poll(() => submittedVersions.length).toBe(41)
      expect(submittedVersions[40]).toBeNull()

      await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        const contentChild = bannerEl?.firstElementChild as HTMLElement | null
        if (!contentChild) return
        contentChild.style.setProperty('mask-image', 'linear-gradient(black, black)')
        contentChild.style.setProperty('mask-mode', 'luminance')
      })
      await sendReply('亮度模式纯黑蒙版隐藏回复')
      await expect.poll(() => submittedVersions.length).toBe(42)
      expect(submittedVersions[41]).toBeNull()

      // 15. R14 P1-01 & P1-02: `mask-repeat: space` single-tile off-box degeneration AND disjoint mask
      // intervals intersected with `clip-path: inset(0 20%)` MUST omit `aiDisclosureVersion`, while
      // `mask-repeat: space` at `0 0`, disjoint mask alone, and `inset(0 20%)` alone keep submitting `1.2`.
      await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        const contentChild = bannerEl?.firstElementChild as HTMLElement | null
        if (!contentChild) return
        contentChild.style.removeProperty('mask-mode')
        contentChild.style.setProperty('mask-image', 'linear-gradient(black, black)')
        contentChild.style.setProperty('mask-repeat', 'space')
        contentChild.style.setProperty('mask-position', '1000px 0')
      })
      await sendReply('space单块蒙版移出元素回复')
      await expect.poll(() => submittedVersions.length).toBe(43)
      expect(submittedVersions[42]).toBeNull()

      await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        const contentChild = bannerEl?.firstElementChild as HTMLElement | null
        if (!contentChild) return
        contentChild.style.setProperty('mask-position', '0 0')
      })
      await sendReply('space单块蒙版归位可见对照回复')
      await expect.poll(() => submittedVersions.length).toBe(44)
      expect(submittedVersions[43]).toBe('1.2')

      await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        const contentChild = bannerEl?.firstElementChild as HTMLElement | null
        if (!contentChild) return
        contentChild.style.removeProperty('mask-repeat')
        contentChild.style.removeProperty('mask-position')
        contentChild.style.setProperty(
          'mask-image',
          'linear-gradient(to right, black 10%, transparent 10% 90%, black 90%)',
        )
        contentChild.style.clipPath = 'inset(0 20%)'
      })
      await sendReply('不连续蒙版叠加裁剪落入透明中段回复')
      await expect.poll(() => submittedVersions.length).toBe(45)
      expect(submittedVersions[44]).toBeNull()

      await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        const contentChild = bannerEl?.firstElementChild as HTMLElement | null
        if (!contentChild) return
        contentChild.style.clipPath = ''
      })
      await sendReply('仅不连续蒙版可见对照回复')
      await expect.poll(() => submittedVersions.length).toBe(46)
      expect(submittedVersions[45]).toBe('1.2')

      await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        const contentChild = bannerEl?.firstElementChild as HTMLElement | null
        if (!contentChild) return
        contentChild.style.removeProperty('mask-image')
        contentChild.style.clipPath = 'inset(0 20%)'
      })
      await sendReply('仅裁剪20%可见对照回复')
      await expect.poll(() => submittedVersions.length).toBe(47)
      expect(submittedVersions[46]).toBe('1.2')

      // 16. R15 P1-01 & P1-02: `mask-repeat: round` with `mask-position: 150px 0` + `clip-path: inset(0 65% 0 0)`
      // AND `mask-origin: content-box` with `padding: 32px 0; mask-position: 0 -51px` MUST omit `aiDisclosureVersion`,
      // while restoring `mask-position: 0 0` in both cases stays visible (`1.2`).
      await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        const contentChild = bannerEl?.firstElementChild as HTMLElement | null
        if (!contentChild) return
        contentChild.style.setProperty('mask-image', 'linear-gradient(to right, black 30%, transparent 30%)')
        contentChild.style.setProperty('mask-repeat', 'round')
        contentChild.style.setProperty('mask-position', '150px 0')
        contentChild.style.clipPath = 'inset(0 65% 0 0)'
      })
      await sendReply('round蒙版偏移叠加裁剪隐藏回复')
      await expect.poll(() => submittedVersions.length).toBe(48)
      expect(submittedVersions[47]).toBeNull()

      await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        const contentChild = bannerEl?.firstElementChild as HTMLElement | null
        if (!contentChild) return
        contentChild.style.setProperty('mask-position', '0 0')
      })
      await sendReply('round蒙版归位可见对照回复')
      await expect.poll(() => submittedVersions.length).toBe(49)
      expect(submittedVersions[48]).toBe('1.2')

      await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        const contentChild = bannerEl?.firstElementChild as HTMLElement | null
        if (!contentChild) return
        contentChild.style.clipPath = ''
        contentChild.style.padding = '32px 0'
        contentChild.style.setProperty('mask-origin', 'content-box')
        contentChild.style.setProperty('mask-image', 'linear-gradient(black, black)')
        contentChild.style.setProperty('mask-repeat', 'no-repeat')
        contentChild.style.setProperty('mask-position', '0 -51px')
      })
      await sendReply('content-box原点蒙版移出正文回复')
      await expect.poll(() => submittedVersions.length).toBe(50)
      expect(submittedVersions[49]).toBeNull()

      await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        const contentChild = bannerEl?.firstElementChild as HTMLElement | null
        if (!contentChild) return
        contentChild.style.setProperty('mask-position', '0 0')
      })
      await sendReply('content-box原点蒙版归位可见对照回复')
      await expect.poll(() => submittedVersions.length).toBe(51)
      expect(submittedVersions[50]).toBe('1.2')

      // 17. R16 P1-01 & P1-02: `mask-repeat: round` with absolute `px` gradient stops (`100px` on `240px`
      // rounded to `336px`) + `inset(0 50% 0 110px)`, AND transparent-background `pointer-events:none`
      // overlays using opaque `box-shadow: inset 0 0 0 100px white` or full-height solid `border-top`
      // MUST omit `aiDisclosureVersion`, while positive controls & removal recover `1.2`.
      await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        const contentChild = bannerEl?.firstElementChild as HTMLElement | null
        if (!contentChild) return
        contentChild.style.padding = ''
        contentChild.style.removeProperty('mask-origin')
        contentChild.style.removeProperty('mask-position')
        contentChild.style.setProperty('mask-image', 'linear-gradient(to right, black 100px, transparent 100px)')
        contentChild.style.setProperty('mask-size', '240px 100%')
        contentChild.style.setProperty('mask-repeat', 'round')
        contentChild.style.clipPath = 'inset(0 50% 0 110px)'
      })
      await sendReply('round绝对像素色标裁剪隐藏回复')
      await expect.poll(() => submittedVersions.length).toBe(52)
      expect(submittedVersions[51]).toBeNull()

      await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        const contentChild = bannerEl?.firstElementChild as HTMLElement | null
        if (!contentChild) return
        contentChild.style.clipPath = 'inset(0 75% 0 0)'
      })
      await sendReply('round绝对像素色标可见对照回复')
      await expect.poll(() => submittedVersions.length).toBe(53)
      expect(submittedVersions[52]).toBe('1.2')

      await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        const contentChild = bannerEl?.firstElementChild as HTMLElement | null
        if (contentChild) {
          contentChild.style.clipPath = ''
          contentChild.style.removeProperty('mask-image')
          contentChild.style.removeProperty('mask-size')
          contentChild.style.removeProperty('mask-repeat')
        }
        if (!bannerEl) return
        const br = bannerEl.getBoundingClientRect()
        const cover = document.createElement('div')
        cover.id = 'e2e-disc-inset-shadow-cover'
        cover.style.cssText = `position:fixed;left:0;top:${br.top}px;width:100vw;height:${Math.ceil(br.height)}px;background:transparent;box-shadow:inset 0 0 0 100px white;pointer-events:none;z-index:2147483647;`
        document.body.appendChild(cover)
      })
      await sendReply('透明背景内阴影遮挡回复')
      await expect.poll(() => submittedVersions.length).toBe(54)
      expect(submittedVersions[53]).toBeNull()

      await page.evaluate(() => {
        document.getElementById('e2e-disc-inset-shadow-cover')?.remove()
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        if (!bannerEl) return
        const br = bannerEl.getBoundingClientRect()
        const h = Math.ceil(br.height)
        const cover = document.createElement('div')
        cover.id = 'e2e-disc-border-cover'
        cover.style.cssText = `position:fixed;left:0;top:${br.top}px;width:100vw;height:${h}px;box-sizing:border-box;background:transparent;border-top:${h}px solid white;pointer-events:none;z-index:2147483647;`
        document.body.appendChild(cover)
      })
      await sendReply('透明背景实色边框遮挡回复')
      await expect.poll(() => submittedVersions.length).toBe(55)
      expect(submittedVersions[54]).toBeNull()

      // 18. R17 P1-01: real Chromium regression for:
      //  - 1px fixed element with outset `box-shadow: 0 0 0 100vmax white` (`pointer-events: none` & `auto`),
      //  - 85px white `border-top` with `transform: scaleY(10); transform-origin: 0 0` AND CSS `scale: 1 10`,
      //  - `html::after` fullscreen transparent background with `box-shadow: inset 0 0 0 100vmax white`,
      //  - transformed parent `div { transform: scaleY(10) }` with `::after` white `border-top`,
      //  - 1px fixed element with `outline: 100vmax solid white`.
      await page.evaluate(() => {
        document.getElementById('e2e-disc-border-cover')?.remove()
        const cover = document.createElement('div')
        cover.id = 'e2e-disc-r17-outset-shadow'
        cover.style.cssText =
          'position:fixed;left:0;top:0;width:100vw;height:1px;background:transparent;box-shadow:0 0 0 100vmax white;pointer-events:none;z-index:2147483647;'
        document.body.appendChild(cover)
      })
      await sendReply('1px固定元素外阴影遮挡回复')
      await expect.poll(() => submittedVersions.length).toBe(56)
      expect(submittedVersions[55]).toBeNull()

      await page.evaluate(() => {
        const cover = document.getElementById('e2e-disc-r17-outset-shadow') as HTMLElement | null
        if (cover) cover.style.pointerEvents = 'auto'
      })
      await sendReply('1px交互元素外阴影遮挡回复')
      await expect.poll(() => submittedVersions.length).toBe(57)
      expect(submittedVersions[56]).toBeNull()

      await page.evaluate(() => {
        document.getElementById('e2e-disc-r17-outset-shadow')?.remove()
        const cover = document.createElement('div')
        cover.id = 'e2e-disc-r17-scaled-border'
        cover.style.cssText =
          'position:fixed;left:0;top:0;width:100vw;height:85px;box-sizing:border-box;background:transparent;border-top:85px solid white;transform:scaleY(10);transform-origin:0 0;pointer-events:none;z-index:2147483647;'
        document.body.appendChild(cover)
      })
      await sendReply('缩放上边框全屏遮挡回复')
      await expect.poll(() => submittedVersions.length).toBe(58)
      expect(submittedVersions[57]).toBeNull()

      await page.evaluate(() => {
        const cover = document.getElementById('e2e-disc-r17-scaled-border') as HTMLElement | null
        if (cover) {
          cover.style.transform = ''
          cover.style.setProperty('scale', '1 10')
        }
      })
      await sendReply('独立scale属性缩放上边框遮挡回复')
      await expect.poll(() => submittedVersions.length).toBe(59)
      expect(submittedVersions[58]).toBeNull()

      await page.evaluate(() => {
        document.getElementById('e2e-disc-r17-scaled-border')?.remove()
        const styleEl = document.createElement('style')
        styleEl.id = 'e2e-disc-r17-root-after-style'
        styleEl.textContent =
          'html::after { content: ""; position: fixed; inset: 0; background: transparent; box-shadow: inset 0 0 0 100vmax white; pointer-events: none; z-index: 2147483647; }'
        document.head.appendChild(styleEl)
      })
      await sendReply('html伪元素内阴影全屏遮挡回复')
      await expect.poll(() => submittedVersions.length).toBe(60)
      expect(submittedVersions[59]).toBeNull()

      await page.evaluate(() => {
        document.getElementById('e2e-disc-r17-root-after-style')?.remove()
        const styleEl = document.createElement('style')
        styleEl.id = 'e2e-disc-r17-scaled-parent-after-style'
        styleEl.textContent =
          '#e2e-disc-r17-scaled-parent::after { content: ""; position: absolute; inset: 0; box-sizing: border-box; background: transparent; border-top: 85px solid white; pointer-events: none; }'
        document.head.appendChild(styleEl)
        const host = document.createElement('div')
        host.id = 'e2e-disc-r17-scaled-parent'
        host.style.cssText =
          'position:fixed;left:0;top:0;width:100vw;height:85px;background:transparent;transform:scaleY(10);transform-origin:0 0;pointer-events:none;z-index:2147483647;'
        document.body.appendChild(host)
      })
      await sendReply('缩放父级伪元素上边框遮挡回复')
      await expect.poll(() => submittedVersions.length).toBe(61)
      expect(submittedVersions[60]).toBeNull()

      await page.evaluate(() => {
        document.getElementById('e2e-disc-r17-scaled-parent')?.remove()
        document.getElementById('e2e-disc-r17-scaled-parent-after-style')?.remove()
        const cover = document.createElement('div')
        cover.id = 'e2e-disc-r17-outline'
        cover.style.cssText =
          'position:fixed;left:0;top:0;width:100vw;height:1px;background:transparent;outline:100vmax solid white;pointer-events:none;z-index:2147483647;'
        document.body.appendChild(cover)
      })
      await sendReply('1px固定元素外轮廓遮挡回复')
      await expect.poll(() => submittedVersions.length).toBe(62)
      expect(submittedVersions[61]).toBeNull()

      // 19. Remove all overlays/filters/masks/clips -> recovers and submits aiDisclosureVersion = "1.2"
      await page.evaluate(() => {
        document.getElementById('e2e-disc-r17-outline')?.remove()
        const bannerEl = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        const contentChild = bannerEl?.firstElementChild as HTMLElement | null
        if (contentChild) {
          contentChild.style.clipPath = ''
          contentChild.style.padding = ''
          contentChild.style.removeProperty('mask-origin')
          contentChild.style.removeProperty('mask-image')
          contentChild.style.removeProperty('mask-mode')
          contentChild.style.removeProperty('mask-repeat')
          contentChild.style.removeProperty('mask-size')
          contentChild.style.removeProperty('mask-position')
        }
      })
      await sendReply('移除遮挡恢复可见回复')
      await expect.poll(() => submittedVersions.length).toBe(63)
      expect(submittedVersions[62]).toBe('1.2')

      // R18 P1-01. Explicit image widths paint even with no ordinary CSS border. Check the
      // actual multipart field after each change, including paint outside the hit-test box.
      const white = 'linear-gradient(white, white)'
      const fixedBand = (offset: number) => `top:99px;height:62px;background:${white} fixed no-repeat 0 ${offset}px / 100% 62px`
      const imageCases = [
        ['无边框中心填充', 'div', `border-image:${white} fill 0`, null],
        ['全透明边框图像', 'div', 'border-image:linear-gradient(transparent, transparent) fill 0', '1.2'],
        ['透明背景渐变', 'div', 'background-image:linear-gradient(transparent, transparent)', '1.2'],
        ['实色背景渐变', 'div', `background-image:${white}`, null],
        ['空心窄边带', 'div', `border-image:${white} 10 / 1px`, '1.2'],
        ['显式像素边带', 'div', `border-image:${white} 10 / 100vh 0 0`, null],
        ['百分比边带', 'div', `border-image:${white} 10 / 100% 0 0`, null],
        ['缩放边带', 'div', `height:85px;bottom:auto;transform-origin:0 0;transform:scaleY(10);border-image:${white} 10 / 85px 0 0`, null],
        ['边框图像外扩填充', 'div', `bottom:auto;height:1px;border-image:${white} fill 0 / 0 / 0 0 100vh`, null],
        ['可交互元素外扩边带', 'div', `pointer-events:auto;bottom:auto;height:1px;border-image:${white} 10 / 0 0 100vh / 0 0 100vh`, null],
        ['根伪元素填充', 'html::after', `border-image:${white} fill 0`, null],
        ['主体伪元素填充', 'body::before', `border-image:${white} fill 0`, null],
        ['百分比切片自动宽度', 'div', `border-image:${white} 100% 0 0 / auto`, null],
        ['空中心零边宽', 'div', `border-image:${white} fill 100% / 0`, '1.2'],
        ['空中心窄边带', 'div', `border-image:${white} fill 60% / 1px`, '1.2'],
        ['零切片空目标', 'div', `border-image:${white} fill 0 / 100% 0 0`, '1.2'],
        ['裁空背景', 'div', 'background:white;clip-path:inset(100%)', '1.2'],
        ['圆形裁空', 'div', 'background:white;clip-path:circle(0)', '1.2'],
        ['伪元素裁空', 'html::after', 'background:white;clip-path:inset(100%)', '1.2'],
        ['透明蒙版', 'div', 'background:white;mask-image:linear-gradient(transparent,transparent)', '1.2'],
        ['移除边框图像', '', '', '1.2'],
        ['伪元素内容实色渐变', 'body::after', `content:${white}`, null],
        ['伪元素内容透明渐变', 'body::after', 'content:linear-gradient(transparent, transparent)', '1.2'],
        ['伪元素内容滤镜透明', 'body::after', 'content:radial-gradient(white,white);filter:opacity(0)', '1.2'],
        ['伪元素内容裁空', 'body::after', 'content:conic-gradient(white,white);clip-path:inset(100%)', '1.2'],
        ['移除伪元素内容', '', '', '1.2'],
        ['左上角圆形', 'div', 'background:white;clip-path:circle(2px at 0 0)', '1.2'],
        ['全屏圆形', 'div', 'background:white;clip-path:circle(2000px at 0 0)', null],
        ['左上角单块背景', 'div', `background:${white} no-repeat 0 0 / 2px 2px`, '1.2'],
        ['零尺寸背景', 'div', `background:${white} no-repeat 0 0 / 0 0`, '1.2'],
        ['全屏单块背景', 'div', `background:${white} no-repeat 0 0 / 100% 100%`, null],
        ['单轴平铺背景', 'div', `background:${white} repeat-x 0 0 / 2px 2px`, '1.2'],
        ['多层背景', 'div', `background:${white} no-repeat 0 0 / 2px 2px, ${white} no-repeat 0 0 / 100% 100%`, null],
        ['空文本背景', 'div', 'background:white;background-clip:text', '1.2'],
        ['空伪元素文本背景', 'body::after', 'background:white;-webkit-background-clip:text', '1.2'],
        ['小圆裁掉外扩边框', 'div', `bottom:auto;height:1px;border-image:${white} fill 0 / 0 / 0 0 100vh;clip-path:circle(2px at 0 0)`, '1.2'],
        ['大圆保留外扩边框', 'div', `bottom:auto;height:1px;border-image:${white} fill 0 / 0 / 0 0 100vh;clip-path:circle(2000px at 0 0)`, null],
        ['移除背景', '', '', '1.2'],
        ['半像素双轴平铺', 'div', `background:${white} repeat 0 0 / 0.5px 0.5px`, null],
        ['半像素宽平铺', 'div', `background:${white} repeat 0 0 / 0.5px 4px`, null],
        ['半像素高平铺', 'div', `background:${white} repeat 0 0 / 4px 0.5px`, null],
        ['伪元素半像素平铺', 'body::after', `background:${white} repeat 0 0 / 0.5px 0.5px`, null],
        ['零尺寸平铺', 'div', `background:${white} repeat 0 0 / 0 0`, '1.2'],
        ['半像素不重复', 'div', `background:${white} no-repeat 0 0 / 0.5px 0.5px`, '1.2'],
        ['移除半像素遮挡', '', '', '1.2'],
        ['零面积白色色标', 'div', 'background:linear-gradient(white 0%,transparent 0%)', '1.2'],
        ['末尾零面积白色色标', 'div', 'background:linear-gradient(transparent 100%,white 100%)', '1.2'],
        ['顶部一像素白色', 'div', 'background:linear-gradient(white 1px,transparent 1px)', '1.2'],
        ['左侧一像素白色', 'div', 'background:linear-gradient(to right,white 1px,transparent 1px)', '1.2'],
        ['伪元素零面积内容', 'body::after', 'content:linear-gradient(white 0%,transparent 0%)', '1.2'],
        ['伪元素顶部一像素内容', 'body::after', 'content:linear-gradient(white 1px,transparent 1px)', '1.2'],
        ['边框图像零面积色标', 'div', 'border-image:linear-gradient(white 0%,transparent 0%) fill 0', '1.2'],
        ['全屏实色区间', 'div', 'background:linear-gradient(white 100%,transparent 100%)', null],
        ['伪元素全屏实色区间', 'body::after', 'content:linear-gradient(white 100%,transparent 100%)', null],
        ['单像素实色条平铺', 'div', 'background:linear-gradient(white 1px,transparent 1px) repeat 0 0 / 100% 1px', null],
        ['移除色标遮挡', '', '', '1.2'],
        ['半像素蒙版', 'div', `background:white;mask:${white} repeat 0 0 / 100% 0.5px`, null],
        ['四分之三像素蒙版', 'div', `background:white;mask:${white} repeat 0 0 / 100% 0.75px`, null],
        ['零点九像素蒙版', 'div', `background:white;mask:${white} repeat 0 0 / 100% 0.9px`, null],
        ['双轴亚像素蒙版', 'div', `background:white;mask:${white} repeat 0 0 / 0.8px 0.8px`, null],
        ['一像素蒙版', 'div', `background:white;mask:${white} repeat 0 0 / 100% 1px`, null],
        ['伪元素半像素蒙版', 'body::after', `background:white;mask:${white} repeat 0 0 / 100% 0.5px`, null],
        ['零尺寸蒙版', 'div', `background:white;mask:${white} repeat 0 0 / 0 0`, '1.2'],
        ['零宽蒙版', 'div', `background:white;mask:${white} repeat 0 0 / 0 100%`, '1.2'],
        ['零高蒙版', 'div', `background:white;mask:${white} repeat 0 0 / 100% 0`, '1.2'],
        ['移除亚像素蒙版', '', '', '1.2'],
        ['自身 Z 变换固定背景', 'div', `transform:translateZ(0);${fixedBand(0)}`, null],
        ['自身 X 变换固定背景', 'div', `transform:translateX(0);${fixedBand(0)}`, null],
        ['自身 Y 变换偏移背景', 'div', `transform:translateY(0);${fixedBand(99)}`, '1.2'],
        ['无变换视口固定背景', 'div', fixedBand(0), '1.2'],
        ['伪元素自身变换背景', 'body::after', `transform:translateX(0);${fixedBand(0)}`, null],
        ['伪元素自身变换偏移', 'body::after', `transform:translateY(0);${fixedBand(99)}`, '1.2'],
        ['移除变换固定背景', '', '', '1.2'],
        ['固定背景零面积', 'div', 'background:linear-gradient(white 0%,transparent 0%) fixed', '1.2'],
        ['固定背景顶部一像素', 'div', 'background:linear-gradient(white 1px,transparent 1px) fixed', '1.2'],
        ['局部背景零面积', 'div', 'background:linear-gradient(white 0%,transparent 0%) local', '1.2'],
        ['固定背景全屏', 'div', `background:${white} fixed`, null],
        ['局部背景全屏', 'div', `background:${white} local`, null],
        ['移除固定背景', '', '', '1.2'],
        ['背景零模糊', 'div', 'backdrop-filter:blur(0px)', '1.2'],
        ['背景原亮度', 'div', 'backdrop-filter:brightness(1)', '1.2'],
        ['组合恒等滤镜', 'div', 'backdrop-filter:contrast(100%) saturate(1) hue-rotate(0deg) opacity(1)', '1.2'],
        ['有效模糊', 'div', 'backdrop-filter:blur(12px)', null],
        ['移除背景滤镜', '', '', '1.2'],
      ] as const
      for (const [label, selector, paint, version] of imageCases) {
        await page.evaluate(({ selector, paint }) => {
          document.getElementById('e2e-disc-image')?.remove()
          if (!selector) return
          const css = 'position:fixed;inset:0;background:transparent;pointer-events:none;z-index:2147483647;' + paint
          const cover = document.createElement(selector === 'div' ? 'div' : 'style')
          cover.id = 'e2e-disc-image'
          if (selector === 'div') cover.style.cssText = css
          else cover.textContent = selector + ' { content:"";' + css + ' }'
          document.body.appendChild(cover)
        }, { selector, paint })
        const index = submittedVersions.length
        await sendReply(label + '回复')
        await expect.poll(() => submittedVersions.length).toBe(index + 1)
        expect(submittedVersions[index], label).toBe(version)
      }

      // Check the actual composited pixels as well as the submitted field.
      // A positioned ancestor starts at y=40, distinct from both the image
      // owner at y=99 and the viewport. This detects choosing the wrong box.
      type PixelOptions = { ancestor?: string; pseudo?: boolean; allWhite?: boolean }
      const pixelCases: Array<[string, string, boolean, PixelOptions?]> = []
      for (const [size, stop, covered] of [
        [0.5, 40, false], [0.8, 40, false], [0.8, 60, true], [0.8, 80, true],
        [1, 40, false], [1, 60, true], [1.25, 60, false], [1.5, 60, false],
        [1.8, 40, false], [1.8, 80, true],
        [1.8, 74, false], [1.8, 75, true], [1.8, 76, true], [1.5, 75, false],
        [0.65, 50, true], [0.75, 50, false],
        [0.8, '0.39px', false], [0.8, '0.4px', true], [1.2, '0.88px', false], [1.2, '0.9px', true],
        [1.6, '1.2px', true], [1.4, '1.05px', true], [0.7, '0.35px', true],
        [0.8, 'calc(25% + 0.19px)', false], [0.8, 'calc(25% + 0.2px)', true],
      ] as const) {
        const position = typeof stop === 'number' ? stop + '%' : stop
        const band = `linear-gradient(white ${position},transparent ${position}) repeat 0 0 / 100% ${size}px`
        pixelCases.push([`背景 ${size}px ${position}`, 'background:' + band, covered])
        pixelCases.push([`蒙版 ${size}px ${position}`, 'background:white;mask:' + band, covered])
      }
      for (const dir of ['bottom', 'top', 'right', 'left']) {
        const size = dir === 'left' || dir === 'right' ? '1px 100%' : '100% 1px'
        for (const [stops, covered] of [
          ['transparent 0.5px,white 0.5px', true], ['white 0.5px,transparent 0.5px', false],
        ] as const) {
          const band = `linear-gradient(to ${dir},${stops}) repeat 0 0 / ${size}`
          pixelCases.push([`背景 ${dir} ${stops}`, 'background:' + band, covered])
          pixelCases.push([`蒙版 ${dir} ${stops}`, 'background:white;mask:' + band, covered])
        }
      }
      pixelCases.push(['移除平铺渐变', '', false])
      const replacement = 'width:100vw;height:100vh;content:'
      const svg = encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="390" height="844"><rect width="100%" height="100%" fill="white"/></svg>')
      const whiteGradient = 'linear-gradient(white,white)'
      const fade = (a: string, b: string) => replacement + `-webkit-cross-fade(${a}, ${b}, 50%)`
      for (const pseudo of [false, true]) {
        const image = `url("data:image/svg+xml,${svg}#${pseudo ? 'pseudo' : 'element'}")`
        for (const [label, paint] of [
          ['渐变', fade(whiteGradient, whiteGradient)], ['SVG', fade(image, image)],
        ]) {
          const name = (pseudo ? '伪元素' : '普通元素') + label + '交叉淡化'
          // Chromium gives a generated cross-fade of two intrinsic-less
          // gradients zero intrinsic size. The gate still treats it as
          // possible paint. Check actual gradient coverage with a sized SVG below.
          pixelCases.push([name, paint, true, { pseudo, allWhite: !pseudo || label === 'SVG' }])
          pixelCases.push([name + '滤镜透明', paint + ';filter:opacity(0)', false, { pseudo }])
        }
        pixelCases.push(['移除交叉淡化图像', '', false])
      }
      const doubleSize = svg.replace('390', '780').replace('844', '1688')
      const mixed = fade(whiteGradient, `url("data:image/svg+xml,${doubleSize}")`)
      pixelCases.push(
        ['伪元素渐变与 SVG 交叉淡化', mixed, true, { pseudo: true }],
        ['伪元素混合图像滤镜透明', mixed + ';filter:opacity(0)', false, { pseudo: true }],
        ['移除混合图像', '', false],
      )
      pixelCases.push(
        ['普通元素白色渐变', replacement + 'linear-gradient(white,white)', true],
        ['普通元素白色图片', replacement + `url("data:image/svg+xml,${svg}")`, true],
        ['普通元素透明渐变', replacement + 'linear-gradient(transparent,transparent)', false],
        ['普通元素文字', replacement + '"linear-gradient(white,white)"', false],
        ['普通元素裁空', replacement + 'linear-gradient(white,white);clip-path:inset(100%)', false],
        ['普通元素滤镜透明', replacement + 'linear-gradient(white,white);filter:opacity(0)', false],
        ['普通元素局部渐变', replacement + 'linear-gradient(white 60px,transparent 60px)', false],
        ['移除替换图片', '', false],
      )
      for (const [property, local, testAncestor] of [
        ['transform:translateX(0)', true, true], ['scale:1', true], ['rotate:0deg', true],
        ['translate:0px', true], ['will-change:transform', true], ['filter:blur(0px)', false, true],
        ['contain:paint', false, true], ['perspective:500px', false, true],
        ['will-change:filter', false], ['backdrop-filter:blur(0px)', false],
        ['will-change:perspective', true, true], ['offset-path:path("M0 0 L0 0");offset-anchor:0 0', true, true],
        ['will-change:offset-path', true, true], ['will-change:offset-position', true, true],
        ['will-change:transform-style', true, true], ['offset-position:0 0', true, true],
        ['will-change:offset-distance', false], ['will-change:offset-rotate', false],
      ] as const) {
        for (const offset of [0, 99]) {
          const covered = local ? offset === 0 : offset === 99
          const label = property + ' at ' + offset
          pixelCases.push([label, property + ';' + fixedBand(offset), covered])
          if (testAncestor) pixelCases.push(['祖先 ' + label, fixedBand(offset), covered, { ancestor: property }])
        }
      }
      pixelCases.push(['移除固定背景定位属性', '', false])
      for (const [label, paint, covered, options] of pixelCases) {
        const { ancestor, pseudo, allWhite: expectedWhite = covered } = options ?? {}
        await page.evaluate(({ paint, ancestor, pseudo }) => {
          document.getElementById('e2e-disc-pixel')?.remove()
          if (!paint) return
          const cover = document.createElement('div')
          const host = ancestor ? document.createElement('section') : cover
          const overlay = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;'
          if (pseudo) {
            const rule = document.createElement('style')
            rule.id = 'e2e-disc-pixel'
            rule.textContent = 'html::after {' + overlay + paint + '}'
            document.head.append(rule)
            return
          }
          host.id = 'e2e-disc-pixel'
          cover.style.cssText = overlay + paint
          if (ancestor) {
            host.style.cssText = overlay + 'top:40px;' + ancestor
            cover.style.position = 'absolute'
            cover.style.top = '59px'
            host.append(cover)
          }
          document.body.append(host)
        }, { paint, ancestor, pseudo })
        const { allWhite } = await disclosurePixels(page, banner)
        expect(allWhite, label + ' pixels').toBe(expectedWhite)
        const index = submittedVersions.length
        await sendReply(label + '回复')
        await expect.poll(() => submittedVersions.length).toBe(index + 1)
        expect(submittedVersions[index], label).toBe(covered ? null : '1.2')
      }

      for (const [kind, version] of [
        ['hidden', '1.2'], ['hidden-overridden', null],
        ['contents-opacity', null], ['removed', '1.2'], ['contents-clip', null], ['removed', '1.2'],
        ['shadow', null], ['shadow-clipped', '1.2'], ['shadow-behind', '1.2'],
        ['popover', null], ['popover-transparent', '1.2'], ['popover-clipped', '1.2'],
        ['shadow-popover', null], ['popover-border', null], ['popover-body', null], ['removed', '1.2'],
      ] as const) {
        await page.evaluate((kind) => {
          document.getElementById('e2e-disc-host')?.remove()
          if (kind === 'removed') return
          const host = document.createElement('div')
          host.id = 'e2e-disc-host'
          document.body.appendChild(host)
          const root = kind.startsWith('shadow') ? host.attachShadow({ mode: 'open' }) : host
          const cover = document.createElement('div')
          root.appendChild(cover)
          if (!kind.includes('popover')) {
            cover.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;background:white'
            if (kind.startsWith('hidden')) {
              host.hidden = true
              if (kind === 'hidden-overridden') host.style.setProperty('display', 'block', 'important')
              if (Boolean(cover.getClientRects().length) !== (kind === 'hidden-overridden')) {
                throw new Error('unexpected hidden host layout')
              }
            }
            if (kind === 'contents-opacity') host.style.cssText = 'display:contents;opacity:0'
            if (kind === 'contents-clip') host.style.cssText = 'display:contents;clip-path:inset(100%)'
            if (kind === 'shadow-clipped') host.style.clipPath = 'inset(100%)'
            if (kind === 'shadow-behind') host.style.cssText = 'position:relative;z-index:-1'
            return
          }
          cover.setAttribute('popover', 'manual')
          cover.style.cssText = 'position:fixed;inset:0 auto auto 0;width:1px;height:1px;margin:0;padding:0;border:0;pointer-events:none;z-index:-1'
          const style = document.createElement('style')
          let paint = 'background:white'
          if (kind === 'popover-transparent' || kind === 'popover-body') paint = 'background:transparent'
          if (kind === 'popover-clipped') paint += ';clip-path:inset(100%)'
          if (kind === 'popover-border') paint = 'border-image:linear-gradient(white,white) fill 0'
          if (kind === 'popover-body') cover.style.cssText += ';width:100vw;height:100vh;background:white'
          style.textContent = '[popover]::backdrop {pointer-events:none;' + paint + '}'
          root.appendChild(style)
          cover.showPopover()
          if (!cover.matches(':popover-open')) throw new Error('popover did not enter the top layer')
        }, kind)
        const index = submittedVersions.length
        await sendReply(kind + '遮挡测试')
        await expect.poll(() => submittedVersions.length).toBe(index + 1)
        expect(submittedVersions[index], kind).toBe(version)
      }
      expect(submittedVersions).toHaveLength(308)
    } finally {
      await context.close()
    }
  })
})
