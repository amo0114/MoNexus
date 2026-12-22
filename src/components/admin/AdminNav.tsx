import {
  LayoutDashboard,
  ShoppingCart,
  Wallet,
  Activity,
  Store,
  DollarSign,
  Package,
  Cable,
  ShoppingBag,
  Tags,
  UsersRound,
  ShieldAlert,
  ClipboardList,
  FolderLock,
  HardDrive,
  Megaphone,
  MessageSquareWarning,
  Settings,
  DatabaseBackup,
  FileSpreadsheet,
  ScanSearch,
  Headset,
  Bot,
} from 'lucide-react'
import PanelNav, { type PanelNavGroup, type PanelNavItem } from '../navigation/PanelNav'

export type AdminTab =
  | 'dashboard'
  | 'users'
  | 'products'
  | 'orders'
  | 'logs'
  | 'audit'
  | 'files'
  | 'merchants'
  | 'settlements'
  | 'announcements'
  | 'config'
  | 'backup'
  | 'faka'
  | 'abuse'
  | 'storage'
  | 'merchandising'
  | 'catalogGovernance'
  | 'reviews'
  | 'recharge'
  | 'walletIntegrity'
  | 'exports'
  | 'support'
  | 'customerService'

export type AdminNavItem = PanelNavItem<AdminTab>
export type AdminNavGroup = PanelNavGroup<AdminTab>

export const ADMIN_NAV_GROUPS: AdminNavGroup[] = [
  {
    id: 'overview',
    title: '业务概览',
    items: [
      { id: 'dashboard', label: '数据仪表盘', icon: LayoutDashboard },
      { id: 'orders', label: '订单记录', icon: ShoppingCart },
      { id: 'support', label: '客服工单', icon: Headset },
      { id: 'recharge', label: '充值支付', icon: Wallet },
      { id: 'logs', label: '积分流水', icon: Activity },
      { id: 'walletIntegrity', label: '资金巡检', icon: ScanSearch, gated: true },
    ],
  },
  {
    id: 'merchant_settlement',
    title: '商家与结算',
    items: [
      { id: 'merchants', label: '商家管理', icon: Store },
      { id: 'settlements', label: '结算管理', icon: DollarSign },
      { id: 'customerService', label: '付费客服', icon: Bot },
    ],
  },
  {
    id: 'product_delivery',
    title: '商品与交付',
    items: [
      { id: 'products', label: '商品与库存', icon: Package },
      { id: 'faka', label: '自动开通任务', icon: Cable },
      { id: 'merchandising', label: '营销与陈列', icon: ShoppingBag },
      { id: 'catalogGovernance', label: '目录治理', icon: Tags },
      { id: 'reviews', label: '评价治理', icon: MessageSquareWarning },
    ],
  },
  {
    id: 'user_risk',
    title: '用户与风控',
    items: [
      { id: 'users', label: '用户管理', icon: UsersRound },
      { id: 'abuse', label: '注册与激励风控', icon: ShieldAlert },
      { id: 'audit', label: '操作审计', icon: ClipboardList },
    ],
  },
  {
    id: 'system_ops',
    title: '系统与运维',
    items: [
      { id: 'files', label: '文件治理', icon: FolderLock },
      { id: 'storage', label: '对象存储', icon: HardDrive },
      { id: 'announcements', label: '公告管理', icon: Megaphone },
      { id: 'config', label: '系统配置', icon: Settings },
      { id: 'backup', label: '数据备份与恢复', icon: DatabaseBackup },
      { id: 'exports', label: '导出任务', icon: FileSpreadsheet, gated: true },
    ],
  },
]

export function findGroupForTab(tab: AdminTab): AdminNavGroup | undefined {
  return ADMIN_NAV_GROUPS.find((g) => g.items.some((item) => item.id === tab))
}

export function findItemForTab(tab: AdminTab): AdminNavItem | undefined {
  for (const group of ADMIN_NAV_GROUPS) {
    const item = group.items.find((i) => i.id === tab)
    if (item) return item
  }
  return undefined
}

interface AdminNavProps {
  activeTab: AdminTab
  onTabChange: (tab: AdminTab) => void
  /** Decides every entry; without it only non-gated (legacy) entries show. */
  isTabAvailable?: (tab: AdminTab) => boolean
  /** Pending-work counts shown beside an entry. */
  badges?: Partial<Record<AdminTab, number>>
}

export default function AdminNav({ activeTab, onTabChange, isTabAvailable, badges }: AdminNavProps) {
  return (
    <PanelNav<AdminTab>
      groups={ADMIN_NAV_GROUPS}
      activeItem={activeTab}
      onSelect={onTabChange}
      isItemAvailable={isTabAvailable}
      badges={badges}
      testIdPrefix="admin"
      desktopBreakpoint="xl"
      collapsibleGroups
      sidebarWidthClassName="w-56"
      sidebarSurface="plain"
      navAriaLabel="管理后台导航"
      drawerTitle="管理后台导航"
      drawerDescription="选择要前往的管理面板"
      drawerNavAriaLabel="移动端管理导航"
      mobileTriggerAriaLabel="管理后台导航菜单"
      islandScope="admin"
      islandTriggerLabel="切换后台面板"
      willNavigateAway={() => false}
    />
  )
}
