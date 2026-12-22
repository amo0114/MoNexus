import { useState } from 'react'
import { Link } from 'react-router-dom'
import { BookOpen, CreditCard, MessagesSquare, Sparkles } from 'lucide-react'
import { isMerchantReadOnly } from '../../auth/merchantAccess'
import { useAuthStore } from '../../stores/authStore'
import MerchantCsBillingTab from '../../components/merchant/MerchantCsBillingTab'
import MerchantCsKnowledgeTab from '../../components/merchant/MerchantCsKnowledgeTab'

type ConsoleTab = 'billing' | 'knowledge'

/**
 * Owner-only Paid Customer Service console (`/merchant/customer-service`).
 * - Active owners can manage subscription/billing AND knowledge base/preview/publish/switches.
 * - Suspended owners (`isMerchantReadOnly`) see ONLY billing/entitlements/consumptionHealth
 *   reconciliation and NEVER request `/config`, `/plans`, or `/quota-ledger`.
 */
export default function MerchantCustomerServicePage() {
  const user = useAuthStore((s) => s.user)
  const readOnly = isMerchantReadOnly(user)
  const [tab, setTab] = useState<ConsoleTab>('billing')

  const effectiveTab: ConsoleTab = readOnly ? 'billing' : tab

  return (
    <div className="fade-in flex flex-col gap-5" data-testid="merchant-customer-service-page">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-heading text-xl font-bold text-[var(--color-text)] flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-[var(--color-primary)]" aria-hidden="true" />
            付费客服管理
          </h1>
          <p className="text-xs sm:text-sm text-[var(--color-text-muted)] mt-0.5">
            管理店铺售前咨询与 AI 补位客服套餐、额度健康状态、知识库预览发布与频道开关。
          </p>
        </div>
        <Link to="/merchant-support" className="btn-secondary btn-sm inline-flex items-center gap-1.5">
          <MessagesSquare className="w-4 h-4" aria-hidden="true" />前往客服工作台
        </Link>
      </div>

      {!readOnly && (
        <div className="flex flex-wrap gap-2 border-b border-[var(--color-border)] pb-3" role="tablist" aria-label="付费客服管理分区">
          <button
            type="button"
            role="tab"
            aria-selected={effectiveTab === 'billing'}
            className={effectiveTab === 'billing' ? 'btn-primary btn-sm inline-flex items-center gap-1.5' : 'btn-secondary btn-sm inline-flex items-center gap-1.5'}
            onClick={() => setTab('billing')}
            data-testid="merchant-cs-tab-billing"
          >
            <CreditCard className="w-4 h-4" aria-hidden="true" />
            订阅与账单
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={effectiveTab === 'knowledge'}
            className={effectiveTab === 'knowledge' ? 'btn-primary btn-sm inline-flex items-center gap-1.5' : 'btn-secondary btn-sm inline-flex items-center gap-1.5'}
            onClick={() => setTab('knowledge')}
            data-testid="merchant-cs-tab-knowledge"
          >
            <BookOpen className="w-4 h-4" aria-hidden="true" />
            知识库与 AI 配置
          </button>
        </div>
      )}

      {effectiveTab === 'billing' ? (
        <MerchantCsBillingTab readOnly={readOnly} />
      ) : (
        <MerchantCsKnowledgeTab />
      )}
    </div>
  )
}
