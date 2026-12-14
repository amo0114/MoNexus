import { isHttpFulfillmentProvider } from '../../lib/httpFulfillment.js'
import { prisma } from '../../lib/prisma.js'
import { notFound, badRequest } from '../../lib/httpError.js'
import { getProductFulfillmentMode } from '../orders/statusPolicy.js'
import { buyerRestrictionReason } from '../orders/purchasePolicy.js'
import { parseStoredPurchaseForm, computePurchaseFormVersion, type PurchaseFormField } from '../../lib/purchaseForm.js'
import { resolveVerificationRequirement } from './verification.js'
import { computeOfferCheckoutVersion, resolvePurchaseOffer } from '../../lib/offers.js'
import { checkoutProviderFor, hasExtensionInput } from '../fulfillment/coordination.js'
import type { ExtensionInput } from '../../extension-contracts/fulfillment.js'
import { getLegalRequirement, type LegalRequirement } from '../legal/service.js'
import { quoteOfferPricing, type OrderPricingDto } from '../valuePolicy/service.js'
import { hasActiveSpendingRestriction } from '../points/spendingPolicy.js'
import { computeCheckoutPointSplit } from '../../lib/pointBuckets.js'
import { resolveCheckinDeductCapBps } from '../../lib/checkinPolicy.js'
import { getEffectiveWalletSummary } from '../../lib/walletRead.js'
import {
  buildProductContentSnapshot,
  loadEffectiveAssuranceGrant,
  type ProductContentSnapshot,
} from '../catalog/productContentSnapshot.js'

export type CheckoutPreview = {
  productId: number
  productName: string
  // 本次报价对应的规格（P4a）；单 SKU 商品为默认 Offer。
  offerId: number
  offerName: string
  price: number
  deliveryMode: string
  // P7b：本规格是否走自动开通（买家提交的表单答案会外发到商家的回调
  // 服务）。前端据此在结算弹窗明示数据外发（硬验收 ⑤）；参与 checkoutVersion，
  // 商家切换开关会使旧预览 409 重新确认。
  autoProvision: boolean
  fulfillmentProvider: string | null
  // debit = 即时扣除；hold = 冻结，商家履约后扣除，拒单/退款返还
  chargeType: 'debit' | 'hold'
  balanceBefore: number
  balanceAfter: number
  sufficient: boolean
  // 双余额拆分明细：签到积分上限（bps）、可抵扣额、本单拆分扣减与通用积分缺口。
  checkinCapBps: number
  maxCheckinDeductible: number
  useCheckinPoints: boolean
  checkinPointsUsed: number
  generalPointsUsed: number
  generalBalanceBefore: number
  generalBalanceAfter: number
  checkinBalanceBefore: number
  checkinBalanceAfter: number
  generalShortfall: number
  expiringSoonCheckinPoints: number
  nextCheckinExpiresAt: string | null
  // 与下单事务同一套前置校验的只读镜像：售罄、商家不可用、固定内容缺失
  // 在预览阶段就暴露出来，避免用户看到"可支付"后才在确认时失败。
  purchasable: boolean
  unpurchasableReason?: string
  // 购买前表单定义：确认弹窗据此渲染，答案随下单请求提交。
  purchaseForm: PurchaseFormField[]
  // 表单定义版本摘要：下单携带 expectedPurchaseFormVersion 比对，
  // 商家在预览后改动表单时强制重新确认。
  purchaseFormVersion: string
  // Offer 结算版本（价格/状态/履约方式/库存模式/固定内容/交付模板的摘要）；
  // 下单携带 expectedCheckoutVersion，任一项变化 → 409 CHECKOUT_CHANGED。
  checkoutVersion: string
  // 高价值二次验证：true 时前端预渲染登录密码输入框。仅供展示——
  // 下单时服务端会重新计算触发条件，不信任该声明。
  requiresVerification: boolean
  /**
   * SPEC-LEGAL-001：下单必须确认的协议版本（法律页面关闭 = null，前端据此
   * 隐藏勾选区）。确认时随 agreementVersions 回传；版本落后 → 409
   * LEGAL_AGREEMENT_STALE，前端重新拉取本预览即得新版本。
   */
  legalRequirement: LegalRequirement | null
  /**
   * SPEC-VALUE-POLICY-P1-001: additive CNY reference pricing. Present only
   * when POINT_VALUE_POLICY_MODE is shadow or enforce. Legacy `price` stays
   * a number so existing clients keep working.
   */
  pricing?: OrderPricingDto
  productContentVersion: number
  assuranceGrantId: number | null
  productContentSnapshot: ProductContentSnapshot
  /**
   * Fields added by the Offer's fulfillment provider (Xboard: requiresProvisionEmailProof,
   * fakaCapacity, xboardPaidReset). Absent for offers without one.
   */
  [providerField: string]: unknown
}

