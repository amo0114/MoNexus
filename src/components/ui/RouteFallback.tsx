import { matchRoutes, useLocation } from 'react-router-dom'
import { OrderCardSkeletonGrid, Skeleton } from './Skeleton'
import { ProductDetailSkeleton } from '../catalog/ProductDetailSkeleton'
import ProfileCheckinSkeleton from '../profile/ProfileCheckinSkeleton'
import '../../styles/profileLoading.css'

export type RouteFallbackKind = 'product' | 'storefront' | 'list' | 'workspace' | 'form' | 'page'

// Ordered like App.tsx; matchRoutes keeps React Router's case, decoding, and
// slash handling, so only real known routes get specialized placeholders.
const ROUTE_FALLBACK_ENTRIES: Array<{ path: string; kind: RouteFallbackKind }> = [
  { path: '/product/:id', kind: 'product' },
  { path: '/shops/:merchantId', kind: 'storefront' },
  { path: '/orders', kind: 'list' },
  { path: '/notifications', kind: 'list' },
  { path: '/support', kind: 'list' },
  { path: '/support/new', kind: 'form' },
  { path: '/support/:ticketNo', kind: 'page' },
  { path: '/merchant-support', kind: 'list' },
  { path: '/merchant-support/join', kind: 'page' },
  { path: '/leaderboard', kind: 'list' },
  { path: '/profile', kind: 'page' },
  { path: '/profile/browsing-history', kind: 'list' },
  { path: '/recharge', kind: 'form' },
  { path: '/merchant/apply', kind: 'form' },
  { path: '/admin/products/new', kind: 'form' },
  { path: '/admin/products/:id/edit', kind: 'form' },
  { path: '/merchant/products/new', kind: 'form' },
  { path: '/merchant/products/:id/edit', kind: 'form' },
  { path: '/admin', kind: 'workspace' },
  { path: '/merchant', kind: 'workspace' },
  { path: '/merchant/dashboard', kind: 'workspace' },
  { path: '/merchant/workbench', kind: 'workspace' },
  { path: '/merchant/reviews', kind: 'workspace' },
  { path: '/merchant/promotions', kind: 'workspace' },
  { path: '/merchant/orders', kind: 'workspace' },
  { path: '/merchant/orders/:orderId', kind: 'workspace' },
  { path: '/merchant/category-applications', kind: 'workspace' },
]

function matchesRoute(pattern: string, pathname: string): boolean {
  return Boolean(matchRoutes([{ path: pattern }], { pathname }))
}

/**
 * Picks a placeholder shaped like the page whose chunk is loading. Unknown
 * paths fall back to the neutral `page` shape so new or unknown routes never
 * pose as a product grid or workspace.
 */
export function routeFallbackKind(pathname: string): RouteFallbackKind {
  const matches = matchRoutes(ROUTE_FALLBACK_ENTRIES, { pathname })
  const leaf = matches?.[matches.length - 1]
  return (leaf?.route as { kind?: RouteFallbackKind } | undefined)?.kind ?? 'page'
}

/**
 * Placeholder for a lazily loaded page. Rendered inside the app shell so
 * the header, tab bar and footer stay mounted while the route chunk loads.
 */
export default function RouteFallback() {
  const { pathname } = useLocation()
  const kind = routeFallbackKind(pathname)
  const isOrders = matchesRoute('/orders', pathname)
  const isNotifications = matchesRoute('/notifications', pathname)
  const isLeaderboard = matchesRoute('/leaderboard', pathname)
  const isProfile = matchesRoute('/profile', pathname)
  const isSupportTicket = matchesRoute('/support/:ticketNo', pathname) && !matchesRoute('/support/new', pathname)
  const isAdmin = matchesRoute('/admin', pathname)

  return (
    <div role="status" aria-label="正在加载页面" data-fallback-kind={kind}>
      {kind === 'product' && <ProductDetailSkeleton />}
      {kind === 'storefront' && <StorefrontShape />}
      {kind === 'list' && (
        isOrders
          ? <OrdersListShape />
          : isNotifications
            ? <NotificationsListShape />
            : isLeaderboard
              ? <LeaderboardShape />
              : <ListShape />
      )}
      {kind === 'workspace' && <WorkspaceShape isAdmin={isAdmin} />}
      {kind === 'form' && <FormShape />}
      {kind === 'page' && (
        isProfile
          ? <ProfileShape />
          : isSupportTicket
            ? <SupportTicketShape />
            : <PageShape />
      )}
    </div>
  )
}

