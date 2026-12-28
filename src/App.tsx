import { BrowserRouter, Routes, Route, Navigate, Outlet, matchRoutes, useLocation } from 'react-router-dom'
import { Suspense, useEffect, useRef } from 'react'
import { useAuthStore } from './stores/authStore'
import { useAppStore } from './stores/appStore'
import { useCapabilitiesStore } from './stores/adminCapabilities'
import { fetchMeWithRoleHealing } from './api/auth'
import { subscribeToAuthSessionChanges } from './auth/sessionStorageSync'
import {
  isAuthRefreshUncertainError,
  notifyAuthRefreshUncertain,
} from './auth/pendingAuthRefresh'
import { getAuthSessionContext, getAuthSessionScopeKey, matchesAuthSessionContext } from './auth/sessionContext'
import { warmHistoryContext } from './api/browsingHistory'
import Layout from './components/Layout'
import Toast from './components/Toast'
import ScrollToTop from './components/ScrollToTop'
import StorePage from './pages/StorePage'
import LoginPage from './pages/LoginPage'
import RoleGuard from './components/RoleGuard'
import AdminAccessGate from './components/admin/AdminAccessGate'
import RouteFallback, { StandaloneRouteFallback } from './components/ui/RouteFallback'
import MerchantShell from './components/merchant/MerchantShell'
import NotFoundPage from './components/ui/NotFoundPage'
import { RouteErrorBoundary } from './components/RouteErrorBoundary'
import { lazyRoute } from './lib/chunkRecovery'
import { buildProtectedReturnTo, extractRechargeResumeOrderId } from './utils/returnTo'
import { stashMerchantSupportInviteToken } from './utils/merchantSupportInviteHandoff'

const ForgotPasswordPage = lazyRoute(() => import('./pages/ForgotPasswordPage'))
const RegisterCompletePage = lazyRoute(() => import('./pages/RegisterCompletePage'))
const ResetPasswordPage = lazyRoute(() => import('./pages/ResetPasswordPage'))
const VerifyEmailPage = lazyRoute(() => import('./pages/VerifyEmailPage'))
const InviteRedirectPage = lazyRoute(() => import('./pages/InviteRedirectPage'))
const ProductDetailPage = lazyRoute(() => import('./pages/ProductDetailPage'))
const ShopPage = lazyRoute(() => import('./pages/ShopPage'))
const ProfilePage = lazyRoute(() => import('./pages/ProfilePage'))
const BrowsingHistoryPage = lazyRoute(() => import('./pages/BrowsingHistoryPage'))
const LeaderboardPage = lazyRoute(() => import('./pages/LeaderboardPage'))
const AdminPage = lazyRoute(() => import('./pages/AdminPage'))
const MerchantApplyPage = lazyRoute(() => import('./pages/MerchantApplyPage'))
const MerchantDashboardPage = lazyRoute(() => import('./pages/MerchantDashboardPage'))
const MerchantPromotionPage = lazyRoute(() => import('./components/merchandising/MerchantPromotionPage'))
const Dashboard = lazyRoute(() => import('./pages/merchant/Dashboard'))
const ProductCreateWizard = lazyRoute(() => import('./pages/merchant/ProductCreateWizard'))
const ProductEditPage = lazyRoute(() => import('./pages/merchant/ProductEditPage'))
const WorkbenchPage = lazyRoute(() => import('./pages/merchant/WorkbenchPage'))
const MerchantReviewsPage = lazyRoute(() => import('./pages/merchant/MerchantReviewsPage'))
const ProductCreatePage = lazyRoute(() => import('./pages/admin/ProductCreatePage'))
const PortableRestoreSetupPage = lazyRoute(() => import('./pages/PortableRestoreSetupPage'))
const LegalDocumentPage = lazyRoute(() => import('./pages/legal/LegalDocumentPage'))
const CreditsPage = lazyRoute(() => import('./pages/CreditsPage'))
const NotificationsPage = lazyRoute(() => import('./pages/NotificationsPage'))
const SupportWorkspaceLayout = lazyRoute(() => import('./components/support/SupportWorkspaceLayout'))
const SupportPage = lazyRoute(() => import('./pages/SupportPage'))
const SupportNewPage = lazyRoute(() => import('./pages/SupportNewPage'))
const SupportTicketPage = lazyRoute(() => import('./pages/SupportTicketPage'))
const PreSalesPage = lazyRoute(() => import('./pages/PreSalesPage'))
const BanAppealPage = lazyRoute(() => import('./pages/BanAppealPage'))
const MerchantSupportPage = lazyRoute(() => import('./pages/MerchantSupportPage'))
const MerchantSupportJoinPage = lazyRoute(() => import('./pages/MerchantSupportJoinPage'))
const MerchantCustomerServicePage = lazyRoute(() => import('./pages/merchant/MerchantCustomerServicePage'))
const OrdersPage = lazyRoute(() => import('./pages/OrdersPage'))
const RechargePage = lazyRoute(() => import('./pages/RechargePage'))

