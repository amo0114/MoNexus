import { CircleHelp, Headphones, Scale, ShieldCheck, Zap, type LucideIcon } from 'lucide-react'
import type { ProductDetail as Product } from '../../../types/product'
import type { PublicSeller } from './publicSeller'

// Single copy source for the desktop, tablet and mobile detail layouts. Every
// sentence here must describe what the platform actually does (see
// docs/specs/product-detail-polish.plan.md §1); time limits are admin-configurable,
// so no hour/day numbers are written into the copy.

type Offer = NonNullable<Product['offers']>[number]

export interface FaqItem {
  question: string
  answer: string
}

export interface ProductAssurance {
  icon: LucideIcon
  title: string
  note: string
}

export interface ProductFlowStep {
  title: string
  note: string
}

type DeliveryKind = 'instant' | 'manual' | 'provision' | 'external' | 'unknown'

/** Stock and fulfillment are independent. Invalid combinations are not a promise of instant delivery. */
export function deliveryKind(offer?: Offer): DeliveryKind {
  if (!offer) return 'unknown'
  const { deliveryMode, autoProvision, provisionsExternal } = offer
  if (autoProvision !== undefined && typeof autoProvision !== 'boolean') return 'unknown'
  if (provisionsExternal != null) {
    return deliveryMode === 'manual_service' && provisionsExternal === 'faka_bridge' && !autoProvision
      ? 'external' : 'unknown'
  }
  if (deliveryMode === 'manual_service') return autoProvision ? 'provision' : 'manual'
  if (!autoProvision && (deliveryMode === 'instant_inventory' || deliveryMode === 'instant_fixed')) return 'instant'
  return 'unknown'
}

const DELIVERY_LABELS = {
  instant: '自动发货',
  manual: '人工交付',
  provision: '自动开通',
  external: '外部服务开通',
  unknown: '交付方式待确认',
}

export function deliveryLabel(offer?: Offer): string {
  return DELIVERY_LABELS[deliveryKind(offer)]
}

export const AUTOMATION_NOTE = '本套餐由商家自动开通。如需填写开通信息，提交的答案将发送至商家的自动开通服务。'
export const POLICY_NOTE = '平台协助售后与争议处理，不另作先行垫付承诺。'

export function deliveryGuidance(offer?: Offer, seller?: PublicSeller): ProductAssurance {
  const kind = deliveryKind(offer)
  const title = DELIVERY_LABELS[kind]
  switch (kind) {
    case 'instant': return { icon: Zap, title, note: '兑换成功后在订单详情查看交付内容。' }
    case 'provision': return { icon: Zap, title, note: '兑换后自动发起开通，请在订单详情查看进度。' }
    case 'external': return { icon: Zap, title, note: '请在订单详情查看开通进度。' }
    case 'manual': {
      const recipient = seller?.kind === 'merchant' ? '商家接单' : seller?.kind === 'platform' ? '平台受理' : '订单受理'
      return { icon: Headphones, title, note: recipient + '后按说明交付。' }
    }
    case 'unknown': return { icon: CircleHelp, title, note: '请先查看商品常见问题，已兑换的以订单详情为准。' }
  }
}

export function productAssurances(
  offer?: Offer,
  afterSalesInstructions?: string | null,
  seller?: PublicSeller,
): ProductAssurance[] {
  const kind = deliveryKind(offer)
  return [
    deliveryGuidance(offer, seller),
    kind === 'manual' || kind === 'provision'
      ? { icon: ShieldCheck, title: '验收后扣积分', note: '下单先冻结，确认收货后扣减' }
      : { icon: ShieldCheck, title: '订单售后', note: '在原订单中查看可用的售后操作' },
    afterSalesInstructions?.trim()
      ? { icon: Scale, title: '售后说明', note: afterSalesInstructions.trim() }
      : { icon: Scale, title: '平台裁决', note: '协商不成可交平台裁决' },
  ]
}

export function productFlowSteps(offer?: Offer, seller?: PublicSeller): ProductFlowStep[] {
  const kind = deliveryKind(offer)
  const { title, note } = deliveryGuidance(offer, seller)
  return [
    { title: '下单兑换', note: kind === 'manual' || kind === 'provision' ? '下单时先冻结积分' : '核对套餐与所需积分' },
    { title, note },
    { title: '订单售后', note: '在原订单查看可用的售后操作和处理进度' },
  ]
}

/** Never append platform answers to a merchant's own FAQ. */
export function resolveDisplayFaqs(
  customFaq: FaqItem[] | null | undefined,
  offer?: Offer,
  seller?: PublicSeller,
): { items: FaqItem[]; source: 'merchant' | 'platform' } {
  const valid = customFaq?.filter(item => item.question.trim() && item.answer.trim())
  if (valid?.length) return { items: valid, source: 'merchant' }

  const kind = deliveryKind(offer)
  const { title, note } = deliveryGuidance(offer, seller)
  const items = [{
    question: kind === 'instant' ? '兑换后在哪里查看交付内容？' : '如何确认套餐的交付方式？',
    answer: kind === 'unknown'
      ? '当前交付方式待确认，请先核对套餐说明。已有订单请以订单详情为准。'
      : title + '。' + note,
  }]
  if (kind === 'manual' || kind === 'provision') {
    items.push({
      question: '下单后积分什么时候扣？',
      answer: '下单时积分先冻结。确认收货或验收期满自动确认后，才正式扣减。若订单取消或平台裁决退款，冻结的积分会解冻。',
    })
  }
  items.push({
    question: '交付后有问题怎么办？',
    answer: '请先核对使用说明。若仍有问题，请打开原订单查看售后入口；如有争议，可按订单规则申请平台处理。',
  })
  if (kind === 'instant') {
    items.push({
      question: '兑换后可以退款吗？',
      answer: '数字商品一经交付，通常不支持无理由退款。若交付时无法使用，请在验收期内从订单详情发起争议并提供凭证。经平台裁决退款的，积分按原路退回。',
    })
  }
  return { items, source: 'platform' }
}

/** Stock line shown once next to the purchase button. */
export function stockText(soldOut: boolean, stockTitle: string, stockLabel: string): string {
  return soldOut ? '暂不可售' : `${stockTitle}：${stockLabel}`
}

/** Points shortfall hint; the CTA itself already says "余额不足，去充值". */
export function shortfallText(shortfall: number): string | null {
  return shortfall > 0 ? `还差 ${shortfall.toLocaleString()} 积分` : null
}
