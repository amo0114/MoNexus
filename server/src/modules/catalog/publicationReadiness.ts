import { isHttpFulfillmentProvider } from '../../lib/httpFulfillment.js'
import { parseStoredPurchaseForm } from '../../lib/purchaseForm.js'
import { httpOfferFieldsAreAllowed, loadHttpFulfillmentActives } from '../fulfillment/http/runtime.js'
// T-CAT-BE-003 (SPEC-CATALOG-OPS-001 §6.1; D-CAT-03/D-CAT-04/D-CAT-22;
// REQ-CAT-F-002; CHK-PROD-003/004; AC-CAT-002/003).
//
// Publish readiness gate. All conditions are read authoritatively by the
// server in the SAME transaction as the publish action; the client "looking
// complete" can never bypass the gate (D-CAT-03).
//
// The publish transaction performs NO remote I/O. External-integration offers
// (FakaBridge) are validated against the last LOCAL provider-configuration
// state only (`isFakaBridgeConfigured` reads env config, never the network).
//
// Stable machine codes live in constants.ts (READINESS_DETAIL_CODES); clients
// must key off `details[].code`, never off `reason` prose (spec §6.1).

import { Prisma } from '@prisma/client'
import { evaluateActiveOffer } from './readinessOffer.js'
import { prisma } from '../../lib/prisma.js'
import { notFound } from '../../lib/httpError.js'
import { countAvailableByOfferId } from '../../lib/inventoryCounts.js'
import { catalogForProvider } from '../fulfillment/offerBinding.js'
import {
  CATEGORY_STATUS,
  READINESS_DETAIL_CODES,
  type ReadinessDetailCode,
} from '../../lib/productCatalog/constants.js'
import { getProductTemplate } from '../../lib/productCatalog/templates/registry.js'
import { evaluateTemplateFulfillment } from '../../lib/productCatalog/templates/fulfillmentStrategy.js'
import { validateTemplateAttributes } from '../../lib/productCatalog/templates/validate.js'
import {
  TEMPLATE_KEYS,
  type FulfillmentOfferInput,
  type TemplateAttributes,
  type TemplateKey,
} from '../../lib/productCatalog/templates/types.js'

type Client = typeof prisma | Prisma.TransactionClient

export interface ReadinessDetail {
  /** Stable machine code (spec §6.1) — clients must key off this. */
  code: ReadinessDetailCode
  /** Affected logical field or editor path (e.g. images, /details/purchaseNotes). */
  field: string
  /** Target offer when the issue is offer-scoped, else null. */
  offerId: number | null
  /** Human-readable diagnostic only — NOT a stable machine code. */
  reason?: string
}

export interface ProductReadinessResult {
  ready: boolean
  /** True when publishedAt is null → category must be active (D-CAT-22). */
  isFirstPublish: boolean
  details: ReadinessDetail[]
}

export interface CheckProductReadinessOptions {
  /**
   * Injectable local Faka provider-config check. Defaults to the env-backed
   * `isFakaBridgeConfigured`. Used by tests to avoid process-global env state.
   */
  isProviderConfigured?: () => boolean
  /**
   * When true (default), at least one active offer must currently be sellable.
   * Active-product content patches pass false so sold-out listings can still
   * save ordinary fields; config/notes/template/file checks stay in force.
   */
  requireCurrentlySellable?: boolean
}

const readinessProductSelect = {
  id: true,
  name: true,
  imageUrl: true,
  images: true,
  merchantId: true,
  status: true,
  publishedAt: true,
  templateKey: true,
  templateVersion: true,
  attributes: true,
  details: true,
  purchaseForm: true,
  category: { select: { id: true, status: true } },
  offers: {
    select: {
      id: true,
      status: true,
      deliveryMode: true,
      stockMode: true,
      stock: true,
      fixedContent: true,
      fixedContentType: true,
      fixedFileId: true,
      fixedFile: { select: { id: true, status: true } },
      autoProvision: true,
      externalIntegration: true,
      externalSku: true,
      externalInputKeys: true,
      attributes: true,
      deliveryFields: true,
      fixedStructuredContent: true,
    },
  },
} satisfies Prisma.ProductSelect

type ReadinessProductRow = Prisma.ProductGetPayload<{ select: typeof readinessProductSelect }>

function detail(
  code: ReadinessDetailCode,
  field: string,
  offerId: number | null,
  reason?: string,
): ReadinessDetail {
  return { code, field, offerId, reason }
}

function isTemplateKey(value: string): value is TemplateKey {
  return (TEMPLATE_KEYS as readonly string[]).includes(value)
}

function loadBoundTemplate(
  templateKey: string | null,
  templateVersion: number | null,
) {
  if (templateKey == null || templateVersion == null || !isTemplateKey(templateKey)) {
    return null
  }
  return getProductTemplate(templateKey, templateVersion)
}

function asTemplateAttributes(value: unknown): TemplateAttributes {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return {}
  const record: TemplateAttributes = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (
      typeof entry === 'string'
      || typeof entry === 'number'
      || typeof entry === 'boolean'
      || (Array.isArray(entry) && entry.every(item => typeof item === 'string'))
    ) {
      record[key] = entry
    }
  }
  return record
}