function SessionShell() {
  const location = useLocation()
  const isLoggedIn = useAuthStore((s) => s.isLoggedIn)
  const authEpoch = useAuthStore((s) => s.authEpoch)
  const userId = useAuthStore((s) => s.user?.id ?? null)
  const setUser = useAuthStore((s) => s.setUser)
  const logout = useAuthStore((s) => s.logout)
  const historyEnabled = useAppStore((s) => s.registry?.capabilities?.browsingHistory === true)

  useEffect(() => {
    if (!historyEnabled || !isLoggedIn) return
    const state = useAuthStore.getState()
    const key = getAuthSessionScopeKey(state)
    if (key && state.user?.role !== 'admin') void warmHistoryContext(key)
  }, [historyEnabled, isLoggedIn, authEpoch, userId])

  useEffect(() => {
    if (!isLoggedIn) return
    const requestContext = getAuthSessionContext(useAuthStore.getState())
    if (!requestContext) {
      logout()
      return
    }
    let lastRefreshAt = 0
    let latest = 0
    let inFlight = false
    let disposed = false
    function syncProfile(initial = false, merchantFocus = false) {
      // A merchant may have been suspended since the last request started.
      // Focus supersedes that request, even inside the normal refresh cooldown.
      if (disposed || (!merchantFocus && (inFlight || (!initial && Date.now() - lastRefreshAt < 15_000)))) return
      const revision = ++latest
      inFlight = true
      lastRefreshAt = Date.now()
      fetchMeWithRoleHealing()
        .then((profile) => {
          if (disposed || revision !== latest || !requestContext || !setUser(profile, requestContext)) return
          if (!initial && profile.role === 'admin') {
            const identity = requestContext.userId + ':' + requestContext.sessionId + ':' + requestContext.authEpoch
            void useCapabilitiesStore.getState().revalidate(identity, { skipAuthRefresh: true })
          }
        })
        .catch((err) => {
          if (disposed || revision !== latest || !requestContext || !matchesAuthSessionContext(requestContext, getAuthSessionContext(useAuthStore.getState()))) return
          if (isAuthRefreshUncertainError(err)) {
            notifyAuthRefreshUncertain(
              { userId: requestContext.userId, sessionId: requestContext.sessionId },
              err.attemptId,
            )
            return
          }
          // Weak network/transient failures never discard the session.
          if (err?.response?.status === 401) logout(requestContext)
        })
        .finally(() => { if (revision === latest) inFlight = false })
    }
    function onVisible(event: Event) {
      if (document.visibilityState !== 'visible') return
      syncProfile(false, event.type === 'focus' && useAuthStore.getState().user?.role === 'merchant')
    }
    syncProfile(true)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    window.addEventListener('online', onVisible)
    return () => {
      disposed = true
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
      window.removeEventListener('online', onVisible)
    }
  }, [isLoggedIn, authEpoch, userId, setUser, logout])

  return (
    <Layout>
      <RouteErrorBoundary resetKey={`${location.pathname}:${authEpoch}`}>
        <Suspense fallback={<RouteFallback />}>
          <Outlet />
        </Suspense>
      </RouteErrorBoundary>
    </Layout>
  )
}

