import { Link, useLocation } from 'react-router-dom'
import { Headset, Plus } from 'lucide-react'
import { getAuthSessionScopeKey } from '../../auth/sessionContext'
import { useAuthStore } from '../../stores/authStore'
import {
  DEFAULT_TICKET_RETURN,
  buildPassiveSupportReturnState,
} from '../../utils/supportReturnNavigation'

/**
 * Neutral right-hand empty state for bare desktop `/support` (`>=1024px`).
 * Purely presentational: never selects a thread, never fetches conversation details,
 * and never triggers `/read` requests until the buyer explicitly selects a row.
 */
export default function SupportWorkspaceEmptyState() {
  const location = useLocation()
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const newTicketState = buildPassiveSupportReturnState({
    location: { pathname: location.pathname, search: location.search },
    currentSessionKey,
    allowHistoryBack: true,
    defaultSupportLabel: DEFAULT_TICKET_RETURN.returnLabel,
  })
  return (
    <section
      className="card flex-1 min-h-0 flex flex-col items-center justify-center text-center p-8"
      aria-label="客服消息工作台空状态"
      data-testid="support-workspace-empty"
    >
      <div className="w-14 h-14 rounded-2xl bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-[var(--color-primary)] flex items-center justify-center mb-4">
        <Headset className="w-7 h-7" aria-hidden="true" />
      </div>
      <h2 className="font-heading text-lg font-bold text-[var(--color-text)]">
        选择一个会话开始沟通
      </h2>
      <p className="mt-2 max-w-sm text-sm text-[var(--color-text-muted)] leading-relaxed">
        从左侧列表点击任意售前咨询、订单售后或平台工单即可查看对话记录。未选中会话前不会自动标记已读。
      </p>
      <div className="mt-5 flex items-center gap-2.5">
        <Link
          to="/support/new"
          state={newTicketState}
          className="btn-primary btn-sm inline-flex items-center gap-1.5"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          联系平台
        </Link>
        <Link to="/orders" className="btn-secondary btn-sm">
          前往我的订单
        </Link>
      </div>
    </section>
  )
}