function trimmedDetailField(details: unknown, key: 'purchaseNotes' | 'afterSalesInstructions'): string {
  if (details == null || typeof details !== 'object' || Array.isArray(details)) return ''
  const value = (details as Record<string, unknown>)[key]
  return typeof value === 'string' ? value.trim() : ''
}

function asPurchaseForm(value: unknown): Array<{ type?: string; required?: boolean }> {
  return Array.isArray(value) ? value as Array<{ type?: string; required?: boolean }> : []
}

function toFulfillmentOfferInput(
  offer: ReadinessProductRow['offers'][number],
): FulfillmentOfferInput {
  return {
    deliveryMode: offer.deliveryMode,
    stockMode: offer.stockMode,
    fixedContentType: offer.fixedContentType,
    fixedContent: offer.fixedContent,
    fixedFileId: offer.fixedFileId,
    deliveryFields: offer.deliveryFields,
    autoProvision: offer.autoProvision,
    externalIntegration: offer.externalIntegration,
    externalSku: offer.externalSku,
    fixedStructuredContent: offer.fixedStructuredContent,
  }
}

/**
 * Readiness gate (spec §6.1). Reads the product, its category and its offers in
 * one authoritative snapshot; `db` is usually the caller's transaction client
 * so the gate and the status CAS share one transaction.
 */
