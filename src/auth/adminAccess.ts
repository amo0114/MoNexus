import type { AdminTab } from '../components/admin/AdminNav'
import { useAdminCapabilities, type AdminActionPermission } from '../stores/adminCapabilities'
import type { GovernanceFeature } from '../types/governance'

interface TabAccessRule {
  readonly entryAllOf: readonly AdminActionPermission[]
  readonly entryAnyOf?: readonly AdminActionPermission[]
  /** Governance-only tabs also need their feature switched on. */
  readonly feature?: GovernanceFeature
  /** Extra checks per section/button; never implies other permissions. */
  readonly actions: Readonly<Record<string, readonly AdminActionPermission[]>>
}

/** Mirror of docs/api/governance-v1/admin-navigation.json (navigation contract 1.3.0); a unit test guards drift. */
export const ADMIN_TAB_ACCESS = {
  dashboard: {
    entryAllOf: ['catalog.read'],
    actions: {},
  },
  users: {
    entryAllOf: ['users.read'],
    actions: {
      ban: ['users.ban'],
      sessionNetwork: ['users.read', 'users.network.read'],
      securityEventNetwork: ['users.read', 'audit.details.read', 'users.network.read'],
      wallet: ['points.read'],
      adjustPoints: ['points.adjust'],
      orders: ['orders.read'],
      audit: ['audit.read'],
      auditDetails: ['audit.details.read'],
      authorizations: ['admin.permissions.manage'],
    },
  },
  products: {
    entryAllOf: ['catalog.read'],
    actions: {
      edit: ['catalog.write'],
      inventory: ['inventory.manage'],
      ai: ['ai.manage'],
      videos: ['videos.read'],
      manageVideos: ['videos.manage'],
      uploadImage: ['files.manage'],
    },
  },
  orders: {
    entryAllOf: ['orders.read'],
    actions: {
      detail: ['orders.delivery.read'],
      resolve: ['orders.resolve'],
      executeAfterSales: ['orders.after_sales.execute'],
      uploadDelivery: ['files.manage'],
    },
  },
  logs: {
    entryAllOf: ['points.read'],
    actions: {
      adjust: ['points.adjust'],
    },
  },
  audit: {
    entryAllOf: ['audit.read'],
    actions: {
      detail: ['audit.details.read'],
    },
  },
  files: {
    entryAllOf: ['orders.delivery.read'],
    actions: {
      revoke: ['files.manage'],
    },
  },
  merchants: {
    entryAllOf: ['merchants.read'],
    actions: {
      review: ['merchants.review'],
      suspendRestore: ['merchants.suspend'],
      commission: ['settings.manage'],
    },
  },
  settlements: {
    entryAllOf: ['settlements.read'],
    actions: {
      preview: ['settlements.preview'],
      execute: ['settlements.execute'],
    },
  },
  announcements: {
    entryAllOf: ['announcements.read'],
    actions: {
      write: ['announcements.write'],
    },
  },
  config: {
    entryAllOf: [],
    entryAnyOf: ['settings.manage', 'payments.providers.configure'],
    actions: {
      system: ['settings.manage'],
      paymentProviders: ['payments.providers.configure'],
      ai: ['ai.manage'],
    },
  },
  backup: {
    entryAllOf: [],
    entryAnyOf: ['backups.status.read', 'backups.archive.export', 'backups.restore'],
    actions: {
      status: ['backups.status.read'],
      export: ['backups.archive.export'],
      restore: ['backups.restore'],
    },
  },
  faka: {
    entryAllOf: ['orders.read'],
    actions: {
      retryRevoke: ['orders.resolve'],
    },
  },
  abuse: {
    entryAllOf: ['settings.manage'],
    actions: {},
  },
  storage: {
    entryAllOf: ['settings.manage'],
    actions: {},
  },
  merchandising: {
    entryAllOf: ['marketing.read'],
    actions: {
      write: ['marketing.write'],
    },
  },
  catalogGovernance: {
    entryAllOf: ['catalog.read'],
    actions: {
      write: ['catalog.write'],
    },
  },
  reviews: {
    entryAllOf: ['catalog.read'],
    actions: {
      moderate: ['catalog.write'],
    },
  },
  recharge: {
    entryAllOf: ['payments.read'],
    actions: {
      reviewRefund: ['payments.refunds.review'],
      resolveDisputeRecovery: ['payments.disputes.resolve'],
      otherPaymentCommands: ['settings.manage'],
    },
  },
  walletIntegrity: {
    entryAllOf: ['wallet.integrity.read'],
    feature: 'walletIntegrity',
    actions: {
      recheck: ['wallet.integrity.read'],
    },
  },
  exports: {
    entryAllOf: ['exports.create'],
    feature: 'exports',
    actions: {
      users: ['exports.create', 'users.read'],
      orders: ['exports.create', 'orders.read'],
      point_logs: ['exports.create', 'points.read'],
    },
  },
  support: {
    entryAllOf: ['support.read'],
    actions: {
      handle: ['support.handle'],
    },
  },
  customerService: {
    entryAllOf: ['customer_service.read'],
    actions: {
      manage: ['customer_service.manage'],
      adjustBilling: ['customer_service.billing.adjust'],
    },
  },
} as const satisfies Record<AdminTab, TabAccessRule>

export type AdminTabAction<T extends AdminTab> = keyof (typeof ADMIN_TAB_ACCESS)[T]['actions'] & string

/**
 * - pending: capabilities not settled yet; nothing may mount (never assume super).
 * - legacy: only a conservative set of legacy read panels may mount;
 *   absence of the capability contract never enables a write or a sensitive detail.
 * - governed: tabs by entryAllOf (+feature), sections/buttons by actions.
 */
const LEGACY_READ_TABS = new Set<AdminTab>(['dashboard', 'users', 'products', 'orders', 'logs', 'merchants', 'reviews'])

export type AdminAccessMode = 'pending' | 'legacy' | 'governed' | 'error'

export interface AdminAccess {
  mode: AdminAccessMode
  errorMessage: string | null
  canEnter: (tab: AdminTab) => boolean
  can: <T extends AdminTab>(tab: T, action: AdminTabAction<T>) => boolean
  reload: () => void
}

export function useAdminAccess(): AdminAccess {
  const caps = useAdminCapabilities()
  const { state } = caps
  const mode: AdminAccessMode =
    state.status === 'ready' ? 'governed'
      : state.status === 'unavailable' ? 'legacy'
        : state.status === 'error' ? 'error'
          : 'pending'
  const all = (perms: readonly AdminActionPermission[]) => perms.every(caps.can)
  const rule = (tab: AdminTab): TabAccessRule => ADMIN_TAB_ACCESS[tab]
  return {
    mode,
    errorMessage: state.status === 'error' ? state.message : null,
    canEnter: (tab) => {
      const r = rule(tab)
      if (mode === 'legacy') return !r.feature && LEGACY_READ_TABS.has(tab)
      if (mode !== 'governed') return false
      return all(r.entryAllOf) && (!r.entryAnyOf || r.entryAnyOf.some(caps.can)) &&
        (!r.feature || caps.feature(r.feature))
    },
    can: (tab, action) => {
      if (mode !== 'governed') return false
      const perms = rule(tab).actions[action]
      return Boolean(perms) && all(perms)
    },
    reload: caps.reload,
  }
}

/** Section/button checks scoped to one tab. */
export function useTabActions<T extends AdminTab>(tab: T): (action: AdminTabAction<T>) => boolean {
  const access = useAdminAccess()
  return (action) => access.can(tab, action)
}
