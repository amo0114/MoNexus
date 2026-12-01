import { Eye, Loader2, MessageSquarePlus, MessageSquareReply, Package, Star, Store } from 'lucide-react'
import PointCoin from '../ui/PointCoin'
import type { UserOrderListItem } from '../../types/order'
import RegistryPill from '../ui/RegistryPill'
import SafeImage from '../ui/SafeImage'
import { formatBookingDay } from '../../utils/formatLocalDate'
import { formatOrderRef } from '../../utils/governance'

function formatOrderTime(iso: string) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const sameYear = d.getFullYear() === now.getFullYear()
  const datePart = sameYear
    ? `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  return `${datePart} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export default function BuyerOrderCard({
  order,
  loading,
  onOpen,
  onQuickReview,
  onQuickFollowUp,
}: {
  order: UserOrderListItem
  loading?: boolean
  onOpen: (orderId: number) => void
  onQuickReview?: (orderId: number) => void
  onQuickFollowUp?: (orderId: number) => void
}) {
  const expiresAt = order.expiresAt ?? order.delivery?.expiresAt
  const expired = expiresAt != null && new Date(expiresAt).getTime() <= Date.now()
  const reviewSummary = order.reviewSummary ?? null
  const showQuickReview = order.canReview === true && Boolean(onQuickReview)
  const showQuickFollowUp = !showQuickReview && reviewSummary?.canFollowUp === true && Boolean(onQuickFollowUp)

  return (
    <div
      onClick={() => onOpen(order.id)}
      className="group bg-[var(--color-background)] rounded-xl p-3 sm:p-3.5 border border-[var(--color-border)]
        hover:border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] hover:shadow-md transition cursor-pointer flex flex-col gap-2.5"
      data-testid={`buyer-order-card-${order.id}`}
    >
      {/* 顶部元信息栏：状态、过期标签、单号、时间、积分 */}
      <div className="flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
          <span
            data-testid={`buyer-order-status-${order.id}`}
            data-order-status={order.status}
          >
            <RegistryPill value={order.status} category="orderStatuses" />
          </span>
          {expired && (
            <span
              className="text-xs font-bold text-[var(--color-danger)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] px-1.5 py-0.5 rounded border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)]"
              data-testid={`order-expired-tag-${order.id}`}
            >
              已过期
            </span>
          )}
          <span className="text-[var(--color-text-muted)] font-mono">
            {formatOrderRef(order.orderNo, order.id)}
          </span>
          <span className="text-[var(--color-text-muted)]">
            · {formatOrderTime(order.createdAt)}
          </span>
        </div>

        <div className="flex items-center text-[var(--color-points)] font-bold tabular-nums text-sm shrink-0">
          -<PointCoin className="w-3.5 h-3.5 mx-0.5 inline shrink-0" />
          {order.price.toLocaleString('zh-CN')}
        </div>
      </div>

      {/* 主体信息区：左侧缩略图，右侧商品信息与行动按钮 */}
      <div className="flex items-start sm:items-center gap-3 min-w-0">
        {order.product?.imageUrl ? (
          <SafeImage
            src={order.product.imageUrl}
            alt={order.product?.name ?? '商品图'}
            className="w-12 h-12 sm:w-14 sm:h-14 rounded-lg object-cover shrink-0 border border-[var(--color-border)] bg-[var(--color-surface)]"
            loading="lazy"
          />
        ) : (
          <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-lg bg-[var(--color-image-placeholder)] border border-[var(--color-border)] flex items-center justify-center shrink-0">
            <Package className="w-5 h-5 text-[var(--color-text-muted)]" />
          </div>
        )}

        <div className="flex-1 min-w-0 flex flex-col justify-between gap-1.5 self-stretch">
          <h4 className="font-semibold text-sm text-[var(--color-text)] truncate group-hover:text-[var(--color-primary)] transition-colors">
            {order.product?.name}
          </h4>

          <div className="flex items-center justify-between gap-2 flex-wrap sm:flex-nowrap">
            <div className="flex items-center gap-1.5 flex-wrap min-w-0">
              {order.offerNameSnapshot && order.offerNameSnapshot !== '默认规格' && (
                <span className="text-[11px] leading-tight font-medium text-[var(--color-text)] bg-[var(--color-surface)] px-1.5 py-0.5 rounded border border-[var(--color-border)] max-w-[110px] truncate">
                  {order.offerNameSnapshot}
                </span>
              )}
              {order.bookingDate && (
                <span
                  className="text-[11px] leading-tight font-bold text-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] px-1.5 py-0.5 rounded border border-[color-mix(in_srgb,var(--color-primary)_20%,transparent)]"
                  data-testid={`order-booking-tag-${order.id}`}
                >
                  预约 {formatBookingDay(order.bookingDate)}
                </span>
              )}
              <RegistryPill value={order.product?.type} category="productTypes" />
              {order.deliveryMode && (
                <RegistryPill value={order.deliveryMode} category="deliveryModes" />
              )}
              <span className="text-[11px] leading-tight font-medium text-[var(--color-text-muted)] inline-flex min-w-0 items-center gap-0.5">
                <Store className="w-3 h-3 shrink-0" />
                <span className="max-w-[150px] truncate">{order.merchant?.name || '平台自营'}</span>
              </span>
              {order.reviewStatus === 'removed' ? (
                <span
                  className="text-[11px] leading-tight font-medium text-[var(--color-text-muted)] bg-[var(--color-surface)] px-1.5 py-0.5 rounded border border-[var(--color-border)]"
                  data-testid={`order-review-removed-badge-${order.id}`}
                >
                  评价已隐藏
                </span>
              ) : reviewSummary && (
                <>
                  <span
                    className="inline-flex items-center gap-0.5 text-[11px] leading-tight font-semibold text-[var(--color-text)] bg-[var(--color-surface)] px-1.5 py-0.5 rounded border border-[var(--color-border)] tabular-nums"
                    data-testid={`order-reviewed-badge-${order.id}`}
                  >
                    <Star className="w-3 h-3 star-filled" aria-hidden="true" />
                    {reviewSummary.rating}
                  </span>
                  {reviewSummary.hasFollowUp && (
                    <span className="text-[11px] leading-tight font-medium text-[var(--color-primary)] bg-[var(--color-primary-tint)] px-1.5 py-0.5 rounded">
                      已追评
                    </span>
                  )}
                  {reviewSummary.hasMerchantReply && (
                    <span className="inline-flex items-center gap-0.5 text-[11px] leading-tight font-medium text-[var(--color-primary)] bg-[var(--color-primary-tint)] px-1.5 py-0.5 rounded">
                      <MessageSquareReply className="w-3 h-3" aria-hidden="true" />
                      商家已回
                    </span>
                  )}
                </>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0 ml-auto">
              {showQuickReview && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    onQuickReview?.(order.id)
                  }}
                  disabled={loading}
                  className="btn-primary !px-2.5 !py-1.5 text-xs inline-flex items-center gap-1 shrink-0"
                  data-testid={`quick-review-order-${order.id}`}
                >
                  <Star className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>去评价</span>
                </button>
              )}
              {showQuickFollowUp && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    onQuickFollowUp?.(order.id)
                  }}
                  disabled={loading}
                  className="btn-secondary !px-2.5 !py-1.5 text-xs inline-flex items-center gap-1 shrink-0"
                  data-testid={`quick-followup-order-${order.id}`}
                >
                  <MessageSquarePlus className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>写追评</span>
                </button>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  onOpen(order.id)
                }}
                disabled={loading}
                className="btn-tonal shrink-0"
                data-testid={`open-order-detail-${order.id}`}
              >
                {loading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Eye className="w-3.5 h-3.5" />
                )}
                <span>查看订单详情</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
