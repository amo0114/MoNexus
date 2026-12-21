import { Suspense, useCallback, useEffect, useState } from 'react'
import { Loader2, ShieldOff } from 'lucide-react'
import AdminNav, { AdminTab, ADMIN_NAV_GROUPS } from '../components/admin/AdminNav'
import PanelShell from '../components/navigation/PanelShell'
import { getSupportQueueSummary } from '../api/support'
import { useAdminCapabilities } from '../stores/adminCapabilities'
import { useAdminAccess } from '../auth/adminAccess'
import EmptyState from '../components/ui/EmptyState'
import ErrorState from '../components/ui/ErrorState'
import { TableSkeleton } from '../components/ui/Skeleton'
import { lazyRoute } from '../lib/chunkRecovery'

const AdminDashboardPanel = lazyRoute(() => import('../components/admin/AdminDashboardPanel'))
const AdminMerchantPanel = lazyRoute(() => import('../components/admin/AdminMerchantPanel'))
const AdminSettlementPanel = lazyRoute(() => import('../components/admin/AdminSettlementPanel'))
const AdminProductPanel = lazyRoute(() => import('../components/admin/AdminProductPanel'))
const AdminPointLogPanel = lazyRoute(() => import('../components/admin/AdminPointLogPanel'))
const AdminAuditPanel = lazyRoute(() => import('../components/admin/AdminAuditPanel'))
const AdminUserTable = lazyRoute(() => import('../components/admin/AdminUserTable'))
const AdminOrderTable = lazyRoute(() => import('../components/admin/AdminOrderTable'))
const AnnouncementsAdmin = lazyRoute(() => import('../components/admin/AnnouncementsAdmin'))
const AdminFileGovernance = lazyRoute(() => import('../components/admin/AdminFileGovernance'))
const PortableBackupPanel = lazyRoute(() => import('../components/admin/PortableBackupPanel'))
const AbuseProtectionPanel = lazyRoute(() => import('../components/admin/AbuseProtectionPanel'))
const AdminStoragePanel = lazyRoute(() => import('../components/admin/AdminStoragePanel'))
const AdminMerchandisingPage = lazyRoute(() => import('../components/merchandising/AdminMerchandisingPage'))
const AdminCategoryManager = lazyRoute(() => import('../components/catalog/AdminCategoryManager'))
const AdminReviewPanel = lazyRoute(() => import('../components/admin/AdminReviewPanel'))
const AdminRechargePage = lazyRoute(() => import('../components/admin/recharge/AdminRechargePage'))
const AdminConfigPanel = lazyRoute(() => import('../components/admin/AdminConfigPanel'))
const WalletIntegrityPanel = lazyRoute(() => import('../components/admin/governance/WalletIntegrityPanel'))
const AdminExportsPanel = lazyRoute(() => import('../components/admin/governance/Exports').then(module => ({ default: module.AdminExportsPanel })))
const AdminSupportPanel = lazyRoute(() => import('../components/admin/AdminSupportPanel'))
const AdminCustomerServicePanel = lazyRoute(() => import('../components/admin/AdminCustomerServicePanel'))
const AdminFakaTasksPanel = lazyRoute(() => import('../components/admin/AdminFakaTasksPanel'))

export type { AdminTab }
export { ADMIN_NAV_GROUPS }

const STATEFUL_TABS: Set<AdminTab> = new Set([
  'merchants',
  'settlements',
  'products',
  'logs',
  'audit',
])

const TAB_ORDER: AdminTab[] = ADMIN_NAV_GROUPS.flatMap((g) => g.items.map((i) => i.id))