export async function inspectProductReadiness(
  productId: number,
  db: Client = prisma,
  options: CheckProductReadinessOptions = {},
): Promise<{ readiness: ProductReadinessResult; availabilityOfferIds: number[] }> {
  const isProviderConfigured = options.isProviderConfigured ?? (() => catalogForProvider('faka_bridge')?.isConfigured() ?? false)
  const requireCurrentlySellable = options.requireCurrentlySellable ?? true
  const product = await db.product.findUnique({
    where: { id: productId },
    select: readinessProductSelect,
  })
  if (!product) throw notFound('商品不存在')
  const availableByOffer = await countAvailableByOfferId(product.offers.map(offer => offer.id), db)

  const details: ReadinessDetail[] = []
  const isFirstPublish = product.publishedAt == null

  // §6.1 #3 — canonical cover: images[0] == imageUrl and non-empty.
  const cover = (product.images[0] ?? null)?.trim() || null
  const imageUrl = product.imageUrl?.trim() || null
  if (!cover || !imageUrl || cover !== imageUrl) {
    details.push(
      detail(
        READINESS_DETAIL_CODES.COVER_REQUIRED,
        'images',
        null,
        '商品缺少规范封面或封面与图片列表不一致',
      ),
    )
  }

  // §6.1 #2 — first publish requires an active category; historical published
  // products may keep an inactive category (D-CAT-22).
  if (isFirstPublish && product.category.status !== CATEGORY_STATUS.ACTIVE) {
    details.push(
      detail(
        READINESS_DETAIL_CODES.CATEGORY_INACTIVE,
        'category',
        null,
        '首次发布必须使用启用状态的商品分类',
      ),
    )
  }

  // §6.1 #4/#5/#6 — active offers, per-offer config validity, at least one
  // sellable active offer, external identity validity.
  const activeOffers = product.offers.filter(offer => offer.status === 'active')

  let sellableCount = 0
  const validButEmpty: ReadinessProductRow['offers'][number][] = []

  if (activeOffers.length === 0) {
    details.push(
      detail(READINESS_DETAIL_CODES.OFFER_NOT_SELLABLE, 'offers', null, '商品没有启用状态的规格'),
    )
  } else {
    // Resolve auto-provision webhook presence once per product (local DB read).
    const autoProvisionOffers = activeOffers.filter(offer => offer.autoProvision)
    let hasActiveWebhook = false
    if (autoProvisionOffers.length > 0 && product.merchantId != null) {
      const count = await db.merchantWebhookConfig.count({
        where: { merchantId: product.merchantId, status: 'active' },
      })
      hasActiveWebhook = count > 0
    }

    const httpProviderIds = [...new Set(activeOffers.map(offer => offer.externalIntegration).filter(isHttpFulfillmentProvider))]
    const httpActives = await loadHttpFulfillmentActives(db, httpProviderIds)
    const httpPurchaseForm = httpProviderIds.length ? parseStoredPurchaseForm(product.purchaseForm) : []
    for (const offer of activeOffers) {
      if (isHttpFulfillmentProvider(offer.externalIntegration)) {
        const active = httpActives.get(offer.externalIntegration)
        if (product.templateKey !== 'subscription' || product.templateVersion !== 1 || product.merchantId !== null
          || !active?.activeRevisionId || !active.settings
          || !httpOfferFieldsAreAllowed(offer.externalInputKeys, active.settings.allowedInputKeys, httpPurchaseForm)) {
          details.push(detail(READINESS_DETAIL_CODES.FULFILLMENT_CONFIG_INVALID, 'offers', offer.id, 'HTTP 履约配置或外发字段不可用'))
          continue
        }
        if (!active.enabled) {
          validButEmpty.push(offer)
          continue
        }
      }
      const evaluation = evaluateActiveOffer(
        offer,
        availableByOffer.get(offer.id) ?? 0,
        hasActiveWebhook,
        isProviderConfigured,
      )
      if (evaluation.externalInvalid) {
        details.push(
          detail(
            READINESS_DETAIL_CODES.EXTERNAL_IDENTITY_INVALID,
            'offers',
            offer.id,
            evaluation.reason,
          ),
        )
      } else if (!evaluation.configValid) {
        details.push(
          detail(
            READINESS_DETAIL_CODES.OFFER_NOT_SELLABLE,
            'offers',
            offer.id,
            evaluation.reason,
          ),
        )
      } else if (evaluation.sellable) {
        sellableCount += 1
      } else {
        validButEmpty.push(offer)
      }
    }

    // §6.1 #5 — at least one active offer must currently be sellable.
    // Sold-out (sellableCount === 0 with otherwise valid config) is skipped when
    // requireCurrentlySellable is false (content patch of an already-active product).
    if (requireCurrentlySellable && sellableCount === 0) {
      for (const offer of validButEmpty) {
        details.push(
          detail(
            READINESS_DETAIL_CODES.OFFER_NOT_SELLABLE,
            'offers',
            offer.id,
            '该规格当前不可售',
          ),
        )
      }
    }
  }

  // SPEC-PRODUCT-COMMERCE-002 §5.3 / §12.1 — templated products must pass
  // publish-mode attribute, details, and fulfillmentRules checks. Legacy
  // products (no templateKey+version) keep the commercial/faka/cover gates
  // above and are not assigned a guessed template.
  if (product.templateKey != null && product.templateVersion != null) {
    const templateKey = product.templateKey
    const templateVersion = product.templateVersion
    const template = loadBoundTemplate(templateKey, templateVersion)
    const productAttributes = validateTemplateAttributes({
      templateKey,
      templateVersion,
      attributes: product.attributes,
      mode: 'publish',
      target: 'product',
      pathPrefix: '/attributes',
    })
    if (!productAttributes.ok) {
      details.push(
        detail(
          READINESS_DETAIL_CODES.TEMPLATE_FIELDS_REQUIRED,
          '/attributes',
          null,
          '请先补齐所选商品形态的必填参数',
        ),
      )
    }

    if (trimmedDetailField(product.details, 'purchaseNotes') === '') {
      details.push(
        detail(
          READINESS_DETAIL_CODES.PURCHASE_NOTES_REQUIRED,
          '/details/purchaseNotes',
          null,
          '发布前需要填写购买须知',
        ),
      )
    }
    if (trimmedDetailField(product.details, 'afterSalesInstructions') === '') {
      details.push(
        detail(
          READINESS_DETAIL_CODES.AFTER_SALES_REQUIRED,
          '/details/afterSalesInstructions',
          null,
          '发布前需要填写售后说明',
        ),
      )
    }

    const resolvedProductAttributes = productAttributes.ok
      ? productAttributes.value
      : asTemplateAttributes(product.attributes)
    const purchaseForm = asPurchaseForm(product.purchaseForm)

    if (template) {
      for (const offer of activeOffers) {
        const offerAttributes = validateTemplateAttributes({
          templateKey,
          templateVersion,
          attributes: offer.attributes,
          mode: 'publish',
          target: 'offer',
          pathPrefix: `/offers/${offer.id}/attributes`,
        })
        if (!offerAttributes.ok) {
          details.push(
            detail(
              READINESS_DETAIL_CODES.TEMPLATE_FIELDS_REQUIRED,
              'offers',
              offer.id,
              '请先补齐所选商品形态的必填参数',
            ),
          )
        }

        const fulfillment = evaluateTemplateFulfillment({
          template,
          productAttributes: resolvedProductAttributes,
          offer: toFulfillmentOfferInput(offer),
          mode: 'publish',
          purchaseForm,
        })
        if (!fulfillment.ok) {
          details.push(
            detail(
              READINESS_DETAIL_CODES.FULFILLMENT_CONFIG_INVALID,
              'offers',
              offer.id,
              fulfillment.message,
            ),
          )
        }
      }
    }
  }

  return {
    readiness: { ready: details.length === 0, isFirstPublish, details },
    // Closed hint from the very same evaluation, never inferred from reason text.
    availabilityOfferIds: validButEmpty
      .filter(offer => offer.externalIntegration == null && !details.some(issue =>
        issue.offerId === offer.id && issue.code === READINESS_DETAIL_CODES.FULFILLMENT_CONFIG_INVALID))
      .map(offer => offer.id),
  }
}

/** Preserve the public publish/readiness contract and its default options. */
export async function checkProductReadiness(
  productId: number,
  db: Client = prisma,
  options: CheckProductReadinessOptions = {},
): Promise<ProductReadinessResult> {
  return (await inspectProductReadiness(productId, db, options)).readiness
}
