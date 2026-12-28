import { useCallback, type ReactNode } from 'react'
import { matchRoutes, useLocation, useNavigate } from 'react-router-dom'
import {
  BarChart3,
  DollarSign,
  FilePlus2,
  Headset,
  ListTodo,
  Megaphone,
  MessageSquareText,
  MessagesSquare,
  Package,
  Settings,
  ShoppingBag,
  Sparkles,
  Store,
} from 'lucide-react'
import { useAuthStore } from '../../stores/authStore'
import { useAppStore } from '../../stores/appStore'
import { getAuthSessionScopeKey } from '../../auth/sessionContext'
import { canReadMerchantOperations, canReadMerchantReviews, hasMerchantSupportEntry, isMerchantReadOnly } from '../../auth/merchantAccess'
import { getMerchantSupportBadgeInfo, MERCHANT_SUPPORT_ENTRY_LABEL } from '../support/SupportEntryLinks'
import {
  DEFAULT_TICKET_RETURN,
  isBuyerSupportEntryRoute,
  prepareSupportReturnStateForPush,
} from '../../utils/supportReturnNavigation'
import PanelNav, { type PanelNavGroup, type PanelNavPresentation } from '../navigation/PanelNav'
import PanelShell from '../navigation/PanelShell'
import MerchantReadOnlyBanner from './MerchantReadOnlyBanner'

export type MerchantTabKey =
  | 'dashboard'
  | 'workbench'
  | 'products'
  | 'orders'
  | 'reviews'
  | 'settlements'
  | 'profile'
  | 'operations'
  | 'promotions'
  | 'categoryApplications'
  | 'support'
  | 'conversations'
  | 'customerService'

export interface MerchantTab {
  key: MerchantTabKey
  label: string
  Icon: typeof Store
  /** Tabs with a path are their own route; the rest are panels of /merchant. */
  path?: string
}

export const MERCHANT_TABS: MerchantTab[] = [
  { key: 'dashboard', label: '概览', Icon: Store },
  { key: 'workbench', label: '商家待办', Icon: ListTodo, path: '/merchant/workbench' },
  { key: 'products', label: '商品管理', Icon: Package },
  { key: 'orders', label: '订单管理', Icon: ShoppingBag },
  { key: 'operations', label: '经营数据', Icon: BarChart3, path: '/merchant/dashboard' },
  { key: 'promotions', label: '推广中心', Icon: Megaphone, path: '/merchant/promotions' },
  { key: 'conversations', label: MERCHANT_SUPPORT_ENTRY_LABEL, Icon: MessagesSquare, path: '/merchant-support' },
  { key: 'customerService', label: '付费客服', Icon: Sparkles, path: '/merchant/customer-service' },
  { key: 'reviews', label: '评价管理', Icon: MessageSquareText, path: '/merchant/reviews' },
  { key: 'support', label: '联系平台', Icon: Headset, path: '/support/new?as=merchant' },
  { key: 'settlements', label: '结算管理', Icon: DollarSign },
  { key: 'profile', label: '商家资料', Icon: Settings },
  { key: 'categoryApplications', label: '分类申请', Icon: FilePlus2 },
]

const MERCHANT_TAB_MAP: ReadonlyMap<MerchantTabKey, MerchantTab> = new Map(
  MERCHANT_TABS.map((tab) => [tab.key, tab]),
)

function navItems(keys: readonly MerchantTabKey[]) {
  return keys.map((key) => {
    const tab = MERCHANT_TAB_MAP.get(key)!
    return { id: tab.key, label: tab.label, icon: tab.Icon }
  })
}

export const MERCHANT_NAV_GROUPS: PanelNavGroup<MerchantTabKey>[] = [
  {
    id: 'shop_ops',
    title: '店铺经营',
    items: navItems(['dashboard', 'workbench', 'products', 'orders', 'operations', 'promotions']),
  },
  {
    id: 'customer_service',
    title: '客户与评价',
    items: navItems(['conversations', 'customerService', 'reviews', 'support']),
  },
  {
    id: 'finance_settings',
    title: '结算与设置',
    items: navItems(['settlements', 'profile', 'categoryApplications']),
  },
]

/** Router state key used to open a /merchant panel from another merchant route. */
export const MERCHANT_TAB_STATE = 'merchantTab'

const HISTORICAL_TABS = new Set<MerchantTabKey>(['orders', 'reviews', 'settlements', 'profile', 'customerService', 'support'])

export function isHistoricalMerchantTab(tab: MerchantTabKey) {
  return HISTORICAL_TABS.has(tab)
}

