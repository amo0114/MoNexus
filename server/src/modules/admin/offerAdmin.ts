import { isHttpFulfillmentProvider } from '../../lib/httpFulfillment.js'
import { parseStoredPurchaseForm } from '../../lib/purchaseForm.js'
import { resolveFulfillmentStrategy } from '../../lib/productCatalog/templates/fulfillmentStrategy.js'
import { assertHttpOfferBinding, bumpHttpOfferProductVersion } from '../fulfillment/http/runtime.js'
import { setCommercialActor } from '../catalog/offerRevisions.js'
import { countOpenExternalOfferTasks, normalizeProviderOfferBinding } from '../fulfillment/offerBinding.js'
import { assertOriginalPrice } from '../catalog/offerPolicy.js'
import { Prisma, type Offer } from '@prisma/client'
import { prisma } from '../../lib/prisma.js'
import { badRequest, HttpError, notFound, type ErrorCode } from '../../lib/httpError.js'
import { computeOfferCheckoutVersion, syncProductProjection } from '../../lib/offers.js'
import { assertProductDeliveryConfiguration } from '../../lib/productCommercial.js'
import { invalidateProductPublicCache } from '../../lib/productCatalog/publicCache.js'
import { CATALOG_ERROR_CODES } from '../../lib/productCatalog/constants.js'
import {
  canonicalFixedStructuredText,
  normalizeFixedStructuredContent,
} from '../catalog/structuredFixedContent.js'
import { lockProductRow } from '../catalog/productLock.js'
import {
  invalidateGuestEligibility,
  invalidateGuestEligibilityForNewOffer,
  invalidateGuestEligibilityForOfferChange,
} from '../catalog/guestEligibility.js'
import { assertOwnedActiveDeliveryFile } from '../catalog/deliveryFileOwnership.js'

type Tx = Prisma.TransactionClient

type DeliveryMode = 'instant_inventory' | 'instant_fixed' | 'manual_service'
type StockMode = 'limited' | 'unlimited'
type FixedContentType = 'text' | 'url' | 'file'
type OfferAttributes = Record<string, string | number | boolean | string[]>

export type AdminOfferPatchInput = {
  name?: string
  price?: number
  originalPrice?: number | null
  validityDays?: number | null
  sortOrder?: number
  attributes?: OfferAttributes
  expectedCheckoutVersion?: string
  externalInputKeys?: string[]
  deliveryMode?: DeliveryMode
  stockMode?: StockMode
  fixedContentType?: FixedContentType
  fixedContent?: string | null
  fixedFileId?: number | null
  fixedStructuredContent?: unknown
}

function deliveryFieldsTouched(input: AdminOfferPatchInput) {
  return (
    'deliveryMode' in input
    || 'stockMode' in input
    || 'fixedContentType' in input
    || 'fixedContent' in input
    || 'fixedFileId' in input
    || 'fixedStructuredContent' in input
  )
}

function resolveStructuredFixedContent(
  structuredInput: unknown,
  fixedContent: string | null,
) {
  if (structuredInput == null) {
    return { fixedContent, structured: null as ReturnType<typeof normalizeFixedStructuredContent> | null }
  }
  if (fixedContent != null) {
    throw badRequest('结构化固定内容与 fixedContent 不能同时提交')
  }
  const structured = normalizeFixedStructuredContent(structuredInput)
  return { fixedContent: canonicalFixedStructuredText(structured), structured }
}

export async function loadOffer(tx: Tx, productId: number, offerId: number) {
  const offer = await tx.offer.findFirst({ where: { id: offerId, productId } })
  if (!offer) throw notFound('规格不存在')
  return offer
}

async function countOfferHistory(tx: Tx, offerId: number) {
  const [orderCount, inventoryCount, fakaTaskCount] = await Promise.all([
    tx.order.count({ where: { offerId } }),
    tx.inventoryItem.count({ where: { offerId } }),
    countOpenExternalOfferTasks(tx, [offerId]),
  ])
  return { orderCount, inventoryCount, fakaTaskCount }
}

