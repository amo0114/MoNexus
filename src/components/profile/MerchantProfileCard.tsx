import { ChevronRight, Headset, Store } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { AuthUser } from '../../types/merchant'
import { canReadMerchantOperations, hasMerchantCapability, hasMerchantSupportEntry, merchantApplicationEntry, merchantStatus } from '../../auth/merchantAccess'
import { MerchantSupportEntryLink } from '../support/SupportEntryLinks'

const primary = 'btn-primary text-xs px-4 py-2 inline-flex min-h-[44px] items-center gap-1.5'
const secondary = 'btn-secondary text-xs px-4 py-2 inline-flex min-h-[44px] items-center gap-1.5'

export default function MerchantProfileCard({ user }: { user: AuthUser | null }) {
  if (!user || user.role === 'admin' || user.accountStatus === 'banned') return null
  const entry = merchantApplicationEntry(user)
  const status = merchantStatus(user)
  const operating = canReadMerchantOperations(user)
  const history = hasMerchantCapability(user, 'history.read')
  const staff = user.merchantStaff
  const canUseWorkbench = hasMerchantSupportEntry(user)
  if (entry === 'none' && !history && !staff) return null

  const title = operating ? '商家经营管理中心'
    : status === 'suspended' && history ? '商家经营已停用'
      : status === 'pending' ? '商家申请审核中'
        : status === 'rejected' ? '商家申请未通过'
          : staff ? '店铺客服接待' : history ? '商家历史资料' : '成为入驻商家'
  const description = operating ? '管理数字商品、订单、经营数据与客户接待。'
    : status === 'suspended' && history ? '可查看历史订单、接待记录与结算，继续处理符合条件的存量业务。'
      : status === 'pending' ? '可查看申请信息和审核进度。'
        : status === 'rejected' ? '可查看审核意见和当前可执行操作。'
          : staff ? '可进入商家接待台处理所在店铺的售前与售后会话。开店前需要先退出客服团队。'
            : history ? '查看保留的订单和资料。' : '提交店铺信息，审核通过后即可经营。'

  return (
    <section className="card h-full flex flex-col justify-between gap-4" aria-label="商家与店铺工作台">
      <div className="flex items-start gap-3">
        <div className="w-10 h-10 shrink-0 bg-[var(--color-primary-tint)] text-[var(--color-primary)] rounded-xl flex items-center justify-center">
          {staff && !operating ? <Headset className="w-5 h-5" aria-hidden="true" /> : <Store className="w-5 h-5" aria-hidden="true" />}
        </div>
        <div>
          <h4 className="font-heading font-bold text-sm sm:text-base text-[var(--color-text)]">{title}</h4>
          <p className="text-xs text-[var(--color-text-muted)] mt-0.5">{description}</p>
        </div>
      </div>
      <div className="pt-3 border-t border-[var(--color-border)] flex flex-wrap items-center justify-end gap-2">
        {operating ? <>
          <MerchantSupportEntryLink variant="card-action" user={user} tone="secondary" />
          <Link to="/merchant/dashboard" className={secondary}>经营看板</Link>
          <Link to="/merchant" className={primary}>进入商家后台 <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" /></Link>
        </> : <>
          {canUseWorkbench && (
            <MerchantSupportEntryLink variant="card-action" user={user} tone={history ? 'secondary' : 'primary'} />
          )}
          {history && <Link to="/merchant/orders" className={primary}>查看历史订单</Link>}
          {entry === 'status' && (status === 'pending' || status === 'rejected' || status === 'suspended') && (
            <Link to="/merchant/apply?view=status" className={history || staff ? secondary : primary}>
              {status === 'suspended' ? '查看停用说明' : '查看申请进度'}
            </Link>
          )}
          {entry === 'start' && !staff && (
            <Link to="/merchant/apply" className={primary}>立即申请入驻 <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" /></Link>
          )}
        </>}
      </div>
    </section>
  )
}