export function MerchantNav({
  activeKey,
  onSelect,
  willNavigateAway,
  navPresentation = 'sidebar',
}: {
  activeKey: MerchantTabKey | null
  onSelect: (tab: MerchantTab) => void
  /** Marks items that trigger a route change so cross-route focus handoff survives async unmount/mount. */
  willNavigateAway?: (key: MerchantTabKey) => boolean
  navPresentation?: PanelNavPresentation
}) {
  const user = useAuthStore((s) => s.user)
  const merchantSummary = useAppStore((s) => s.merchantSupportSummary)
  const conversationsBadge = getMerchantSupportBadgeInfo(merchantSummary).count

  const isTabAvailable = useCallback(
    (key: MerchantTabKey) => {
      if (key === 'operations' || key === 'workbench') return canReadMerchantOperations(user)
      if (key === 'dashboard') return !user || canReadMerchantOperations(user)
      if (key === 'reviews') return canReadMerchantReviews(user)
      if (key === 'conversations') return hasMerchantSupportEntry(user)
      return !isMerchantReadOnly(user) || isHistoricalMerchantTab(key)
    },
    [user],
  )

  const handleSelect = useCallback(
    (key: MerchantTabKey) => {
      const tab = MERCHANT_TAB_MAP.get(key)
      if (tab) onSelect(tab)
    },
    [onSelect],
  )

  return (
    <PanelNav<MerchantTabKey>
      groups={MERCHANT_NAV_GROUPS}
      activeItem={activeKey}
      onSelect={handleSelect}
      isItemAvailable={isTabAvailable}
      badges={conversationsBadge > 0 ? { conversations: conversationsBadge } : undefined}
      breadcrumbRoot="商家中心"
      fallbackLabel="选择面板"
      testIdPrefix="merchant"
      desktopBreakpoint="lg"
      navPresentation={navPresentation}
      collapsibleGroups={false}
      sidebarWidthClassName="w-56 xl:w-60"
      sidebarSurface="card"
      navAriaLabel="商家中心"
      drawerTitle="商家中心导航"
      drawerDescription="选择要前往的商家面板"
      drawerNavAriaLabel="移动端商家导航"
      mobileTriggerAriaLabel="商家中心导航菜单"
      islandScope="merchant"
      islandTriggerLabel="切换商家面板"
      willNavigateAway={willNavigateAway}
    />
  )
}

function isActiveMerchantSupportTab(
  tab: MerchantTab,
  active: MerchantTabKey | null,
  location: { pathname: string; search: string },
): boolean {
  if (!tab.path || tab.key !== active || !isBuyerSupportEntryRoute(tab.path)) {
    return false
  }
  const [tabPath, tabQuery = ''] = tab.path.split('?')
  if (!matchRoutes([{ path: tabPath }], { pathname: location.pathname })) return false
  const requiredParams = new URLSearchParams(tabQuery)
  const currentParams = new URLSearchParams(location.search)
  for (const [key, value] of requiredParams.entries()) {
    if (currentParams.get(key) !== value) return false
  }
  return true
}

/** Gives all merchant workspace pages the unified PanelShell navigation rail & mobile drawer. */
export default function MerchantShell({
  active,
  onSelectLocalTab,
  navPresentation = 'sidebar',
  children,
}: {
  active: MerchantTabKey | null
  /** Optional handler for local /merchant panel switching without route navigation. */
  onSelectLocalTab?: (key: MerchantTabKey) => void
  /** 'drawer' hides the desktop 240px sidebar so full-screen workbenches (e.g. /merchant-support) use 100% width. */
  navPresentation?: PanelNavPresentation
  children: ReactNode
}) {
  const navigate = useNavigate()
  const location = useLocation()
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const handleSelect = useCallback(
    (tab: MerchantTab) => {
      if (tab.path) {
        if (isBuyerSupportEntryRoute(tab.path)) {
          // P2-03: Re-clicking the already-active support composer tab (including parameterized
          // `/support/new?as=merchant&orderId=...`) must not push a duplicate history entry or
          // wipe the original merchant return target & unsent form draft.
          if (isActiveMerchantSupportTab(tab, active, location)) {
            return
          }
          const returnState = prepareSupportReturnStateForPush({
            location: { pathname: location.pathname, search: location.search },
            currentSessionKey,
            allowHistoryBack: true,
            defaultSupportLabel: DEFAULT_TICKET_RETURN.returnLabel,
          })
          navigate(tab.path, returnState ? { state: returnState } : undefined)
          return
        }
        navigate(tab.path)
      } else if (onSelectLocalTab) {
        onSelectLocalTab(tab.key)
      } else {
        navigate('/merchant', { state: { [MERCHANT_TAB_STATE]: tab.key } })
      }
    },
    [active, currentSessionKey, location, navigate, onSelectLocalTab],
  )

  const willNavigateAway = useCallback(
    (key: MerchantTabKey) => {
      const tab = MERCHANT_TAB_MAP.get(key)
      if (tab && isActiveMerchantSupportTab(tab, active, location)) {
        return false
      }
      return Boolean(tab?.path) || !onSelectLocalTab
    },
    [active, location, onSelectLocalTab],
  )

  return (
    <PanelShell
      desktopBreakpoint="lg"
      navPresentation={navPresentation}
      nav={<MerchantNav activeKey={active} onSelect={handleSelect} willNavigateAway={willNavigateAway} navPresentation={navPresentation} />}
      banner={<MerchantReadOnlyBanner />}
      contentClassName={navPresentation === 'drawer' ? 'flex-1 min-w-0 min-h-0 flex flex-col' : 'flex-1 min-w-0'}
    >
      {children}
    </PanelShell>
  )
}
