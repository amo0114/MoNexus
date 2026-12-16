import { Link, Navigate } from 'react-router-dom'
import { Ban, ShieldOff, Store } from 'lucide-react'
import { useAuthStore } from '../stores/authStore'
import { MerchantStatus, UserRole } from '../types/merchant'
import type { MerchantCapability } from '../types/governance'
import { canReadMerchantOperations, hasMerchantCapability, merchantApplicationEntry } from '../auth/merchantAccess'
import ForbiddenPage from './ui/ForbiddenPage'

interface RoleGuardProps {
  children: React.ReactNode
  allowedRoles: UserRole[]
  requireActiveMerchant?: boolean
  /**
   * With a governance-v1 backend, merchant routes are gated by capability
   * instead of role + active status, so a suspended merchant can still open
   * read-only history. Ignored on older backends (no merchantCapabilities).
   */
  merchantCapability?: MerchantCapability
  /** Optional lifecycle statuses required alongside `merchantCapability` (e.g. `['active', 'suspended']`). */
  allowedMerchantStatuses?: MerchantStatus[]
}

const STORE_LINK = (
  <Link to="/" className="btn-primary inline-flex min-h-[44px] items-center justify-center px-6">
    返回商城
  </Link>
)

const STORE_SECONDARY_LINK = (
  <Link to="/" className="btn-secondary inline-flex min-h-[44px] items-center justify-center px-6">
    返回商城
  </Link>
)

export default function RoleGuard({
  children,
  allowedRoles,
  requireActiveMerchant,
  merchantCapability,
  allowedMerchantStatuses,
}: RoleGuardProps) {
  const user = useAuthStore((s) => s.user)

  if (!user) {
    return <Navigate to="/login" replace />
  }

  if (merchantCapability && Array.isArray(user.merchantCapabilities)) {
    const status = user.merchantStatus ?? user.merchant?.status ?? null
    const statusAllowed = !allowedMerchantStatuses || (status !== null && allowedMerchantStatuses.includes(status))
    const permitted = merchantCapability === 'operations.read'
      ? canReadMerchantOperations(user) : hasMerchantCapability(user, merchantCapability)
    if (permitted && statusAllowed) return <>{children}</>

    if (user.accountStatus === 'banned') {
      return (
        <ForbiddenPage
          icon={Ban}
          tone="danger"
          title="暂不可用"
          description="你的账号已被封禁，商家功能不可用"
          primaryAction={STORE_LINK}
        />
      )
    }

    if (status === 'suspended') {
      const canReadHistory = hasMerchantCapability(user, 'history.read')
      return (
        <ForbiddenPage
          icon={Store}
          tone="warning"
          title="暂不可用"
          description="商家经营已停用，此功能暂不可用；历史订单与资料仍可在商家中心查看"
          primaryAction={
            canReadHistory ? (
              <Link to="/merchant/orders" className="btn-primary inline-flex min-h-[44px] items-center justify-center px-6">
                查看历史订单
              </Link>
            ) : STORE_LINK
          }
          secondaryAction={canReadHistory ? STORE_SECONDARY_LINK : undefined}
        />
      )
    }

    const entry = merchantApplicationEntry(user)
    const canCheckApplication = entry === 'status' && (status === 'pending' || status === 'rejected')
    const isNotMerchant = entry === 'start'
    return (
      <ForbiddenPage
        icon={Store}
        tone="warning"
        title="暂不可用"
        description="当前商家状态不支持此功能"
        primaryAction={
          canCheckApplication ? (
            <Link to="/merchant/apply" className="btn-primary inline-flex min-h-[44px] items-center justify-center px-6">
              查看入驻进度
            </Link>
          ) : isNotMerchant ? (
            <Link to="/merchant/apply" className="btn-primary inline-flex min-h-[44px] items-center justify-center px-6">
              申请成为商家
            </Link>
          ) : STORE_LINK
        }
        secondaryAction={canCheckApplication || isNotMerchant ? STORE_SECONDARY_LINK : undefined}
      />
    )
  }

  if (!allowedRoles.includes(user.role)) {
    const wantsMerchant = allowedRoles.includes('merchant') && merchantApplicationEntry(user) === 'start'
    return (
      <ForbiddenPage
        icon={wantsMerchant ? Store : ShieldOff}
        tone="warning"
        title="访问被拒绝"
        description="你没有权限访问此页面"
        primaryAction={
          wantsMerchant ? (
            <Link to="/merchant/apply" className="btn-primary inline-flex min-h-[44px] items-center justify-center px-6">
              申请成为商家
            </Link>
          ) : STORE_LINK
        }
        secondaryAction={wantsMerchant ? STORE_SECONDARY_LINK : undefined}
      />
    )
  }

  if (requireActiveMerchant) {
    if (user.role !== 'merchant' || user.merchant?.status !== 'active') {
      const status = user.merchant?.status
      const description =
        status === 'pending'
          ? '你的商家入驻申请正在审核中'
          : status === 'rejected'
            ? '你的商家入驻申请已被拒绝'
            : status === 'suspended'
              ? '你的商家账号已被停用'
              : '你还没有入驻成为商家'
      const entry = merchantApplicationEntry(user)
      const primaryAction =
        entry === 'status' && (status === 'pending' || status === 'rejected') ? (
          <Link to="/merchant/apply" className="btn-primary inline-flex min-h-[44px] items-center justify-center px-6">
            查看入驻进度
          </Link>
        ) : entry === 'start' ? (
          <Link to="/merchant/apply" className="btn-primary inline-flex min-h-[44px] items-center justify-center px-6">
            申请成为商家
          </Link>
        ) : STORE_LINK
      return (
        <ForbiddenPage
          icon={Store}
          tone="warning"
          title="需要商家权限"
          description={description}
          primaryAction={primaryAction}
          secondaryAction={primaryAction === STORE_LINK ? undefined : STORE_SECONDARY_LINK}
        />
      )
    }
  }

  return <>{children}</>
}