/**
 * Read-only checkout quote. Creates nothing and locks nothing; the order
 * transaction re-validates price, stock and balance atomically at confirm
 * time. Balance figures use the same "available balance" ledger the debit /
 * hold paths operate on (PointAccount.balance excludes frozenBalance).
 */
export async function getCheckoutPreview(
  userId: number,
  productId: number,
  offerId?: number,
  extensionInput: ExtensionInput = {},
  useCheckinPoints = true,
): Promise<CheckoutPreview> {
  const product = await prisma.product.findUnique({
    where: { id: productId },
    select: {
      id: true,
      name: true,
      categoryId: true,
      status: true,
      archivedAt: true,
      purchaseForm: true,
      contentVersion: true,
      templateKey: true,
      templateVersion: true,
      attributes: true,
      details: true,
      merchantId: true,
      merchant: { select: { status: true, userId: true } },
    },
  })
  if (!product) throw notFound('商品不存在')
  if (product.status !== 'active' || product.archivedAt) throw badRequest('商品已下架')

  // P4a：报价以所选 Offer 为准（单 SKU 未传 offerId 时解析默认）。
  const offer = await resolvePurchaseOffer(prisma, productId, offerId)
  const provider = checkoutProviderFor(offer.externalIntegration)
  if (!provider && hasExtensionInput(extensionInput)) {
    throw badRequest(extensionInput.xboardAccountLinkId ? '此规格不支持绑定账号重置' : '此规格不支持该购买参数')
  }

  const accountExists = await prisma.pointAccount.findUnique({ where: { userId }, select: { id: true } })
  if (!accountExists) throw notFound('积分账户不存在')
  const [walletSummary, capBps] = await Promise.all([
    getEffectiveWalletSummary(prisma, userId),
    resolveCheckinDeductCapBps(prisma, {
      productId: product.id,
      categoryId: product.categoryId,
      offerId: offer.id,
    }),
  ])
  const split = computeCheckoutPointSplit({
    price: offer.price,
    generalBalance: walletSummary.generalBalance,
    checkinBalance: walletSummary.checkinBalance,
    capBps,
    useCheckinPoints,
  })

  const deliveryMode = getProductFulfillmentMode(offer.deliveryMode)

  // 与 createOrder 事务内前置校验一致的顺序与文案（只读版本，无锁）。
  let unpurchasableReason: string | undefined
  const buyer = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, role: true } })
  const buyerRestriction = buyerRestrictionReason(buyer, product.merchant?.userId ?? null)
  if (product.merchant && product.merchant.status !== 'active') {
    unpurchasableReason = '商家暂不可用'
  } else if (buyerRestriction) {
    unpurchasableReason = buyerRestriction
  } else if (deliveryMode === 'instant_fixed' && offer.fixedContentType === 'file') {
    // P5：file 形态的"内容"是挂载文件；吊销/清理即停售（与下单事务同判定）。
    const file = offer.fixedFileId == null
      ? null
      : await prisma.deliveryFile.findUnique({
          where: { id: offer.fixedFileId },
          select: { status: true },
        })
    if (!file || file.status !== 'active') {
      unpurchasableReason = '商品暂不可购买，请联系商家'
    }
  } else if (deliveryMode === 'instant_fixed' && !offer.fixedContent) {
    unpurchasableReason = '商品暂不可购买，请联系商家'
  } else if (deliveryMode === 'instant_inventory') {
    const available = await prisma.inventoryItem.count({
      where: { offerId: offer.id, status: 'available' },
    })
    if (available <= 0) unpurchasableReason = '库存不足，请稍后再试'
  } else if (offer.stockMode === 'limited' && offer.stock <= 0) {
    unpurchasableReason = '库存不足，请稍后再试'
  }

  const purchaseForm = parseStoredPurchaseForm(product.purchaseForm)
  if (isHttpFulfillmentProvider(offer.externalIntegration)
    && (product.merchantId !== null || product.templateKey !== 'subscription' || product.templateVersion !== 1)) {
    unpurchasableReason ??= 'HTTP 履约规格暂不可用'
  }
  if (offer.externalIntegration && !provider) unpurchasableReason ??= '商品暂不可购买，请联系商家'
  const extension = provider?.checkout.preview
    ? await provider.checkout.preview({ userId, offer, extensionInput, purchaseForm })
    : {}
  if (extension.unpurchasableReason) unpurchasableReason ??= extension.unpurchasableReason

  const pricing = await quoteOfferPricing(prisma, offer.price)
  if (await hasActiveSpendingRestriction(userId)) {
    unpurchasableReason = unpurchasableReason ?? '当前账户暂不可消费积分'
  }

  const assurance = await loadEffectiveAssuranceGrant(prisma, product.id)
  const productContentSnapshot = buildProductContentSnapshot({
    contentVersion: product.contentVersion,
    templateKey: product.templateKey,
    templateVersion: product.templateVersion,
    productAttributes: product.attributes,
    offerAttributes: offer.attributes,
    details: product.details,
    assurance,
  })

  return {
    // Provider fields first so core fields always win.
    ...extension.fields,
    productId: product.id,
    productName: product.name,
    offerId: offer.id,
    offerName: offer.name,
    price: offer.price,
    deliveryMode,
    autoProvision: offer.autoProvision === true,
    /** Provider id the frontend uses to pick its purchase extension; null = none. */
    fulfillmentProvider: provider?.id ?? null,
    chargeType: deliveryMode === 'manual_service' ? 'hold' : 'debit',
    balanceBefore: split.totalBalanceBefore,
    // 余额不足时 generalShortfall > 0，generalBalanceAfter 为负便于前端提示通用积分缺口。
    balanceAfter: split.sufficient ? split.totalBalanceAfter : split.totalBalanceBefore - offer.price,
    sufficient: split.sufficient,
    checkinCapBps: split.checkinCapBps,
    maxCheckinDeductible: split.maxCheckinDeductible,
    useCheckinPoints: split.useCheckinPoints,
    checkinPointsUsed: split.checkinPointsUsed,
    generalPointsUsed: split.generalPointsUsed,
    generalBalanceBefore: split.generalBalanceBefore,
    generalBalanceAfter: split.sufficient
      ? split.generalBalanceAfter
      : split.generalBalanceBefore - split.generalPointsUsed,
    checkinBalanceBefore: split.checkinBalanceBefore,
    checkinBalanceAfter: split.checkinBalanceAfter,
    generalShortfall: split.generalShortfall,
    expiringSoonCheckinPoints: walletSummary.expiringSoonPoints,
    nextCheckinExpiresAt: walletSummary.nextExpiresAt,
    purchasable: unpurchasableReason == null,
    unpurchasableReason,
    purchaseForm: provider?.checkout.formFields?.(offer, purchaseForm) ?? purchaseForm,
    purchaseFormVersion: computePurchaseFormVersion(purchaseForm),
    checkoutVersion: computeOfferCheckoutVersion(offer),
    requiresVerification: await resolveVerificationRequirement(userId, offer.price),
    legalRequirement: getLegalRequirement('order'),
    ...(pricing ? { pricing } : {}),
    productContentVersion: product.contentVersion,
    assuranceGrantId: assurance?.grantId ?? null,
    productContentSnapshot,
  }
}