export async function patchAdminOffer(
  adminUserId: number,
  productId: number,
  offerId: number,
  input: AdminOfferPatchInput,
) {
  const updated = await prisma.$transaction(async tx => {
    await setCommercialActor(tx, { adminUserId }, 'admin/offerAdmin')
    const product = await lockProductRow(tx, productId)
    const offer = await loadOffer(tx, productId, offerId)
    if (
      input.expectedCheckoutVersion != null
      && input.expectedCheckoutVersion !== computeOfferCheckoutVersion(offer)
    ) {
      throw new HttpError(409, 'CHECKOUT_CHANGED', '商品信息已变化，请重新确认')
    }
    if (input.externalInputKeys !== undefined) {
      if (!isHttpFulfillmentProvider(offer.externalIntegration)) throw badRequest('只有 HTTP 履约规格可以声明外发字段')
      if (!input.expectedCheckoutVersion) throw new HttpError(409, 'CHECKOUT_CHANGED', '请使用当前规格版本修改外发字段')
      await assertHttpOfferBinding(tx, {
        providerId: offer.externalIntegration, keys: input.externalInputKeys, purchaseForm: parseStoredPurchaseForm(product.purchaseForm),
        templateKey: product.templateKey, templateVersion: product.templateVersion, merchantId: product.merchantId, newBinding: false,
      })
    }
    const nextPrice = input.price ?? offer.price
    const nextOriginal = 'originalPrice' in input ? (input.originalPrice ?? null) : offer.originalPrice
    assertOriginalPrice(nextPrice, nextOriginal)

    const touchingDelivery = deliveryFieldsTouched(input)
    if (touchingDelivery) {
      if (product.merchantId != null) {
        throw badRequest('平台套餐履约字段仅用于平台自营商品')
      }
      if (offer.externalIntegration != null) {
        throw badRequest('外部开通规格请使用专用流程，不能改写履约或文件字段')
      }
    }

    const nextDeliveryMode = input.deliveryMode ?? offer.deliveryMode
    if (nextDeliveryMode !== offer.deliveryMode) {
      const { orderCount, inventoryCount } = await countOfferHistory(tx, offer.id)
      if (orderCount > 0 || inventoryCount > 0) {
        throw badRequest('该规格已有库存记录或订单，不能修改履约模式')
      }
    }
    const nextStockMode = input.stockMode
      ?? (nextDeliveryMode !== offer.deliveryMode
        ? (nextDeliveryMode === 'instant_inventory' ? 'limited' : 'unlimited')
        : offer.stockMode)
    const nextFixedContentType = input.fixedContentType ?? offer.fixedContentType
    const nextFixedFileId = 'fixedFileId' in input ? (input.fixedFileId ?? null) : offer.fixedFileId
    const structuredWrite = 'fixedStructuredContent' in input
      ? resolveStructuredFixedContent(
        input.fixedStructuredContent,
        'fixedContent' in input ? (input.fixedContent ?? null) : offer.fixedContent,
      )
      : {
        fixedContent: 'fixedContent' in input ? (input.fixedContent ?? null) : offer.fixedContent,
        structured: null,
      }
    const nextFixedContent = nextDeliveryMode === 'instant_fixed' ? structuredWrite.fixedContent : null

    if (touchingDelivery) {
      assertProductDeliveryConfiguration({
        deliveryMode: nextDeliveryMode,
        stockMode: nextStockMode,
        effectiveStock: offer.stock,
        fixedContent: nextDeliveryMode === 'instant_fixed' ? nextFixedContent : undefined,
        fixedContentType: nextFixedContentType,
        fixedFileId: nextFixedFileId,
        allowFileForm: true,
        allowIncompleteFixedContent: product.status === 'draft' && product.templateKey != null,
      })
      if (nextFixedFileId != null && nextFixedFileId !== offer.fixedFileId) {
        await assertOwnedActiveDeliveryFile(tx, { kind: 'admin' }, nextFixedFileId)
      }
    }

    const offerWriteData: Record<string, unknown> = {
      ...(input.name != null ? { name: input.name } : {}),
      ...(input.externalInputKeys !== undefined ? { externalInputKeys: input.externalInputKeys } : {}),
      ...(input.price != null ? { price: input.price } : {}),
      ...('originalPrice' in input ? { originalPrice: input.originalPrice ?? null } : {}),
      ...('validityDays' in input ? { validityDays: input.validityDays ?? null } : {}),
      ...(input.sortOrder != null ? { sortOrder: input.sortOrder } : {}),
      ...(input.attributes != null ? { attributes: input.attributes as Prisma.InputJsonValue } : {}),
        ...(touchingDelivery ? {
          deliveryMode: nextDeliveryMode,
          stockMode: nextStockMode,
          fixedContentType: nextFixedContentType,
          fixedContent: nextFixedContent,
          ...('fixedFileId' in input ? { fixedFileId: input.fixedFileId ?? null } : {}),
          ...('fixedStructuredContent' in input
            ? {
              fixedStructuredContent: structuredWrite.structured == null
                ? Prisma.DbNull
                : structuredWrite.structured as unknown as Prisma.InputJsonValue,
            }
            : {}),
          ...(nextDeliveryMode === 'instant_inventory' && offer.deliveryMode !== 'instant_inventory'
            ? { stock: 0 }
            : {}),
        } : {}),
    }
    // SPEC-CATALOG-VIS-001 §4.4（P1.5-A 复审）：**写前**判定——按值是否真的变了，
    // 不是按字段有没有提交。整包提交但内容一致时不失效。
    // 覆盖 name / attributes / status（启用未审核套餐）。
    await invalidateGuestEligibilityForOfferChange(tx, productId, offer.id, offerWriteData)

    const next = await tx.offer.update({
      where: { id: offer.id },
      data: offerWriteData as Prisma.OfferUpdateInput,
    })
    await syncProductProjection(tx, productId)
    await bumpHttpOfferProductVersion(tx, productId, next.externalIntegration)
    await tx.adminLog.create({
      data: {
        adminUserId,
        action: '更新规格',
        targetType: 'offer',
        targetId: offer.id,
        detail: JSON.stringify({
          productId,
          changedFields: Object.keys(input),
          before: { name: offer.name, price: offer.price, originalPrice: offer.originalPrice, validityDays: offer.validityDays, sortOrder: offer.sortOrder },
          after: { name: next.name, price: next.price, originalPrice: next.originalPrice, validityDays: next.validityDays, sortOrder: next.sortOrder },
        }),
      },
    })
    return next
  })
  await invalidateProductPublicCache(productId, { list: true, detail: true })
  return serializeAdminOffer(updated)
}