/** Placeholder for public pages rendered outside the app shell. */
export function StandaloneRouteFallback() {
  return (
    <div role="status" aria-label="正在加载页面" className="min-h-screen flex items-center justify-center px-4">
      <div className="w-full max-w-md space-y-4">
        <Skeleton className="h-7 w-40 mx-auto" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-5/6" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    </div>
  )
}

function HeadingShape() {
  return (
    <div className="space-y-2">
      <Skeleton className="h-7 w-48" />
      <Skeleton className="h-4 w-72 max-w-full" />
    </div>
  )
}

function StorefrontShape() {
  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Skeleton className="w-12 h-12 md:w-14 md:h-14 rounded-xl shrink-0" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-3 w-64 max-w-full" />
        </div>
      </div>
      {/* Mirrors ShopPage GRID breakpoints so 1024–1279px stays 3 columns across route and data loads */}
      <div className="grid grid-cols-1 min-[360px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-2.5 md:gap-4" data-testid="route-fallback-grid">
        {Array.from({ length: 8 }).map((_, i) => (
          <Skeleton key={i} className="h-44 md:h-56 rounded-xl" />
        ))}
      </div>
    </div>
  )
}

function OrdersListShape() {
  return (
    <div className="space-y-5">
      <HeadingShape />
      <div className="flex flex-wrap gap-2">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-8 w-16 rounded-full" />
        ))}
      </div>
      <OrderCardSkeletonGrid count={4} decorative itemTestId="route-fallback-row" />
    </div>
  )
}

function NotificationsListShape() {
  return (
    <div className="max-w-3xl mx-auto space-y-5" data-testid="notifications-fallback">
      <div className="flex items-center justify-between gap-3">
        <Skeleton className="h-7 w-28" />
        <Skeleton className="h-8 w-20 rounded-lg" />
      </div>
      <div className="flex gap-2">
        <Skeleton className="h-7 w-14 rounded-full" />
        <Skeleton className="h-7 w-14 rounded-full" />
        <Skeleton className="h-7 w-14 rounded-full" />
      </div>
      <div className="space-y-3">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="rounded-xl border border-[var(--color-border)] p-4 space-y-2.5" data-testid="route-fallback-row">
            <Skeleton className="h-4 w-2/5" />
            <Skeleton className="h-3 w-4/5" />
            <Skeleton className="h-3 w-24" />
          </div>
        ))}
      </div>
    </div>
  )
}

function LeaderboardShape() {
  return (
    <div className="space-y-5" data-testid="leaderboard-fallback">
      <HeadingShape />
      <div className="grid grid-cols-3 gap-3 items-end">
        <Skeleton className="h-28 rounded-xl" />
        <Skeleton className="h-36 rounded-xl" />
        <Skeleton className="h-24 rounded-xl" />
      </div>
      <Skeleton className="h-14 w-full rounded-xl" />
      <div className="space-y-3">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="flex items-center gap-4 rounded-xl border border-[var(--color-border)] p-3.5" data-testid="route-fallback-row">
            <Skeleton className="w-6 h-5 shrink-0" />
            <Skeleton className="w-9 h-9 rounded-full shrink-0" />
            <Skeleton className="h-4 flex-1" />
            <Skeleton className="h-4 w-16 shrink-0" />
          </div>
        ))}
      </div>
    </div>
  )
}

function ListShape() {
  return (
    <div className="space-y-5">
      <HeadingShape />
      <div className="space-y-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="flex items-center gap-4 rounded-xl border border-[var(--color-border)] p-4" data-testid="route-fallback-row">
            <Skeleton className="w-10 h-10 rounded-full shrink-0" />
            <div className="flex-1 min-w-0 space-y-2">
              <Skeleton className="h-4 w-2/5" />
              <Skeleton className="h-3 w-4/5" />
            </div>
            <Skeleton className="h-4 w-16 shrink-0" />
          </div>
        ))}
      </div>
    </div>
  )
}