function RequireAuth() {
  const isLoggedIn = useAuthStore((s) => s.isLoggedIn)
  const location = useLocation()
  // Track monotonically whether this RequireAuth mount ever rendered an active
  // session. Never resetting the ref during render keeps React 18 StrictMode
  // double-renders and intermediate re-renders before <Navigate>'s effect commits
  // from losing the teardown signal and leaking the outgoing user's URL into returnTo.
  const hadActiveSessionRef = useRef(isLoggedIn)
  useEffect(() => {
    if (isLoggedIn) hadActiveSessionRef.current = true
  }, [isLoggedIn])

  if (!isLoggedIn) {
    if (hadActiveSessionRef.current) {
      // Explicit logout or active-session teardown must not carry the outgoing
      // user's protected URL into /login's returnTo for a subsequent login.
      return <Navigate to="/login" replace />
    }
    let inviteHandoffId: string | null = null
    if (matchRoutes([{ path: '/merchant-support/join' }], { pathname: location.pathname })) {
      const params = new URLSearchParams(location.search)
      inviteHandoffId = stashMerchantSupportInviteToken(params.get('token'), { sourceKey: location.key })
    }
    const returnTo = buildProtectedReturnTo(location)
    const resumeRechargeOrderId = extractRechargeResumeOrderId(location)
    const nextState: Record<string, string> = {}
    if (returnTo) nextState.returnTo = returnTo
    if (inviteHandoffId) nextState.inviteHandoffId = inviteHandoffId
    if (resumeRechargeOrderId) nextState.resumeRechargeOrderId = resumeRechargeOrderId
    return <Navigate to="/login" replace state={Object.keys(nextState).length > 0 ? nextState : undefined} />
  }
  return <Outlet />
}

const merchantDashboardRouteElement = (
  <RoleGuard allowedRoles={['merchant']} requireActiveMerchant merchantCapability="history.read">
    <MerchantDashboardPage />
  </RoleGuard>
)

