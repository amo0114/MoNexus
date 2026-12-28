import { useEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import {
  ArrowUpRight,
  Clock,
  Headphones,
  ShoppingBag,
  Store,
} from 'lucide-react'
import ProductContextCard from '../support/ProductContextCard'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/Dialog'
import SideSheet from '../ui/SideSheet'
import type { PreSalesProductBrief, PreSalesStatus, ReceptionStatus } from '../../types/support'

export interface PreSalesServiceInfoProps {
  merchantId?: number
  merchantName: string
  serviceHoursText: string | null
  aiEnabled: boolean
  status?: PreSalesStatus | null
  receptionStatus?: ReceptionStatus | null
  currentProduct?: PreSalesProductBrief | null
  isNewConversation?: boolean
}

export function resolveBuyerReceptionSummary({
  aiEnabled,
  status,
  receptionStatus,
}: {
  aiEnabled: boolean
  status?: PreSalesStatus | null
  receptionStatus?: ReceptionStatus | null
}): string {
  if (status === 'closed') return '本次咨询已关闭，仅可查看记录。'
  if (status === 'grace') return '服务已进入收尾期，仅支持店铺人工继续沟通。'
  if (!aiEnabled) return '店铺人工客服接待。'
  if (receptionStatus === 'human_active') return '当前由店铺人工客服接待。'
  if (receptionStatus === 'waiting_human') return '已提交转人工申请，等待店铺人工客服接待。'
  return 'AI 辅助回复，可随时转人工客服。'
}

export interface PreSalesRightRailProps extends PreSalesServiceInfoProps {
  candidateProduct: PreSalesProductBrief | null
  showSwitchProductCard: boolean
  switchingProduct: boolean
  onSwitchProduct: () => void
  /** Enable independent vertical scrolling inside the 3-column desktop workspace (`>=1280px`). */
  inWorkspace?: boolean
}

function PreSalesContextCards({
  merchantId,
  merchantName,
  serviceHoursText,
  aiEnabled,
  status,
  receptionStatus,
  currentProduct,
  isNewConversation = false,
  candidateProduct,
  showSwitchProductCard,
  switchingProduct,
  onSwitchProduct,
  onNavigateLink,
}: Omit<PreSalesRightRailProps, 'inWorkspace'> & { onNavigateLink?: () => void }) {
  const receptionSummary = resolveBuyerReceptionSummary({ aiEnabled, status, receptionStatus })
  const displayProduct = isNewConversation ? candidateProduct : currentProduct

  return (
    <>
      {/* Explicit candidate product switch card on top when arriving from another product in the same shop */}
      {showSwitchProductCard && candidateProduct && (
        <ProductContextCard
          product={candidateProduct}
          mode="switch"
          variant="rail"
          switching={switchingProduct}
          onSwitch={onSwitchProduct}
          testId="presales-switch-product-card"
        />
      )}

      {/* Current conversation product (or planned product on /pre-sales/new) */}
      {displayProduct && (
        <ProductContextCard
          product={displayProduct}
          mode={isNewConversation ? 'planned' : 'current'}
          variant="rail"
          onNavigateLink={onNavigateLink}
          testId="presales-current-product-card"
        />
      )}

      {/* Shop service info & after-sales boundary card */}
      <section className="card !p-3.5 flex flex-col gap-2.5" data-testid="presales-shop-service-card">
        <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--color-border)]">
          <div className="flex items-center gap-1.5 text-[15px] font-bold text-[var(--color-text)] min-w-0">
            <Store className="w-4 h-4 shrink-0 text-[var(--color-primary)]" aria-hidden="true" />
            <span className="truncate">店铺服务说明</span>
          </div>
          {merchantId != null && (
            <Link
              to={`/shops/${merchantId}`}
              onClick={onNavigateLink}
              className="text-xs font-medium text-[var(--color-primary)] hover:underline shrink-0"
              title={`进入 ${merchantName}`}
            >
              进店
            </Link>
          )}
        </div>
        <dl className="space-y-3 text-xs">
          <div className="flex items-start gap-2">
            <Clock className="w-3.5 h-3.5 shrink-0 text-[var(--color-text-muted)] mt-0.5" aria-hidden="true" />
            <div className="min-w-0 space-y-0.5">
              <dt className="font-semibold text-[var(--color-text)]">营业时间</dt>
              <dd className="text-[var(--color-text-muted)] leading-relaxed break-words">
                {serviceHoursText || '店铺暂未填写营业时间'}
              </dd>
            </div>
          </div>
          <div className="flex items-start gap-2">
            <Headphones className="w-3.5 h-3.5 shrink-0 text-[var(--color-text-muted)] mt-0.5" aria-hidden="true" />
            <div className="min-w-0 space-y-0.5">
              <dt className="font-semibold text-[var(--color-text)]">接待方式</dt>
              <dd className="text-[var(--color-text-muted)] leading-relaxed">{receptionSummary}</dd>
            </div>
          </div>
          <div className="flex items-start gap-2">
            <ShoppingBag className="w-3.5 h-3.5 shrink-0 text-[var(--color-text-muted)] mt-0.5" aria-hidden="true" />
            <div className="min-w-0 space-y-0.5">
              <dt className="font-semibold text-[var(--color-text)]">已购买商品？</dt>
              <dd className="text-[var(--color-text-muted)] leading-relaxed">
                交付或售后问题，请前往{' '}
                <Link
                  to="/orders"
                  onClick={onNavigateLink}
                  className="font-semibold text-[var(--color-primary)] hover:underline inline-flex items-center gap-0.5"
                >
                  我的订单
                  <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                </Link>
              </dd>
            </div>
          </div>
        </dl>
      </section>
    </>
  )
}

