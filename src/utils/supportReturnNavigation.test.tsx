import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAuthSessionScopeKey } from '../auth/sessionContext'
import { peekPendingOrder, rememberPendingOrder } from '../domain/recharge/returnState'
import SupportBackLink from '../components/support/SupportBackLink'
import { useAppStore } from '../stores/appStore'
import {
  DEFAULT_PRESALES_RETURN,
  DEFAULT_TICKET_RETURN,
  buildDesktopRailSwitchReturnState,
  buildForwardedSupportReturnState,
  executeSupportBackNavigation,
  isBareSupportInboxPath,
  isBuyerSupportEntryRoute,
  navigateBackFromProduct,
  prepareSupportReturnStateForPush,
  resolveCanonicalSupportOrigin,
  resolveSupportReturnTarget,
  setHistoryIdxReaderForTests,
} from './supportReturnNavigation'

const VALID_GUID = '11111111-2222-4333-8444-555555555555'

function makeJwt(userId: number, sid: string): string {
  const payload = btoa(JSON.stringify({ userId, sid, exp: Math.floor(Date.now() / 1000) + 3600 }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
  return `eyJhbGciOiJIUzI1NiJ9.${payload}.sig`
}

describe('supportReturnNavigation unit & security boundaries', () => {
  beforeEach(() => {
    setHistoryIdxReaderForTests(null)
    sessionStorage.clear()
    window.history.replaceState(null, '', '/')
  })

  afterEach(() => {
    setHistoryIdxReaderForTests(null)
    vi.restoreAllMocks()
  })

  it('validates exact allowlisted origins, strips sensitive params, and derives canonical labels', () => {
    expect(resolveCanonicalSupportOrigin('/')).toEqual({
      returnTo: '/',
      returnLabel: '返回商城',
      isSupportList: false,
    })
    expect(resolveCanonicalSupportOrigin(`/product/42?offerId=7&xboardAccountLinkId=${VALID_GUID}`)).toEqual({
      returnTo: '/product/42',
      returnLabel: '返回商品详情',
      isSupportList: false,
    })
    expect(resolveCanonicalSupportOrigin('/shops/10')).toEqual({
      returnTo: '/shops/10',
      returnLabel: '返回店铺',
      isSupportList: false,
    })
    expect(resolveCanonicalSupportOrigin('/support?channel=pre_sales&status=active&unreadOnly=true', '返回客服消息')).toEqual({
      returnTo: '/support?channel=pre_sales&status=active&unreadOnly=true',
      returnLabel: '返回客服消息',
      isSupportList: true,
    })
    expect(resolveCanonicalSupportOrigin('/orders?tab=active&focus=50&focusReview=9')).toEqual({
      returnTo: '/orders?tab=active',
      returnLabel: '返回我的订单',
      isSupportList: false,
    })
    expect(resolveCanonicalSupportOrigin('/profile?tab=orders')).toEqual({
      returnTo: '/profile?tab=orders',
      returnLabel: '返回个人中心',
      isSupportList: false,
    })
    expect(resolveCanonicalSupportOrigin('/notifications')).toEqual({
      returnTo: '/notifications',
      returnLabel: '返回消息中心',
      isSupportList: false,
    })
    expect(resolveCanonicalSupportOrigin('/recharge?history=1')).toEqual({
      returnTo: '/recharge?history=1',
      returnLabel: '返回充值',
      isSupportList: false,
    })
    expect(resolveCanonicalSupportOrigin('/merchant/workbench')).toEqual({
      returnTo: '/merchant/workbench',
      returnLabel: '返回商家中心',
      isSupportList: false,
    })
    expect(resolveCanonicalSupportOrigin('/merchant/workbench?view=urgent')).toEqual({
      returnTo: '/merchant/workbench?view=urgent',
      returnLabel: '返回商家中心',
      isSupportList: false,
    })
    expect(resolveCanonicalSupportOrigin('/merchant/promotions?view=records')).toEqual({
      returnTo: '/merchant/promotions?view=records',
      returnLabel: '返回商家中心',
      isSupportList: false,
    })
    expect(resolveCanonicalSupportOrigin('/merchant?availabilityProductId=12&offerId=5')).toEqual({
      returnTo: '/merchant',
      returnLabel: '返回商家中心',
      isSupportList: false,
    })
    expect(resolveCanonicalSupportOrigin('/merchant/reviews?focus=5')).toEqual({
      returnTo: '/merchant/reviews',
      returnLabel: '返回商家中心',
      isSupportList: false,
    })
    expect(resolveCanonicalSupportOrigin('/merchant/customer-service')).toEqual({
      returnTo: '/merchant/customer-service',
      returnLabel: '返回商家中心',
      isSupportList: false,
    })
    expect(resolveCanonicalSupportOrigin('/merchant-support?ticket=TK-9')).toEqual({
      returnTo: '/merchant-support',
      returnLabel: '返回客服工作台',
      isSupportList: false,
    })
    // Nested recharge returnTo strips account-bound xboardAccountLinkId while keeping valid offerId.
    const nestedDirtyProduct = encodeURIComponent(`/product/42?offerId=7&xboardAccountLinkId=${VALID_GUID}`)
    const nestedCleanProduct = encodeURIComponent('/product/42?offerId=7')
    expect(resolveCanonicalSupportOrigin(`/recharge?order=${VALID_GUID}&returnTo=${nestedDirtyProduct}`)).toEqual({
      returnTo: `/recharge?order=${VALID_GUID}&returnTo=${nestedCleanProduct}`,
      returnLabel: '返回充值',
      isSupportList: false,
    })
    const nestedOnlyBound = encodeURIComponent(`/product/42?xboardAccountLinkId=${VALID_GUID}`)
    expect(resolveCanonicalSupportOrigin(`/recharge?order=${VALID_GUID}&returnTo=${nestedOnlyBound}`)).toEqual({
      returnTo: `/recharge?order=${VALID_GUID}&returnTo=%2Fproduct%2F42`,
      returnLabel: '返回充值',
      isSupportList: false,
    })
  })

  it('rejects non-list support routes, external URLs, duplicate queries, hashes, encoded slashes, and traversal', () => {
    const invalid = [
      '/support/new',
      '/support/TK-123',
      '/pre-sales/new',
      '/pre-sales/PS-123',
      '/support?q=secret',
      'https://evil.example/product/42',
      '//evil.example/product/42',
      '/\\evil',
      '/product/42?offerId=1&offerId=2',
      '/product/42?next=/admin',
      '/product/42#hash',
      '/product/42/../admin',
      '%2Fproduct%2F42',
      '/orders/../admin',
      '/orders?tab=active&tab=done',
      `/recharge?order=${VALID_GUID}&PayerID=PAYER123`,
      '/login',
      '/admin',
    ]
    for (const raw of invalid) {
      expect(resolveCanonicalSupportOrigin(raw), raw).toBeNull()
    }
  })

  it('enforces strict P0-01 entrySessionKey matching across same-account re-login, account switch, JWT mismatch, and non-JWT fixtures', () => {
    setHistoryIdxReaderForTests(() => 2)
    const jwtA1 = getAuthSessionScopeKey({
      isLoggedIn: true,
      authEpoch: 1,
      user: { id: 10 },
      accessToken: makeJwt(10, 'sid-1'),
      sessionId: 'sid-1',
    })
    const jwtA1ReloadedEpoch0 = getAuthSessionScopeKey({
      isLoggedIn: true,
      authEpoch: 0,
      user: { id: 10 },
      accessToken: makeJwt(10, 'sid-1'),
      sessionId: 'sid-1',
    })
    const jwtA2ReloginNewSid = getAuthSessionScopeKey({
      isLoggedIn: true,
      authEpoch: 2,
      user: { id: 10 },
      accessToken: makeJwt(10, 'sid-2'),
      sessionId: 'sid-2',
    })
    const jwtB = getAuthSessionScopeKey({
      isLoggedIn: true,
      authEpoch: 2,
      user: { id: 20 },
      accessToken: makeJwt(20, 'sid-b'),
      sessionId: 'sid-b',
    })
    const jwtStoreMismatch = getAuthSessionScopeKey({
      isLoggedIn: true,
      authEpoch: 1,
      user: { id: 20 },
      accessToken: makeJwt(10, 'sid-1'),
      sessionId: 'sid-1',
    })
    const legacyFixtureA = getAuthSessionScopeKey({
      isLoggedIn: true,
      authEpoch: 1,
      user: { id: 10 },
      accessToken: 'legacy-tok',
      sessionId: 's1',
    })

    const state = {
      entrySessionKey: jwtA1,
      returnTo: '/product/42',
      returnLabel: '被伪造的标签',
      returnViaHistoryBack: true,
      originHistoryIdx: 1,
    }

    // Exact session matches -> allows POP and derives canonical label (ignoring spoofed returnLabel).
    expect(resolveSupportReturnTarget(state, jwtA1, DEFAULT_PRESALES_RETURN)).toEqual({
      returnTo: '/product/42',
      returnLabel: '返回商品详情',
      isSupportList: false,
      canPopBack: true,
      originHistoryIdx: 1,
    })

    // Same user after authEpoch reset, re-login with new sid, different user, JWT/store mismatch, or legacy key -> strictly ignored.
    for (const otherKey of [jwtA1ReloadedEpoch0, jwtA2ReloginNewSid, jwtB, jwtStoreMismatch, legacyFixtureA, null]) {
      expect(resolveSupportReturnTarget(state, otherKey, DEFAULT_PRESALES_RETURN)).toEqual({
        ...DEFAULT_PRESALES_RETURN,
        canPopBack: false,
        originHistoryIdx: null,
      })
    }
  })

  it('requires valid adjacent non-negative integer idx and valid returnTo before permitting POP', () => {
    const session = 'auth:1:10:s1:s1'

    // Missing/abnormal idx or non-adjacent origin -> strictly canPopBack: false.
    const cases: Array<{ current: number | null; origin: unknown; returnTo?: string }> = [
      { current: null, origin: 0 },
      { current: 0, origin: 0 },
      { current: -1, origin: -2 },
      { current: 2, origin: null },
      { current: 2, origin: undefined },
      { current: 2, origin: 0 }, // non-adjacent (gap)
      { current: 2, origin: 2 }, // same slot
      { current: 2, origin: 1.5 }, // non-integer
      { current: 2, origin: Number.NaN },
      { current: 2, origin: 1, returnTo: '//evil.example/x' }, // invalid returnTo must ALSO block POP
      { current: 2, origin: 1, returnTo: '/support/TK-9' }, // non-list support path must block POP
    ]

    for (const c of cases) {
      setHistoryIdxReaderForTests(() => c.current)
      const target = resolveSupportReturnTarget(
        {
          entrySessionKey: session,
          returnTo: c.returnTo ?? '/product/42',
          returnViaHistoryBack: true,
          originHistoryIdx: c.origin as number | null,
        },
        session,
        DEFAULT_PRESALES_RETURN,
      )
      expect(target.canPopBack, JSON.stringify(c)).toBe(false)
    }
  })

  it('normalizes dirty origin query params via replaceState before PUSH and preserves inbox q without leaking q to returnTo', () => {
    const session = 'auth:1:10:s1:s1'

    // 1. Product with xboardAccountLinkId -> cleans origin slot to /product/42?offerId=7, keeps returnTo=/product/42.
    window.history.replaceState({ idx: 1, key: 'k1', usr: null }, '', `/product/42?offerId=7&xboardAccountLinkId=${VALID_GUID}`)
    const pdpState = prepareSupportReturnStateForPush({
      location: { pathname: '/product/42', search: `?offerId=7&xboardAccountLinkId=${VALID_GUID}` },
      currentSessionKey: session,
    })
    expect(`${window.location.pathname}${window.location.search}`).toBe('/product/42?offerId=7')
    expect(pdpState).toEqual({
      entrySessionKey: session,
      returnTo: '/product/42',
      returnLabel: '返回商品详情',
      returnViaHistoryBack: true,
      originHistoryIdx: 1,
    })

    // 2. Orders with focus & focusReview -> cleans origin slot to /orders?tab=active.
    window.history.replaceState({ idx: 2, key: 'k2', usr: null }, '', '/orders?tab=active&focus=50&focusReview=9')
    const ordersState = prepareSupportReturnStateForPush({
      location: { pathname: '/orders', search: '?tab=active&focus=50&focusReview=9' },
      currentSessionKey: session,
    })
    expect(`${window.location.pathname}${window.location.search}`).toBe('/orders?tab=active')
    expect(ordersState).toEqual({
      entrySessionKey: session,
      returnTo: '/orders?tab=active',
      returnLabel: '返回我的订单',
      returnViaHistoryBack: true,
      originHistoryIdx: 2,
    })

    // 3. Recharge with PayPal approval params + nested xboardAccountLinkId -> automatically preserves
    //    resumeRechargeOrderId/resumeRechargeSessionKey even when caller passes NO originHistoryStatePatch!
    const nestedDirty = encodeURIComponent(`/product/42?offerId=7&xboardAccountLinkId=${VALID_GUID}`)
    const priorCanceledOrderId = '22222222-3333-4444-8555-666666666666'
    window.history.replaceState(
      { idx: 3, key: 'k3', usr: { existingFlag: true, canceledRechargeOrderId: priorCanceledOrderId, canceledRechargeSessionKey: session } },
      '',
      `/recharge?order=${VALID_GUID}&PayerID=PAYER1&token=TOK1&returnTo=${nestedDirty}`,
    )
    const rechargeState = prepareSupportReturnStateForPush({
      location: { pathname: '/recharge', search: `?order=${VALID_GUID}&PayerID=PAYER1&token=TOK1&returnTo=${nestedDirty}` },
      currentSessionKey: session,
    })
    const expectedCleanRecharge = `/recharge?order=${VALID_GUID}&returnTo=${encodeURIComponent('/product/42?offerId=7')}`
    expect(`${window.location.pathname}${window.location.search}`).toBe(expectedCleanRecharge)
    expect(rechargeState?.returnTo).toBe(expectedCleanRecharge)
    expect(rechargeState?.returnViaHistoryBack).toBe(true)
    expect((window.history.state as { usr?: Record<string, unknown> } | null)?.usr).toEqual({
      existingFlag: true,
      resumeRechargeOrderId: VALID_GUID,
      resumeRechargeSessionKey: session,
    })

    // 3b. Recharge explicitCancel automatically consumes matching pending order and stamps canceled state.
    rememberPendingOrder(VALID_GUID)
    window.history.replaceState(
      { idx: 3, key: 'k3b', usr: { resumeRechargeOrderId: VALID_GUID, resumeRechargeSessionKey: session } },
      '',
      `/recharge?order=${VALID_GUID}&success=false`,
    )
    const cancelRechargeState = prepareSupportReturnStateForPush({
      location: { pathname: '/recharge', search: `?order=${VALID_GUID}&success=false` },
      currentSessionKey: session,
    })
    expect(peekPendingOrder()).toBeNull()
    expect(`${window.location.pathname}${window.location.search}`).toBe(`/recharge?order=${VALID_GUID}`)
    expect(cancelRechargeState?.returnViaHistoryBack).toBe(true)
    expect((window.history.state as { usr?: Record<string, unknown> } | null)?.usr).toEqual({
      canceledRechargeOrderId: VALID_GUID,
      canceledRechargeSessionKey: session,
    })

    // 4. Support inbox with search q -> keeps q in native history slot for same-session POP, NEVER copies q into returnTo!
    window.history.replaceState({ idx: 4, key: 'k4', usr: null }, '', '/support?channel=pre_sales&q=星河')
    const inboxState = prepareSupportReturnStateForPush({
      location: { pathname: '/support', search: '?channel=pre_sales&q=星河' },
      currentSessionKey: session,
    })
    expect(decodeURIComponent(`${window.location.pathname}${window.location.search}`)).toBe('/support?channel=pre_sales&q=星河')
    expect(inboxState?.returnTo).toBe('/support?channel=pre_sales')
    expect(inboxState?.returnViaHistoryBack).toBe(true)
    expect(inboxState?.originHistoryIdx).toBe(4)

    // 5. Dirty origin when history idx is absent (e.g. non-browser router) -> does NOT mutate window.location and disables POP!
    window.history.replaceState(null, '', '/somewhere-else')
    const uncleaned = prepareSupportReturnStateForPush({
      location: { pathname: '/product/42', search: `?xboardAccountLinkId=${VALID_GUID}` },
      currentSessionKey: session,
    })
    expect(window.location.pathname).toBe('/somewhere-else')
    expect(uncleaned?.returnTo).toBe('/product/42')
    expect(uncleaned?.returnViaHistoryBack).toBe(false)
    expect(uncleaned?.originHistoryIdx).toBeUndefined()
  })

  it('desktop rail switch inherits verified support-list return state and drops product/notification origin', () => {
    const session = 'auth:1:10:s1:s1'
    setHistoryIdxReaderForTests(() => 2)

    expect(
      buildDesktopRailSwitchReturnState(
        {
          entrySessionKey: session,
          returnTo: '/support?channel=pre_sales',
          returnViaHistoryBack: true,
          originHistoryIdx: 1,
        },
        session,
        DEFAULT_TICKET_RETURN,
      ),
    ).toEqual({
      entrySessionKey: session,
      returnTo: '/support?channel=pre_sales',
      returnLabel: '我的工单',
      returnViaHistoryBack: true,
      originHistoryIdx: 1,
    })

    // Arrived from product -> switching to another thread in rail MUST NOT inherit product return.
    expect(
      buildDesktopRailSwitchReturnState(
        {
          entrySessionKey: session,
          returnTo: '/product/42',
          returnViaHistoryBack: true,
          originHistoryIdx: 1,
        },
        session,
        DEFAULT_TICKET_RETURN,
      ),
    ).toBeUndefined()

    // Forwarded state strips extra non-return fields (like candidateProduct / preservedDraft).
    expect(
      buildForwardedSupportReturnState(
        {
          entrySessionKey: session,
          returnTo: '/product/42',
          returnViaHistoryBack: true,
          originHistoryIdx: 1,
          candidateProduct: { id: 42, name: 'secret' },
          preservedDraft: 'draft',
        },
        session,
        DEFAULT_PRESALES_RETURN,
      ),
    ).toEqual({
      entrySessionKey: session,
      returnTo: '/product/42',
      returnLabel: '返回商品详情',
      returnViaHistoryBack: true,
      originHistoryIdx: 1,
    })
  })

  it('recognizes buyer support entry routes and bare support inbox paths across case/encoding/trailing-slash variants', () => {
    expect(isBuyerSupportEntryRoute('/pre-sales/new?merchantId=1')).toBe(true)
    expect(isBuyerSupportEntryRoute('/pre-sales/MNPS-123?productId=42')).toBe(true)
    expect(isBuyerSupportEntryRoute('/PRE-SALES/MNPS-123/')).toBe(true)
    expect(isBuyerSupportEntryRoute('/support/new?category=order')).toBe(true)
    expect(isBuyerSupportEntryRoute('/%73upport/new/?as=merchant')).toBe(true)
    expect(isBuyerSupportEntryRoute('/support/MNTK-123')).toBe(true)
    expect(isBuyerSupportEntryRoute('/support')).toBe(false)
    expect(isBuyerSupportEntryRoute('/orders?focus=1')).toBe(false)
    expect(isBuyerSupportEntryRoute('/merchant-support?ticket=TK-1')).toBe(false)
    expect(isBuyerSupportEntryRoute('/admin?tab=support&ticket=TK-1')).toBe(false)

    expect(isBareSupportInboxPath('/support')).toBe(true)
    expect(isBareSupportInboxPath('/support/')).toBe(true)
    expect(isBareSupportInboxPath('/SUPPORT')).toBe(true)
    expect(isBareSupportInboxPath('/%73upport')).toBe(true)
    expect(isBareSupportInboxPath('/%73upport/')).toBe(true)
    expect(isBareSupportInboxPath('/support/new')).toBe(false)
    expect(isBareSupportInboxPath('/support/MNTK-123')).toBe(false)
    expect(isBareSupportInboxPath('/pre-sales/MNPS-123')).toBe(false)
  })

  it('executeSupportBackNavigation and navigateBackFromProduct honor pop vs replace and store category sync', () => {
    const nav = vi.fn()
    executeSupportBackNavigation(nav, { returnTo: '/product/42', canPopBack: true })
    expect(nav).toHaveBeenLastCalledWith(-1)

    executeSupportBackNavigation(nav, { returnTo: '/support?tab=pre-sales', canPopBack: true }, { forceReplace: true })
    expect(nav).toHaveBeenLastCalledWith('/support?tab=pre-sales', { replace: true })

    executeSupportBackNavigation(nav, { returnTo: '/support', canPopBack: false })
    expect(nav).toHaveBeenLastCalledWith('/support', { replace: true })

    // Product back: idx > 0 -> pop; idx === 0 -> sync category & replace.
    setHistoryIdxReaderForTests(() => 2)
    navigateBackFromProduct(nav, { category: { code: 'vpn' }, type: 'vpn' })
    expect(nav).toHaveBeenLastCalledWith(-1)

    setHistoryIdxReaderForTests(() => 0)
    useAppStore.setState({ storeCategory: 'all', storeQuery: 'old-q' })
    navigateBackFromProduct(nav, { category: { code: 'vpn' }, type: 'vpn' })
    expect(useAppStore.getState().storeCategory).toBe('vpn')
    expect(useAppStore.getState().storeQuery).toBe('')
    expect(nav).toHaveBeenLastCalledWith('/?category=vpn', { replace: true })

    navigateBackFromProduct(nav, { category: null, type: null })
    expect(nav).toHaveBeenLastCalledWith('/', { replace: true })
  })

  it('SupportBackLink only intercepts unmodified primary clicks on _self links', () => {
    function Probe() {
      const loc = useLocation()
      return <div data-testid="loc">{loc.pathname}{loc.search}</div>
    }

    render(
      <MemoryRouter initialEntries={['/origin', '/chat']} initialIndex={1}>
        <Probe />
        <Routes>
          <Route
            path="/chat"
            element={
              <div>
                <SupportBackLink
                  backTarget={{ returnTo: '/fallback', canPopBack: true }}
                  data-testid="back-self"
                >
                  返回
                </SupportBackLink>
                <SupportBackLink
                  backTarget={{ returnTo: '/fallback', canPopBack: true }}
                  target="_blank"
                  data-testid="back-blank"
                >
                  新窗口
                </SupportBackLink>
              </div>
            }
          />
          <Route path="/origin" element={<div data-testid="origin-page">ORIGIN</div>} />
          <Route path="/fallback" element={<div data-testid="fallback-page">FALLBACK</div>} />
        </Routes>
      </MemoryRouter>,
    )

    // Modifier clicks & middle-click & target="_blank" must NOT trigger navigate(-1).
    const selfLink = screen.getByTestId('back-self')
    expect(selfLink).toHaveAttribute('href', '/fallback')
    fireEvent.click(selfLink, { ctrlKey: true })
    fireEvent.click(selfLink, { metaKey: true })
    fireEvent.click(selfLink, { shiftKey: true })
    fireEvent.click(selfLink, { altKey: true })
    fireEvent.click(selfLink, { button: 1 })
    fireEvent.click(screen.getByTestId('back-blank'))
    expect(screen.getByTestId('loc')).toHaveTextContent('/chat')

    // Unmodified primary left-click executes POP to /origin.
    fireEvent.click(selfLink)
    expect(screen.getByTestId('loc')).toHaveTextContent('/origin')
  })
})