export default function App() {
  const loadRegistry = useAppStore((state) => state.loadRegistry)
  // SPEC-CATALOG-VIS-001 §3.5：registry 按视角返回不同分类集合。
  // 原来只在挂载时取一次，登录/退出（SPA 不刷新）后不会更新，导致
  // 「退出后仍显示受限分类」「登录后看不到受限分类」两种错误。
  // 依赖 authEpoch：身份每次切换都会 +1，effect 随之重跑并重新拉取。
  const authEpoch = useAuthStore((s) => s.authEpoch)

  useEffect(() => {
    loadRegistry()
  }, [loadRegistry, authEpoch])

  useEffect(() => subscribeToAuthSessionChanges(), [])

  return (
    <BrowserRouter useTransitions={false}>
      <ScrollToTop />
      <Suspense fallback={<StandaloneRouteFallback />}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<LoginPage />} />
          <Route path="/register/complete" element={<RegisterCompletePage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          {/* A banned account has no session; the page runs on the scoped appeal token. */}
          <Route path="/ban-appeal" element={<BanAppealPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />
          <Route path="/reset-password/:token" element={<ResetPasswordPage />} />
          <Route path="/verify-email" element={<VerifyEmailPage />} />
          <Route path="/restore-setup" element={<PortableRestoreSetupPage />} />
          <Route path="/i/:code" element={<InviteRedirectPage />} />
          {/* SPEC-LEGAL-001：五份公开法律文档（未登录可达——注册/下单勾选链接的落地页） */}
          <Route path="/terms" element={<LegalDocumentPage slug="terms" />} />
          <Route path="/privacy" element={<LegalDocumentPage slug="privacy" />} />
          <Route path="/refund" element={<LegalDocumentPage slug="refund" />} />
          <Route path="/points-rules" element={<LegalDocumentPage slug="points-rules" />} />
          <Route path="/about" element={<LegalDocumentPage slug="about" />} />
          <Route path="/credits" element={<CreditsPage />} />

          <Route element={<SessionShell />}>
            <Route path="/" element={<StorePage />} />
            <Route path="/product/:id" element={<ProductDetailPage />} />
            <Route path="/shops/:merchantId" element={<ShopPage />} />

            <Route element={<RequireAuth />}>
              <Route path="/profile" element={<ProfilePage />} />
              <Route path="/profile/browsing-history" element={<BrowsingHistoryPage />} />
              <Route path="/recharge" element={<RechargePage />} />
              <Route path="/orders" element={<OrdersPage />} />
              <Route path="/notifications" element={<NotificationsPage />} />
              <Route path="/support/new" element={<SupportNewPage />} />
              <Route path="/pre-sales/new" element={<PreSalesPage />} />
              <Route element={<SupportWorkspaceLayout />}>
                <Route path="/support" element={<SupportPage />} />
                <Route path="/support/:ticketNo" element={<SupportTicketPage />} />
                <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
              </Route>
              {/* Owner and staff share one workbench; staff keep role=user, the server checks membership. */}
              <Route path="/merchant-support" element={<MerchantSupportPage />} />
              <Route path="/merchant-support/join" element={<MerchantSupportJoinPage />} />
              <Route path="/leaderboard" element={<LeaderboardPage />} />
              <Route
                path="/admin"
                element={
                  <RoleGuard allowedRoles={['admin']}>
                    <AdminPage />
                  </RoleGuard>
                }
              />
              <Route
                path="/admin/products/new"
                element={
                  <RoleGuard allowedRoles={['admin']}>
                    <AdminAccessGate tab="products" action="edit">
                      <ProductCreatePage />
                    </AdminAccessGate>
                  </RoleGuard>
                }
              />
              <Route
                path="/admin/products/:id/edit"
                element={
                  <RoleGuard allowedRoles={['admin']}>
                    <AdminAccessGate tab="products" action="edit">
                      <ProductEditPage actor="admin" />
                    </AdminAccessGate>
                  </RoleGuard>
                }
              />
              <Route path="/merchant/apply" element={<MerchantApplyPage />} />
              <Route
                path="/merchant/products/new"
                element={
                  <RoleGuard allowedRoles={['merchant']} requireActiveMerchant merchantCapability="catalog.write">
                    <ProductCreateWizard />
                  </RoleGuard>
                }
              />
              <Route
                path="/merchant/products/:id/edit"
                element={
                  <RoleGuard allowedRoles={['merchant']} requireActiveMerchant merchantCapability="catalog.write">
                    <ProductEditPage actor="merchant" />
                  </RoleGuard>
                }
              />
              <Route
                path="/merchant/dashboard"
                element={
                  <RoleGuard allowedRoles={['merchant']} requireActiveMerchant merchantCapability="operations.read">
                    <MerchantShell active="operations">
                      <Dashboard />
                    </MerchantShell>
                  </RoleGuard>
                }
              />
              <Route
                path="/merchant/workbench"
                element={
                  <RoleGuard allowedRoles={['merchant']} requireActiveMerchant merchantCapability="operations.read">
                    <MerchantShell active="workbench">
                      <WorkbenchPage />
                    </MerchantShell>
                  </RoleGuard>
                }
              />
              <Route
                path="/merchant/reviews"
                element={
                  <RoleGuard
                    allowedRoles={['merchant']}
                    requireActiveMerchant
                    merchantCapability="history.read"
                    allowedMerchantStatuses={['active', 'suspended']}
                  >
                    <MerchantShell active="reviews">
                      <MerchantReviewsPage />
                    </MerchantShell>
                  </RoleGuard>
                }
              />
              <Route
                path="/merchant/customer-service"
                element={
                  <RoleGuard
                    allowedRoles={['merchant']}
                    requireActiveMerchant
                    merchantCapability="history.read"
                    allowedMerchantStatuses={['active', 'suspended']}
                  >
                    <MerchantShell active="customerService">
                      <MerchantCustomerServicePage />
                    </MerchantShell>
                  </RoleGuard>
                }
              />
              <Route
                path="/merchant/promotions"
                element={
                  <RoleGuard allowedRoles={['merchant']} requireActiveMerchant merchantCapability="marketing.write">
                    <MerchantShell active="promotions">
                      <MerchantPromotionPage />
                    </MerchantShell>
                  </RoleGuard>
                }
              />
              <Route path="/merchant" element={merchantDashboardRouteElement} />
              <Route path="/merchant/orders" element={merchantDashboardRouteElement} />
              <Route path="/merchant/orders/:orderId" element={merchantDashboardRouteElement} />
              <Route
                path="/merchant/category-applications"
                element={
                  <RoleGuard allowedRoles={['merchant']} requireActiveMerchant merchantCapability="catalog.write">
                    <MerchantDashboardPage />
                  </RoleGuard>
                }
              />
            </Route>

            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Routes>
      </Suspense>
      <Toast />
    </BrowserRouter>
  )
}