/**
 * Desktop right context rail (`>=1280px` inside 3-column workspace, or `>=1024px` standalone Option B).
 * Strictly separates `candidateProduct` (explicit "发送此商品" confirmation on top)
 * from `currentProduct` (`sourceProduct` / planned product -> "查看商品详情"),
 * followed by honest buyer-visible shop service info (zero merchant quota leakage).
 */
export function PreSalesRightRail({
  inWorkspace = false,
  ...props
}: PreSalesRightRailProps) {
  return (
    <aside
      className={
        inWorkspace
          ? 'w-[280px] 2xl:w-[288px] shrink-0 min-h-0 overflow-y-auto overscroll-contain flex flex-col gap-3.5 pr-0.5'
          : 'w-[288px] shrink-0 flex flex-col gap-4'
      }
      aria-label="商品与店铺信息"
      data-testid="presales-right-rail"
    >
      <PreSalesContextCards {...props} />
    </aside>
  )
}

function DrawerContentPresenceTracker({
  onPresenceChange,
}: {
  onPresenceChange?: (mounted: boolean) => void
}) {
  const cbRef = useRef(onPresenceChange)
  cbRef.current = onPresenceChange
  useEffect(() => {
    cbRef.current?.(true)
    return () => {
      cbRef.current?.(false)
    }
  }, [])
  return null
}

/**
 * Collapsible right context drawer for desktop 2-column workspace (`1024–1279px`),
 * reusing the exact same cards as `PreSalesRightRail` inside a keyboard-accessible `SideSheet`.
 * Reports real Radix content mount/unmount presence so inline product switch cards never duplicate
 * during the 190ms exit animation (`P2-03`).
 */
export function PreSalesContextDrawer({
  open,
  onOpenChange,
  onContentPresenceChange,
  ...props
}: Omit<PreSalesRightRailProps, 'inWorkspace'> & {
  open: boolean
  onOpenChange: (open: boolean) => void
  onContentPresenceChange?: (mounted: boolean) => void
}) {
  return (
    <SideSheet
      open={open}
      onOpenChange={onOpenChange}
      title="商品与店铺信息"
      description={props.merchantName}
      size="md"
      testId="workspace-context-drawer"
    >
      <DrawerContentPresenceTracker onPresenceChange={onContentPresenceChange} />
      <div className="flex flex-col gap-3.5">
        <PreSalesContextCards
          {...props}
          onNavigateLink={() => onOpenChange(false)}
        />
      </div>
    </SideSheet>
  )
}

