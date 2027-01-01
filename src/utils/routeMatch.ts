import { matchRoutes } from 'react-router-dom'

export const ADMIN_ROUTE_PATTERNS = [
  '/admin',
  '/admin/products/new',
  '/admin/products/:id/edit',
] as const

export const MERCHANT_DASHBOARD_ROUTE_PATTERN = '/merchant/dashboard'

export const MERCHANT_CENTER_ROUTE_PATTERNS = [
  '/merchant',
  '/merchant/orders',
  '/merchant/orders/:orderId',
  '/merchant/category-applications',
  '/merchant/workbench',
  '/merchant/reviews',
  '/merchant/customer-service',
  '/merchant/promotions',
  '/merchant/products/new',
  '/merchant/products/:id/edit',
] as const

export const MERCHANT_PANEL_ROUTE_PATTERNS = [
  '/merchant',
  '/merchant/orders',
  '/merchant/orders/:orderId',
  '/merchant/category-applications',
  '/merchant/dashboard',
  '/merchant/workbench',
  '/merchant/reviews',
  '/merchant/customer-service',
  '/merchant/promotions',
  '/merchant-support',
] as const

export const PRE_SALES_ROUTE_PATTERNS = [
  '/pre-sales/new',
  '/pre-sales/:conversationNo',
] as const

export const SUPPORT_WORKSPACE_ROUTE_PATTERNS = [
  '/support',
  '/support/:ticketNo',
  '/pre-sales/:conversationNo',
] as const

export const CONVERSATION_ROUTE_PATTERNS = [
  ...PRE_SALES_ROUTE_PATTERNS,
  '/support/new',
  '/support/:ticketNo',
] as const

function matchesAny(patterns: readonly string[], pathname: string): boolean {
  return Boolean(
    matchRoutes(
      patterns.map((path) => ({ path })),
      { pathname },
    ),
  )
}

export function isProductDetailRoute(pathname: string): boolean {
  return matchesAny(['/product/:id'], pathname)
}

export function isAdminRoute(pathname: string): boolean {
  return matchesAny(ADMIN_ROUTE_PATTERNS, pathname)
}

export function isAdminConsoleRoute(pathname: string): boolean {
  return matchesAny(['/admin'], pathname)
}

export function isMerchantDashboardRoute(pathname: string): boolean {
  return matchesAny([MERCHANT_DASHBOARD_ROUTE_PATTERN], pathname)
}

export function isMerchantCenterRoute(pathname: string): boolean {
  return matchesAny(MERCHANT_CENTER_ROUTE_PATTERNS, pathname)
}

export function isMerchantAreaRoute(pathname: string): boolean {
  return isMerchantDashboardRoute(pathname) || isMerchantCenterRoute(pathname)
}

export function isMerchantPanelRoute(pathname: string, search = ''): boolean {
  if (matchesAny(MERCHANT_PANEL_ROUTE_PATTERNS, pathname)) return true
  if (matchesAny(['/support/new'], pathname)) {
    const params = new URLSearchParams(search)
    return params.get('as') === 'merchant' && params.get('to') !== 'merchant'
  }
  return false
}

export function isActivePanelNavRoute(
  scope: 'admin' | 'merchant' | null,
  pathname: string,
  search = '',
): boolean {
  if (scope === 'admin') return isAdminConsoleRoute(pathname)
  if (scope === 'merchant') return isMerchantPanelRoute(pathname, search)
  return false
}

export function isLeaderboardRoute(pathname: string): boolean {
  return matchesAny(['/leaderboard'], pathname)
}

export function isOrdersRoute(pathname: string): boolean {
  return matchesAny(['/orders'], pathname)
}

export function isProfileRoute(pathname: string): boolean {
  return matchesAny(['/profile'], pathname)
}

export function isRechargeRoute(pathname: string): boolean {
  return matchesAny(['/recharge'], pathname)
}

export function isLoginRoute(pathname: string): boolean {
  return matchesAny(['/login', '/register'], pathname)
}

export function isPreSalesRoute(pathname: string): boolean {
  return matchesAny(PRE_SALES_ROUTE_PATTERNS, pathname)
}

export function isSupportWorkspaceRoute(pathname: string): boolean {
  if (matchesAny(['/support/new', '/pre-sales/new'], pathname)) return false
  return matchesAny(SUPPORT_WORKSPACE_ROUTE_PATTERNS, pathname)
}

export function isMerchantSupportRoute(pathname: string): boolean {
  return matchesAny(['/merchant-support'], pathname)
}

export function isConversationRoute(pathname: string): boolean {
  return matchesAny(CONVERSATION_ROUTE_PATTERNS, pathname)
}

/**
 * Single source of truth for routes where 2027 New Year festival decor and
 * personal traffic-reset UI are strictly prohibited (all admin, pre-sales,
 * support ticket, merchant workbench, and merchant-support routes across
 * both mobile and desktop viewports).
 */
export function isNewYear2027BenefitAllowedRoute(pathname: string): boolean {
  if (
    isAdminRoute(pathname)
    || isPreSalesRoute(pathname)
    || isConversationRoute(pathname)
    || isMerchantSupportRoute(pathname)
    || isMerchantAreaRoute(pathname)
  ) {
    return false
  }
  const blockedPrefixes = ['/admin', '/pre-sales', '/support', '/merchant', '/merchant-support']
  return !blockedPrefixes.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  )
}

export type MobileBottomTabBarMode = 'floating' | 'inline' | 'hidden'

/**
 * Single source of truth for mobile (<md) `BottomTabBar` presentation across
 * `Layout` and `BottomTabBar`:
 * - `hidden`: routes where a mobile bottom buy bar (`/product/:id`), a
 *   full-screen chat / ticket composer (`/pre-sales/new`, `/pre-sales/:conversationNo`,
 *   `/support/new`, `/support/:ticketNo`), or an active mobile merchant thread
 *   (`/merchant-support?ticket=...` / `?preSales=...`) owns the bottom viewport edge.
 * - `inline`: `/recharge` renders the dock inline below the checkout form.
 * - `floating`: all other pages (including bare `/merchant-support`) keep the floating pill dock.
 */
export function getMobileBottomTabBarMode(pathname: string, search = ''): MobileBottomTabBarMode {
  if (isRechargeRoute(pathname)) return 'inline'
  if (isProductDetailRoute(pathname) || isConversationRoute(pathname)) return 'hidden'
  if (isMerchantSupportRoute(pathname) && search) {
    const params = new URLSearchParams(search)
    if (params.get('ticket') || params.get('preSales')) return 'hidden'
  }
  return 'floating'
}