export async function createPlatformOffer(
  adminUserId: number,
  productId: number,
  input: {
    name: string
    price: number
    originalPrice: number | null
    attributes: Record<string, string | number | boolean | string[]>
    deliveryMode: DeliveryMode
    stockMode: StockMode
    validityDays: number | null
    fixedContentType: FixedContentType
    fixedContent: string | null
    fixedFileId: number | null
    fixedStructuredContent: unknown
    deliveryFields: unknown
    autoProvision: boolean
    externalIntegration?: string | null
    externalSku?: string | null
    externalInputKeys?: string[]
  },
) {
  const created = await prisma.$transaction(async tx => {
    await setCommercialActor(tx, { adminUserId }, 'admin/offerAdmin')
    const product = await lockProductRow(tx, productId)
    if (product.merchantId != null) {
      throw badRequest('平台套餐接口仅用于平台自营商品')
    }
    if (input.autoProvision) {
      throw badRequest('平台商品不能开启商家自动开通')
    }
    const structuredWrite = resolveStructuredFixedContent(input.fixedStructuredContent, input.fixedContent)
    assertProductDeliveryConfiguration({
      deliveryMode: input.deliveryMode,
      stockMode: input.stockMode,
      effectiveStock: 0,
      fixedContent: structuredWrite.fixedContent,
      fixedContentType: input.fixedContentType,
      fixedFileId: input.fixedFileId,
      allowFileForm: true,
      allowIncompleteFixedContent: product.status === 'draft' && product.templateKey != null,
    })
    if (input.fixedFileId != null) {
      await assertOwnedActiveDeliveryFile(tx, { kind: 'admin' }, input.fixedFileId)
    }
    let binding: ReturnType<typeof normalizeProviderOfferBinding> | undefined
    if (input.externalIntegration) {
      if (!isHttpFulfillmentProvider(input.externalIntegration)) throw badRequest('此接口仅支持绑定 HTTP 履约实例')
      binding = normalizeProviderOfferBinding({ ...input, externalIntegration: input.externalIntegration })
      await assertHttpOfferBinding(tx, {
        providerId: binding.externalIntegration, keys: input.externalInputKeys, purchaseForm: parseStoredPurchaseForm(product.purchaseForm),
        templateKey: product.templateKey, templateVersion: product.templateVersion, merchantId: product.merchantId, newBinding: true,
      })
      const fulfillment = resolveFulfillmentStrategy({ ...input, ...binding, fixedContent: structuredWrite.fixedContent })
      if (!fulfillment.ok) throw badRequest(fulfillment.message)
    } else if (input.externalSku != null || input.externalInputKeys !== undefined) {
      throw badRequest('请先选择 HTTP 履约实例')
    }
    // SPEC-CATALOG-VIS-001 §4.4（P1.5-A）：新建的套餐若直接启用，
    // 属于「新增或启用未审核套餐」，必须让商品旧批准失效。
    const maxSort = await tx.offer.aggregate({ where: { productId }, _max: { sortOrder: true } })
    const offer = await tx.offer.create({
      data: {
        productId,
        name: input.name,
        price: input.price,
        originalPrice: input.originalPrice,
        isDefault: false,
        sortOrder: (maxSort._max.sortOrder ?? 0) + 1,
        status: 'active',
        deliveryMode: input.deliveryMode,
        stockMode: input.stockMode,
        stock: 0,
        fixedContent: input.deliveryMode === 'instant_fixed' ? structuredWrite.fixedContent : null,
        fixedContentType: input.fixedContentType,
        fixedFileId: input.fixedFileId,
        validityDays: input.validityDays,
        autoProvision: false,
        ...(binding ? { ...binding, externalInputKeys: input.externalInputKeys } : {}),
        attributes: input.attributes as Prisma.InputJsonValue,
        ...(input.deliveryFields != null
          ? { deliveryFields: input.deliveryFields as Prisma.InputJsonValue }
          : {}),
        ...(structuredWrite.structured
          ? { fixedStructuredContent: structuredWrite.structured as unknown as Prisma.InputJsonValue }
          : {}),
      },
    })
    // 新套餐以 status='active' 创建 → 「新增或启用未审核套餐」；
    // inactive 创建不算（启用时会在 restoreAdminOffer 再判一次）。
    await invalidateGuestEligibilityForNewOffer(tx, productId, offer)
    await syncProductProjection(tx, productId)
    await bumpHttpOfferProductVersion(tx, productId, offer.externalIntegration)
    await tx.adminLog.create({
      data: {
        adminUserId,
        action: '创建规格',
        targetType: 'offer',
        targetId: offer.id,
        detail: JSON.stringify({ productId, name: offer.name }),
      },
    })
    return offer
  })
  await invalidateProductPublicCache(productId, { list: true, detail: true })
  return serializeAdminOffer(created)
}

