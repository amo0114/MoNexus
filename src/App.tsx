import { BrowserRouter, Routes, Route, Navigate, Outlet, matchRoutes, useLocation } from 'react-router-dom'
import { lazy, Suspense, useEffect } from 'react'
import { useAuthStore } from './stores/authStore'
import { useAppStore } from './stores/appStore'
import { fetchMeWithRoleHealing } from './api/auth'
import { subscribeToAuthSessionChanges } from './auth/sessionStorageSync'
import { getAuthSessionContext, matchesAuthSessionContext } from './auth/sessionContext'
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
import { markChunkLoadSucceeded } from './lib/chunkRecovery'
import { buildProtectedReturnTo, extractRechargeResumeOrderId } from './utils/returnTo'
import { stashMerchantSupportInviteToken } from './utils/merchantSupportInviteHandoff'

const ForgotPasswordPage = lazy(() => import('./pages/ForgotPasswordPage'))
const ResetPasswordPage = lazy(() => import('./pages/ResetPasswordPage'))
const VerifyEmailPage = lazy(() => import('./pages/VerifyEmailPage'))
const InviteRedirectPage = lazy(() => import('./pages/InviteRedirectPage'))
const ProductDetailPage = lazy(() => import('./pages/ProductDetailPage'))
const ShopPage = lazy(() => import('./pages/ShopPage'))
const ProfilePage = lazy(() => import('./pages/ProfilePage'))
const LeaderboardPage = lazy(() => import('./pages/LeaderboardPage'))
const AdminPage = lazy(() => import('./pages/AdminPage'))
const MerchantApplyPage = lazy(() => import('./pages/MerchantApplyPage'))
const MerchantDashboardPage = lazy(() => import('./pages/MerchantDashboardPage'))
const MerchantPromotionPage = lazy(() => import('./components/merchandising/MerchantPromotionPage'))
const Dashboard = lazy(() => import('./pages/merchant/Dashboard'))
const ProductCreateWizard = lazy(() => import('./pages/merchant/ProductCreateWizard'))
const ProductEditPage = lazy(() => import('./pages/merchant/ProductEditPage'))
const WorkbenchPage = lazy(() => import('./pages/merchant/WorkbenchPage'))
const MerchantReviewsPage = lazy(() => import('./pages/merchant/MerchantReviewsPage'))
const ProductCreatePage = lazy(() => import('./pages/admin/ProductCreatePage'))
const PortableRestoreSetupPage = lazy(() => import('./pages/PortableRestoreSetupPage'))
const LegalDocumentPage = lazy(() => import('./pages/legal/LegalDocumentPage'))
const CreditsPage = lazy(() => import('./pages/CreditsPage'))
const NotificationsPage = lazy(() => import('./pages/NotificationsPage'))
const SupportPage = lazy(() => import('./pages/SupportPage'))
const SupportNewPage = lazy(() => import('./pages/SupportNewPage'))
const SupportTicketPage = lazy(() => import('./pages/SupportTicketPage'))
const BanAppealPage = lazy(() => import('./pages/BanAppealPage'))
const MerchantSupportPage = lazy(() => import('./pages/MerchantSupportPage'))
const MerchantSupportJoinPage = lazy(() => import('./pages/MerchantSupportJoinPage'))
const OrdersPage = lazy(() => import('./pages/OrdersPage'))
const RechargePage = lazy(() => import('./pages/RechargePage'))

function RouteSettledMarker() {
  const { pathname } = useLocation()
  useEffect(() => {
    markChunkLoadSucceeded()
  }, [pathname])
  return null
}

function SessionShell() {
  const location = useLocation()
  const isLoggedIn = useAuthStore((s) => s.isLoggedIn)
  const authEpoch = useAuthStore((s) => s.authEpoch)
  const userId = useAuthStore((s) => s.user?.id ?? null)
  const setUser = useAuthStore((s) => s.setUser)
  const logout = useAuthStore((s) => s.logout)

  useEffect(() => {
    if (!isLoggedIn) return
    const requestContext = getAuthSessionContext(useAuthStore.getState())
    if (!requestContext) {
      logout()
      return
    }
    fetchMeWithRoleHealing()
      .then((profile) => {
        setUser(profile, requestContext)
      })
      .catch((err) => {
        // role-skew healing failed (refresh rejected) — only logout on hard auth errors.
        // Transient network failures should not boot the user.
        if (
          err?.response?.status === 401
          && matchesAuthSessionContext(requestContext, getAuthSessionContext(useAuthStore.getState()))
        ) {
          logout(requestContext)
        }
      })
  }, [isLoggedIn, authEpoch, userId, setUser, logout])

  return (
    <Layout>
      <RouteErrorBoundary resetKey={`${location.pathname}:${authEpoch}`}>
        <Suspense fallback={<RouteFallback />}>
          <RouteSettledMarker />
          <Outlet />
        </Suspense>
      </RouteErrorBoundary>
    </Layout>
  )
}

function RequireAuth() {
  const isLoggedIn = useAuthStore((s) => s.isLoggedIn)
  const location = useLocation()
  if (!isLoggedIn) {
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
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          {/* A banned account has no session; the page runs on the scoped appeal token. */}
          <Route path="/ban-appeal" element={<BanAppealPage />} />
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
              <Route path="/recharge" element={<RechargePage />} />
              <Route path="/orders" element={<OrdersPage />} />
              <Route path="/notifications" element={<NotificationsPage />} />
              <Route path="/support" element={<SupportPage />} />
              <Route path="/support/new" element={<SupportNewPage />} />
              <Route path="/support/:ticketNo" element={<SupportTicketPage />} />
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
                  <RoleGuard allowedRoles={['merchant']} requireActiveMerchant merchantCapability="history.read">
                    <MerchantShell active="operations">
                      <Dashboard />
                    </MerchantShell>
                  </RoleGuard>
                }
              />
              <Route
                path="/merchant/workbench"
                element={
                  <RoleGuard allowedRoles={['merchant']} requireActiveMerchant merchantCapability="history.read">
                    <MerchantShell active="dashboard">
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
              <Route path="/merchant/category-applications" element={merchantDashboardRouteElement} />
            </Route>

            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Routes>
      </Suspense>
      <Toast />
    </BrowserRouter>
  )
}
