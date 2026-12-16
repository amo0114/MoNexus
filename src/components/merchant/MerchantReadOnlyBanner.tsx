import { Link } from 'react-router-dom'
import { Lock } from 'lucide-react'
import { useAuthStore } from '../../stores/authStore'
import { hasMerchantCapability, isMerchantReadOnly, merchantStatus } from '../../auth/merchantAccess'

/** Explains a merchant account's historical read-only state without mislabeling non-suspended statuses. */
export default function MerchantReadOnlyBanner() {
  const user = useAuthStore((s) => s.user)
  if (!isMerchantReadOnly(user)) return null
  const status = merchantStatus(user)
  const canHandleExisting = hasMerchantCapability(user, 'orders.existing.write')

  const copy = status === 'suspended'
    ? {
        title: '商家经营已停用，当前为只读',
        body: `你仍可查看历史订单与结算，但不能发布商品或接新单。${canHandleExisting ? '已有订单可按要求继续处理。' : '已有订单由平台接管处理。'}`,
        linkLabel: '查看停用说明',
      }
    : status === 'pending'
      ? {
          title: '商家申请审核中，当前仅可查看历史资料',
          body: '入驻审核通过前不能发布商品或接新单，你仍可查看保留的历史资料与订单。',
          linkLabel: '查看申请进度',
        }
      : status === 'rejected'
        ? {
            title: '商家申请未通过，当前仅可查看历史资料',
            body: '重新提交并通过审核前不能发布商品或接新单，你仍可查看保留的历史资料与订单。',
            linkLabel: '查看申请结果',
          }
        : {
            title: '当前仅具备历史资料只读权限',
            body: '你仍可查看保留的历史订单与结算，暂不能执行经营写操作。',
            linkLabel: '查看商家状态',
          }

  return (
    <div
      role="status"
      data-testid="merchant-readonly-banner"
      className="mb-4 flex gap-3 rounded-xl border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] p-3.5"
    >
      <Lock aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-warning)]" />
      <div className="text-sm">
        <div className="font-semibold text-[var(--color-text)]">{copy.title}</div>
        <p className="mt-1 text-xs leading-relaxed text-[var(--color-text-muted)]">
          {copy.body}
          {' '}
          <Link to="/merchant/apply?view=status" className="font-semibold text-[var(--color-primary)] hover:underline">{copy.linkLabel}</Link>
        </p>
      </div>
    </div>
  )
}