export async function archiveAdminOffer(
  adminUserId: number,
  productId: number,
  offerId: number,
) {
  const updated = await prisma.$transaction(async tx => {
    await setCommercialActor(tx, { adminUserId }, 'admin/offerAdmin')
    const product = await lockProductRow(tx, productId)
    const offer = await loadOffer(tx, productId, offerId)
    if (offer.status === 'inactive') return offer

    if (offer.isDefault) {
      const otherDefault = await tx.offer.findFirst({
        where: { productId, isDefault: true, id: { not: offer.id } },
      })
      if (!otherDefault) {
        throw new HttpError(
          400,
          CATALOG_ERROR_CODES.DEFAULT_OFFER_ARCHIVE_BLOCKED as ErrorCode,
          '默认规格归档前请先指定另一个默认规格，或改为归档整个商品',
        )
      }
    }

    const next = await tx.offer.update({
      where: { id: offer.id },
      data: { status: 'inactive' },
    })
    await syncProductProjection(tx, productId)
    await bumpHttpOfferProductVersion(tx, productId, next.externalIntegration)
    await tx.adminLog.create({
      data: {
        adminUserId,
        action: '归档规格',
        targetType: 'offer',
        targetId: offer.id,
        detail: JSON.stringify({
          productId,
          productArchived: product.archivedAt != null,
          name: offer.name,
        }),
      },
    })
    return next
  })
  await invalidateProductPublicCache(productId, { list: true, detail: true })
  return serializeAdminOffer(updated)
}

