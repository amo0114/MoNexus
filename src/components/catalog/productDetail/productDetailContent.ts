import { Headphones, Scale, ShieldCheck, Zap, type LucideIcon } from 'lucide-react'
import type { ProductDetail as Product } from '../../../types/product'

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

type DeliveryKind = 'instant' | 'manual' | 'provision'

function deliveryKind(offer?: Offer): DeliveryKind {
  if (offer?.autoProvision) return 'provision'
  return offer?.deliveryMode === 'manual_service' ? 'manual' : 'instant'
}

/** Short delivery label for chips and badges. */
export function deliveryLabel(offer?: Offer): string {
  return { instant: '自动发货', manual: '人工服务', provision: '自动开通' }[deliveryKind(offer)]
}

export const POLICY_NOTE = '平台协助售后与争议处理，不另作先行垫付承诺。'

export function productAssurances(offer?: Offer, afterSalesInstructions?: string | null): ProductAssurance[] {
  const kind = deliveryKind(offer)
  return [
    kind === 'instant'
      ? { icon: Zap, title: '自动发货', note: '下单后立即交付' }
      : kind === 'provision'
        ? { icon: Zap, title: '自动开通', note: '下单后自动发起开通' }
        : { icon: Headphones, title: '人工服务', note: '商家接单后按说明交付' },
    kind === 'instant'
      ? { icon: ShieldCheck, title: '验收期可申诉', note: '交付后有问题可提出争议' }
      : { icon: ShieldCheck, title: '验收后扣积分', note: '下单先冻结，确认收货后扣减' },
    { icon: Scale, title: '平台裁决', note: afterSalesInstructions?.trim() || '协商不成可交平台裁决' },
  ]
}

export function productFlowSteps(offer?: Offer): ProductFlowStep[] {
  const kind = deliveryKind(offer)
  if (kind === 'instant') {
    return [
      { title: '下单兑换', note: '确认套餐后扣除积分' },
      { title: '自动交付', note: '系统立即交付，在订单详情查看' },
      { title: '验收完成', note: '有问题可在验收期内提出争议' },
    ]
  }
  return [
    { title: '下单兑换', note: '积分先冻结，不会立即扣减' },
    kind === 'provision'
      ? { title: '自动开通', note: '系统自动发起开通' }
      : { title: '商家接单', note: '商家开始处理前你可以取消订单' },
    { title: '交付', note: '在订单详情查看交付内容' },
    { title: '验收完成', note: '确认收货后积分结算给商家' },
  ]
}

const DISPUTE_ANSWER =
  '请先核对使用说明。仍无法使用的，可在订单详情中提出争议：商家会先处理或给出补救方案，你不认可时可以交由平台裁决。'

const INSTANT_FAQS: FaqItem[] = [
  {
    question: '兑换后在哪里查看交付内容？',
    answer: '兑换成功后系统立即交付，可在结果弹窗中查看，也可以随时在「订单」中进入该订单查看交付内容与使用说明。',
  },
  { question: '交付内容无法使用怎么办？', answer: DISPUTE_ANSWER },
  {
    question: '兑换后可以退款吗？',
    answer: '数字商品交付后通常不支持无理由退换。若商品无法使用或与描述不符，可在验收期内提出争议；经平台裁决退款的，积分退回你的账户。',
  },
]

const MANUAL_FAQS: FaqItem[] = [
  {
    question: '下单后积分什么时候扣？',
    answer: '下单时积分先冻结。你确认收货，或验收期满自动确认后，才正式扣减并结算给商家；订单取消或裁决退款时，冻结的积分会退回。',
  },
  {
    question: '怎么知道订单进度？',
    answer: '订单进度可在「订单」中查看，状态变化时会通知你。商家开始处理前，你可以取消订单。',
  },
  { question: '交付后有问题怎么办？', answer: DISPUTE_ANSWER },
]

/**
 * A merchant's own FAQ is shown as-is; platform rules are only a fallback for
 * products without one, so the page never speaks for the merchant.
 */
export function resolveDisplayFaqs(
  customFaq: FaqItem[] | null | undefined,
  offer?: Offer,
): { items: FaqItem[]; source: 'merchant' | 'platform' } {
  if (customFaq && customFaq.length > 0) return { items: customFaq, source: 'merchant' }
  return { items: deliveryKind(offer) === 'instant' ? INSTANT_FAQS : MANUAL_FAQS, source: 'platform' }
}

/** Stock line shown once next to the purchase button. */
export function stockText(soldOut: boolean, stockTitle: string, stockLabel: string): string {
  return soldOut ? '暂不可售' : `${stockTitle}：${stockLabel}`
}

/** Points shortfall hint; the CTA itself already says "余额不足，去充值". */
export function shortfallText(shortfall: number): string | null {
  return shortfall > 0 ? `还差 ${shortfall.toLocaleString()} 积分` : null
}