function WorkspaceShape({ isAdmin }: { isAdmin: boolean }) {
  return (
    <div className={isAdmin ? 'flex flex-col xl:flex-row gap-6' : 'flex flex-col lg:flex-row gap-5 lg:gap-6'}>
      {isAdmin ? (
        <Skeleton className="xl:hidden h-11 w-full rounded-xl" />
      ) : (
        <div className="lg:hidden flex gap-2 overflow-hidden">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-10 w-24 rounded-lg shrink-0" />
          ))}
        </div>
      )}
      <div
        className={isAdmin ? 'hidden xl:block w-56 shrink-0 space-y-2' : 'hidden lg:block w-56 xl:w-60 shrink-0 space-y-2'}
        data-testid="route-fallback-nav"
      >
        {Array.from({ length: 7 }).map((_, i) => (
          <Skeleton key={i} className="h-9 rounded-lg" />
        ))}
      </div>
      <div className="flex-1 min-w-0 space-y-5">
        <HeadingShape />
        {isAdmin ? (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 sm:gap-4">
              <Skeleton className="h-20 rounded-lg" />
              <Skeleton className="h-20 rounded-lg" />
            </div>
            <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3 sm:gap-4">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-20 rounded-lg" />
              ))}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-20 rounded-lg" />
            ))}
          </div>
        )}
        <div className="space-y-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-4 w-full" />
          ))}
        </div>
      </div>
    </div>
  )
}

function FormShape() {
  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <HeadingShape />
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="space-y-2" data-testid="route-fallback-field">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-11 w-full rounded-lg" />
        </div>
      ))}
      <Skeleton className="h-11 w-32 rounded-lg" />
    </div>
  )
}

function ProfileShape() {
  return (
    <div className="space-y-6" data-testid="profile-fallback">
      <div className="profile-hero-stable rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 sm:p-7 grid grid-cols-1 lg:grid-cols-2 gap-6 lg:items-center">
        <div className="min-w-0 space-y-3.5">
          <div className="flex gap-4 items-center">
            <Skeleton className="size-[68px] rounded-full shrink-0" />
            <div className="min-w-0 grow space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <Skeleton className="h-5 w-24 max-w-full" />
                <Skeleton className="h-5 w-16 rounded-full" />
              </div>
              <Skeleton className="h-3.5 w-40 max-w-full" />
            </div>
          </div>
          <Skeleton className="h-2 max-w-sm rounded-full" />
        </div>
        <div className="min-w-0 space-y-4 border-t pt-4 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-6 border-[var(--color-border)]">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Skeleton className="h-20 rounded-xl" />
            <Skeleton className="h-24 rounded-xl" />
          </div>
          <div className="flex flex-wrap gap-2">
            <Skeleton className="h-10 flex-1 rounded-xl" />
            <Skeleton className="h-10 flex-1 rounded-xl" />
            <Skeleton className="h-10 w-full sm:w-28 rounded-xl" />
          </div>
        </div>
      </div>
      <div className="card profile-checkin-stable">
        <ProfileCheckinSkeleton />
      </div>
      <div className="flex gap-2" data-testid="profile-fallback-tabs">
        <Skeleton className="h-9 w-24 rounded-lg" />
        <Skeleton className="h-9 w-24 rounded-lg" />
        <Skeleton className="h-9 w-24 rounded-lg" />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Skeleton className="h-36 rounded-xl" />
        <Skeleton className="h-36 rounded-xl" />
      </div>
    </div>
  )
}

function SupportTicketShape() {
  return (
    <div className="max-w-3xl mx-auto space-y-5" data-testid="support-ticket-fallback">
      <HeadingShape />
      <div className="space-y-3">
        <Skeleton className="h-24 w-5/6 rounded-xl" />
        <Skeleton className="h-20 w-4/6 rounded-xl ml-auto" />
        <Skeleton className="h-24 w-5/6 rounded-xl" />
      </div>
      <Skeleton className="h-28 w-full rounded-xl" />
    </div>
  )
}

function PageShape() {
  return (
    <div className="space-y-6">
      <HeadingShape />
      {Array.from({ length: 3 }).map((_, i) => (
        <Skeleton key={i} className="h-32 rounded-xl" />
      ))}
    </div>
  )
}