export default function AdminPage() {
  const access = useAdminAccess()
  const { optionalFulfillment } = useAdminCapabilities()
  const canEnter = (tab: AdminTab) => access.canEnter(tab)
    && (tab !== 'faka' || optionalFulfillment?.mounted !== false)
  // Notification deeplinks: /admin?tab=support&ticket=MNTK… (read once on entry).
  const [requestedTab, setRequestedTab] = useState<AdminTab | null>(() => {
    const tab = new URLSearchParams(window.location.search).get('tab')
    return TAB_ORDER.includes(tab as AdminTab) ? (tab as AdminTab) : null
  })
  const [deeplinkTicket] = useState(() => new URLSearchParams(window.location.search).get('ticket'))
  const [supportBadge, setSupportBadge] = useState(0)
  const canSupport = access.canEnter('support')
  const refreshSupportBadge = useCallback(() => {
    if (!canSupport) return
    getSupportQueueSummary()
      .then((s) => setSupportBadge(s.unassigned + s.overdue))
      .catch(() => setSupportBadge(0))
  }, [canSupport])
  useEffect(() => { refreshSupportBadge() }, [refreshSupportBadge])
  const [visitedTabs, setVisitedTabs] = useState<Set<AdminTab>>(() => new Set())
  // Derived so a revoked tab falls back to the first entry still allowed.
  const activeTab: AdminTab | null = requestedTab && canEnter(requestedTab)
    ? requestedTab
    : TAB_ORDER.find(canEnter) ?? null
  const handleTabChange = useCallback((nextTab: AdminTab) => {
    if (nextTab === activeTab) return
    setRequestedTab(nextTab)
  }, [activeTab])
  useEffect(() => {
    if (!activeTab || !STATEFUL_TABS.has(activeTab)) return
    setVisitedTabs((prev) => {
      if (prev.has(activeTab)) return prev
      const next = new Set(prev)
      next.add(activeTab)
      return next
    })
  }, [activeTab])
  // Keep-alive panels the admin can no longer enter are unmounted, which stops their requests.
  const keepAlive = (tab: AdminTab) => visitedTabs.has(tab) && access.canEnter(tab)
  if (access.mode === 'pending') {
    return (
      <div className="card flex min-h-[320px] items-center justify-center gap-2 text-sm text-[var(--color-text-muted)]" role="status" data-testid="admin-access-loading">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        正在读取后台权限…
      </div>
    )
  }
  if (access.mode === 'error') {
    return (
      <div className="card" data-testid="admin-access-error">
        <ErrorState title="无法读取后台权限" description={access.errorMessage ?? undefined} onRetry={access.reload} />
      </div>
    )
  }
  if (!activeTab) {
    return (
      <div className="card" data-testid="admin-access-none">
        <EmptyState icon={ShieldOff} spotIcon="status-forbidden" title="暂无可用的后台权限" description="当前账号没有任何后台入口的授权，请联系超级管理员分配权限。" />
      </div>
    )
  }
  return (
    <PanelShell
      className="fade-in"
      desktopBreakpoint="xl"
      nav={<AdminNav activeTab={activeTab} onTabChange={handleTabChange} isTabAvailable={canEnter} badges={{ support: supportBadge }} />}
      banner={access.mode === 'legacy' ? (
        <p className="card mb-4 text-sm" role="status">暂时无法验证完整权限。只显示兼容的只读页面，管理操作不可用。</p>
      ) : undefined}
      contentClassName="flex-grow min-w-0 card p-4 xl:p-6 min-h-[600px]"
    >
      {/* Stateless / self-managed panels: conditional mount */}
          <Suspense fallback={<TableSkeleton rows={5} />}>
            {activeTab === 'dashboard' && <AdminDashboardPanel />}
            {activeTab === 'users' && <AdminUserTable />}
            {activeTab === 'orders' && <AdminOrderTable />}
            {activeTab === 'recharge' && <AdminRechargePage />}
            {activeTab === 'faka' && <AdminFakaTasksPanel />}
            {activeTab === 'abuse' && <AbuseProtectionPanel />}
            {activeTab === 'files' && <AdminFileGovernance />}
            {activeTab === 'storage' && <AdminStoragePanel />}
            {activeTab === 'announcements' && <AnnouncementsAdmin />}
            {activeTab === 'merchandising' && <AdminMerchandisingPage />}
            {activeTab === 'catalogGovernance' && <AdminCategoryManager />}
            {activeTab === 'reviews' && <AdminReviewPanel />}
            {activeTab === 'config' && <AdminConfigPanel />}
            {activeTab === 'backup' && <PortableBackupPanel />}
            {activeTab === 'walletIntegrity' && <WalletIntegrityPanel />}
            {activeTab === 'exports' && <AdminExportsPanel />}
            {activeTab === 'support' && <AdminSupportPanel initialTicketNo={deeplinkTicket} onQueueChange={refreshSupportBadge} />}
            {activeTab === 'customerService' && <AdminCustomerServicePanel />}
            {/* Stateful panels originally owned by AdminPage host: keep-alive */}
            {keepAlive('merchants') && (
              <div hidden={activeTab !== 'merchants'} className={activeTab === 'merchants' ? undefined : 'hidden'}>
                <AdminMerchantPanel active={activeTab === 'merchants'} />
              </div>
            )}
            {keepAlive('settlements') && (
              <div hidden={activeTab !== 'settlements'} className={activeTab === 'settlements' ? undefined : 'hidden'}>
                <AdminSettlementPanel active={activeTab === 'settlements'} />
              </div>
            )}
            {keepAlive('products') && (
              <div hidden={activeTab !== 'products'} className={activeTab === 'products' ? undefined : 'hidden'}>
                <AdminProductPanel active={activeTab === 'products'} />
              </div>
            )}
            {keepAlive('logs') && (
              <div hidden={activeTab !== 'logs'} className={activeTab === 'logs' ? undefined : 'hidden'}>
                <AdminPointLogPanel active={activeTab === 'logs'} />
              </div>
            )}
            {keepAlive('audit') && (
              <div hidden={activeTab !== 'audit'} className={activeTab === 'audit' ? undefined : 'hidden'}>
                <AdminAuditPanel active={activeTab === 'audit'} />
              </div>
            )}
          </Suspense>
    </PanelShell>
  )
}