export async function restoreAdminOffer(
  adminUserId: number,
  productId: number,
  offerId: number,
) {
  const updated = await prisma.$transaction(async tx => {
    await setCommercialActor(tx, { adminUserId }, 'admin/offerAdmin')
    const product = await lockProductRow(tx, productId)
    if (product.archivedAt) {
      throw new HttpError(
        409,
        CATALOG_ERROR_CODES.PRODUCT_ARCHIVED as ErrorCode,
        '商品已归档，请先恢复商品后再恢复规格',
      )
    }
    const offer = await loadOffer(tx, productId, offerId)
    if (offer.status === 'active') return offer
    if (isHttpFulfillmentProvider(offer.externalIntegration)) {
      await assertHttpOfferBinding(tx, {
        providerId: offer.externalIntegration, keys: offer.externalInputKeys, purchaseForm: parseStoredPurchaseForm(product.purchaseForm),
        templateKey: product.templateKey, templateVersion: product.templateVersion, merchantId: product.merchantId, newBinding: false,
      })
    }
    const next = await tx.offer.update({
      where: { id: offer.id },
      data: { status: 'active' },
    })
    // SPEC-CATALOG-VIS-001 §4.4（P1.5-A 复审阻塞项）：**启用**未审核套餐
    // 必须让旧批准失效。此前这里漏接，形成真实漏洞链：
    // 上游同步一个 inactive 套餐 → 管理员启用 → 未经审核的套餐名称出现在
    // 已批准的公开商品上，游客可见。
    await invalidateGuestEligibility(tx, productId)
    await syncProductProjection(tx, productId)
    await bumpHttpOfferProductVersion(tx, productId, next.externalIntegration)
    await tx.adminLog.create({
      data: {
        adminUserId,
        action: '恢复规格',
        targetType: 'offer',
        targetId: offer.id,
        detail: JSON.stringify({ productId, name: offer.name }),
      },
    })
    return next
  })
  await invalidateProductPublicCache(productId, { list: true, detail: true })
  return serializeAdminOffer(updated)
}

export async function makeDefaultAdminOffer(
  adminUserId: number,
  productId: number,
  offerId: number,
) {
  const updated = await prisma.$transaction(async tx => {
    await setCommercialActor(tx, { adminUserId }, 'admin/offerAdmin')
    await lockProductRow(tx, productId)
    const offer = await loadOffer(tx, productId, offerId)
    if (offer.status !== 'active') {
      throw new HttpError(
        409,
        CATALOG_ERROR_CODES.DEFAULT_OFFER_REQUIRES_ACTIVE as ErrorCode,
        '已归档规格不能设为默认，请先恢复',
      )
    }
    if (offer.isDefault) return offer
    await tx.offer.updateMany({
      where: { productId, isDefault: true },
      data: { isDefault: false },
    })
    const next = await tx.offer.update({
      where: { id: offer.id },
      data: { isDefault: true },
    })
    await syncProductProjection(tx, productId)
    await tx.adminLog.create({
      data: {
        adminUserId,
        action: '设置默认规格',
        targetType: 'offer',
        targetId: offer.id,
        detail: JSON.stringify({ productId, name: offer.name }),
      },
    })
    return next
  })
  await invalidateProductPublicCache(productId, { list: true, detail: true })
  return serializeAdminOffer(updated)
}

export function serializeAdminOffer(offer: Offer) {
  return {
    id: offer.id,
    productId: offer.productId,
    name: offer.name,
    price: offer.price,
    originalPrice: offer.originalPrice,
    status: offer.status,
    isDefault: offer.isDefault,
    sortOrder: offer.sortOrder,
    validityDays: offer.validityDays,
    deliveryMode: offer.deliveryMode,
    stockMode: offer.stockMode,
    fixedContentType: offer.fixedContentType,
    fixedFileId: offer.fixedFileId,
    externalIntegration: offer.externalIntegration,
    externalSku: offer.externalSku,
    ...(isHttpFulfillmentProvider(offer.externalIntegration) ? { externalInputKeys: offer.externalInputKeys } : {}),
    checkoutVersion: computeOfferCheckoutVersion(offer),
  }
}

export { countOfferHistory }