/**
 * Accessible dialog for viewing full shop name, untruncated service hours, current
 * product context, and after-sales boundary on mobile / tablet (and overflow menus).
 */
export function PreSalesServiceInfoDialog({
  open,
  onOpenChange,
  merchantId,
  merchantName,
  serviceHoursText,
  aiEnabled,
  status,
  receptionStatus,
  currentProduct,
  isNewConversation = false,
}: PreSalesServiceInfoProps & {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const receptionSummary = resolveBuyerReceptionSummary({ aiEnabled, status, receptionStatus })
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md space-y-4 p-5" data-testid="presales-service-info-dialog">
        <div>
          <DialogTitle className="text-base font-bold text-[var(--color-text)]">店铺服务说明</DialogTitle>
          <DialogDescription className="text-xs text-[var(--color-text-muted)] mt-1">
            {merchantName}
          </DialogDescription>
        </div>

        <dl className="space-y-3 text-xs">
          <div className="flex items-start gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3">
            <Clock className="w-4 h-4 shrink-0 text-[var(--color-primary)] mt-0.5" aria-hidden="true" />
            <div className="min-w-0 space-y-0.5">
              <dt className="font-semibold text-[var(--color-text)]">营业时间</dt>
              <dd className="text-[var(--color-text-muted)] leading-relaxed break-words">
                {serviceHoursText || '店铺暂未填写营业时间'}
              </dd>
            </div>
          </div>
          <div className="flex items-start gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3">
            <Headphones className="w-4 h-4 shrink-0 text-[var(--color-primary)] mt-0.5" aria-hidden="true" />
            <div className="min-w-0 space-y-0.5">
              <dt className="font-semibold text-[var(--color-text)]">接待方式</dt>
              <dd className="text-[var(--color-text-muted)] leading-relaxed">{receptionSummary}</dd>
            </div>
          </div>
          {currentProduct && (
            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3 space-y-2">
              <div className="font-semibold text-[var(--color-text)]">
                {isNewConversation ? '拟咨询商品' : '当前咨询商品'}
              </div>
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-semibold text-[var(--color-text)] break-words">{currentProduct.name}</div>
                  <div className="text-[var(--color-points)] font-bold tabular-nums mt-0.5">
                    {currentProduct.price.toLocaleString('zh-CN')} 积分
                  </div>
                </div>
                <Link
                  to={`/product/${currentProduct.id}`}
                  onClick={() => onOpenChange(false)}
                  className="btn-secondary btn-sm shrink-0"
                >
                  查看商品
                </Link>
              </div>
            </div>
          )}
          <div className="flex items-start gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3">
            <ShoppingBag className="w-4 h-4 shrink-0 text-[var(--color-primary)] mt-0.5" aria-hidden="true" />
            <div className="min-w-0 space-y-0.5">
              <dt className="font-semibold text-[var(--color-text)]">已购买商品？</dt>
              <dd className="text-[var(--color-text-muted)] leading-relaxed">
                交付或售后问题，请前往{' '}
                <Link
                  to="/orders"
                  onClick={() => onOpenChange(false)}
                  className="font-semibold text-[var(--color-primary)] hover:underline"
                >
                  我的订单
                </Link>
                。
              </dd>
            </div>
          </div>
        </dl>

        <div className="flex items-center justify-end gap-2 pt-1">
          {merchantId != null && (
            <Link
              to={`/shops/${merchantId}`}
              onClick={() => onOpenChange(false)}
              className="btn-secondary btn-sm"
            >
              进入店铺
            </Link>
          )}
          <button type="button" className="btn-primary btn-sm" onClick={() => onOpenChange(false)}>
            知道了
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
