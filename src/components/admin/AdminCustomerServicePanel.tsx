import { useState } from 'react'
import { BarChart3, Bot, Coins, Layers, ShieldCheck } from 'lucide-react'
import { useTabActions } from '../../auth/adminAccess'
import CsRolloutAndCircuitsTab from './customerService/CsRolloutAndCircuitsTab'
import CsPlansTab from './customerService/CsPlansTab'
import CsBillingAuditTab from './customerService/CsBillingAuditTab'
import CsObservabilityTab from './customerService/CsObservabilityTab'

type SubTab = 'rollout' | 'plans' | 'audit' | 'observability'

/**
 * Admin Paid Customer Service panel (`/admin?tab=customerService`).
 *
 * Permission separation (Astra run 16):
 * - Entry requires ONLY `customer_service.read`.
 * - NEVER requests `/admin/ai/config` (`ai.manage`) or `/admin/config` (`settings.manage`).
 * - Write controls require `customer_service.manage` (`can('manage')`) or
 *   `customer_service.billing.adjust` (`can('adjustBilling')`).
 */
export default function AdminCustomerServicePanel() {
  const can = useTabActions('customerService')
  const canManage = can('manage')
  const canAdjustBilling = can('adjustBilling')
  const [subTab, setSubTab] = useState<SubTab>('rollout')

  return (
    <div className="flex flex-col gap-5" data-testid="admin-customer-service-panel">
      <div>
        <h2 className="font-heading text-xl font-bold text-[var(--color-text)] flex items-center gap-2">
          <Bot className="w-5 h-5 text-[var(--color-primary)]" aria-hidden="true" />
          付费客服治理
        </h2>
        <p className="text-xs sm:text-sm text-[var(--color-text-muted)] mt-1">
          管理商业开放开关、试点白名单、三类熔断器复位、套餐版本、订单与额度审计、退款/停服补偿及成本归因观测。
        </p>
      </div>

      <div
        role="tablist"
        aria-label="付费客服治理分区"
        className="flex flex-wrap gap-2 border-b border-[var(--color-border)] pb-3"
      >
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'rollout'}
          className={subTab === 'rollout' ? 'btn-primary btn-sm inline-flex items-center gap-1.5' : 'btn-secondary btn-sm inline-flex items-center gap-1.5'}
          onClick={() => setSubTab('rollout')}
          data-testid="admin-cs-subtab-rollout"
        >
          <ShieldCheck className="w-4 h-4" aria-hidden="true" />开放开关与熔断
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'plans'}
          className={subTab === 'plans' ? 'btn-primary btn-sm inline-flex items-center gap-1.5' : 'btn-secondary btn-sm inline-flex items-center gap-1.5'}
          onClick={() => setSubTab('plans')}
          data-testid="admin-cs-subtab-plans"
        >
          <Layers className="w-4 h-4" aria-hidden="true" />套餐管理
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'audit'}
          className={subTab === 'audit' ? 'btn-primary btn-sm inline-flex items-center gap-1.5' : 'btn-secondary btn-sm inline-flex items-center gap-1.5'}
          onClick={() => setSubTab('audit')}
          data-testid="admin-cs-subtab-audit"
        >
          <Coins className="w-4 h-4" aria-hidden="true" />订单与额度审计
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'observability'}
          className={subTab === 'observability' ? 'btn-primary btn-sm inline-flex items-center gap-1.5' : 'btn-secondary btn-sm inline-flex items-center gap-1.5'}
          onClick={() => setSubTab('observability')}
          data-testid="admin-cs-subtab-observability"
        >
          <BarChart3 className="w-4 h-4" aria-hidden="true" />成本与异常观测
        </button>
      </div>

      {subTab === 'rollout' && <CsRolloutAndCircuitsTab canManage={canManage} />}
      {subTab === 'plans' && <CsPlansTab canManage={canManage} />}
      {subTab === 'audit' && <CsBillingAuditTab canAdjustBilling={canAdjustBilling} />}
      {subTab === 'observability' && <CsObservabilityTab />}
    </div>
  )
}
