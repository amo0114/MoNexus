import { matchPath } from 'react-router-dom'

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
  '/merchant/promotions',
  '/merchant/products/new',
  '/merchant/products/:id/edit',
] as const

function matchesAny(patterns: readonly string[], pathname: string): boolean {
  return patterns.some((pattern) => Boolean(matchPath(pattern, pathname)))
}

export function isProductDetailRoute(pathname: string): boolean {
  return Boolean(matchPath('/product/:id', pathname))
}

export function isAdminRoute(pathname: string): boolean {
  return matchesAny(ADMIN_ROUTE_PATTERNS, pathname)
}

export function isAdminConsoleRoute(pathname: string): boolean {
  return Boolean(matchPath('/admin', pathname))
}

export function isMerchantDashboardRoute(pathname: string): boolean {
  return Boolean(matchPath(MERCHANT_DASHBOARD_ROUTE_PATTERN, pathname))
}

export function isMerchantCenterRoute(pathname: string): boolean {
  return matchesAny(MERCHANT_CENTER_ROUTE_PATTERNS, pathname)
}

export function isMerchantAreaRoute(pathname: string): boolean {
  return isMerchantDashboardRoute(pathname) || isMerchantCenterRoute(pathname)
}

export function isLeaderboardRoute(pathname: string): boolean {
  return Boolean(matchPath('/leaderboard', pathname))
}

export function isProfileOrOrdersRoute(pathname: string): boolean {
  return Boolean(matchPath('/profile', pathname) || matchPath('/orders', pathname))
}

export function isLoginRoute(pathname: string): boolean {
  return Boolean(matchPath('/login', pathname))
}
