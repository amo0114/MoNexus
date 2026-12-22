// add-paid-customer-service-v1 (M2b): Tool-free structured AI draft assist
// (`customer_service_draft`). Free for merchants (never deducts paid reply quota),
// governed by platform -> merchant advisory-lock daily quota, shared circuit
// breaker, and AI_OUTBOUND_HARD_DISABLED. NEVER persists unconfirmed suggestions.

import { config } from '../../config/index.js'
import { CS_CONTEXT_BUDGET_DEFAULTS, estimateConservativeTokens } from '../../lib/ai/csPolicyCore.js'
import { runCsFreeAiTask } from '../../lib/ai/csQuota.js'
import { computeAiInputHash } from '../../lib/ai/generation.js'
import { computeEffectiveInputTokens } from '../../lib/ai/modelRegistry.js'
import { serializeStructuredWireBody, serializeWorstCaseStructuredWireBody } from '../../lib/ai/protocol.js'
import {
  aiCustomerServiceDraftReady,
  getAiRuntimeConfig,
  isAiOutboundHardDisabled,
} from '../../lib/ai/runtimeConfig.js'
import { csAiHardDisabled, forbidden, HttpError, notFound } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import { isRolloutModeCoveringMerchant } from '../../lib/systemConfig.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import {
  normalizeFaqDraftItem,
  normalizeNfcText,
  normalizeOptionalNfcText,
  type NormalizedCsDraft,
} from './contentHash.js'
import {
  buildDraftAssistAiContext,
  CS_DRAFT_PROMPT_VERSION,
  CS_DRAFT_VALIDATOR_VERSION,
} from './draftAiContext.js'
import { saveMerchantCsDraftSchema, type DraftAssistInput } from './schema.js'
import { assertDraftPassesSensitivePrecheck } from './sensitivePrecheck.js'

const DRAFT_ASSIST_SYSTEM_PROMPT = [
  '你是 MoNexus 多商家数字商品交易平台的商家客服配置起草助手。',
  '任务：仅根据提供的店铺公开信息与在售商品摘要，生成符合 Tier 1 结构的四项中文客服配置草稿建议（供店主人工审阅修改后保存）。',
  '硬性红线：',
  '1. 绝不编造未在输入中提供的价格、库存、交付方式、外部链接、联系方式、邮箱或手机号。',
  '2. 售后边界与 FAQ 严禁出现「已查看卡密即永不退款」「卡密售出一律不退」等一刀切拒退措辞；遇卡密失效、交付异常或扣款异常须明确引导提交正式售后工单或平台审核。',
  '3. 严禁承诺 AI 可以直接退款、改单、改价或补发卡密。',
  '4. FAQ 的 keywords（最多 10 项，每项 <= 24 字）与 questionVariants（最多 8 条，每条 <= 80 字）仅表达同义问法，严禁承载 approvedAnswer 未覆盖的新承诺或新数值。',
  '5. 仅输出严格符合 JSON Schema 的结构化对象。',
].join('\n')

const DRAFT_ASSIST_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['serviceOverview', 'serviceHoursText', 'policyBoundary', 'handoffRule', 'faqItems'],
  properties: {
    serviceOverview: { type: 'string', minLength: 10, maxLength: 2000 },
    serviceHoursText: { type: ['string', 'null'], maxLength: 200 },
    policyBoundary: { type: 'string', minLength: 10, maxLength: 2000 },
    handoffRule: { type: 'string', minLength: 10, maxLength: 2000 },
    faqItems: {
      type: 'array',
      minItems: 1,
      maxItems: 10,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['itemKey', 'productId', 'question', 'keywords', 'questionVariants', 'approvedAnswer', 'assertions'],
        properties: {
          itemKey: { type: 'string', minLength: 1, maxLength: 64 },
          productId: { type: ['integer', 'null'] },
          question: { type: 'string', minLength: 2, maxLength: 200 },
          keywords: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 24 }, maxItems: 10 },
          questionVariants: { type: 'array', items: { type: 'string', minLength: 2, maxLength: 80 }, maxItems: 8 },
          approvedAnswer: { type: 'string', minLength: 2, maxLength: 1000 },
          assertions: {
            type: 'array',
            maxItems: 10,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['subject', 'polarity', 'value'],
              properties: {
                subject: { type: 'string', minLength: 1, maxLength: 60 },
                polarity: { type: 'string', enum: ['supported', 'unsupported', 'conditional'] },
                value: { type: ['string', 'null'], maxLength: 80 },
              },
            },
          },
        },
      },
    },
  },
}

/**
 * Run free tool-free AI draft assist for an active merchant owner.
 * Returns an ephemeral validated suggestion object — NEVER writes to `MerchantCsConfig`.
 */
export async function generateMerchantCsDraftSuggestion(
  merchantId: number,
  ownerUserId: number,
  input: DraftAssistInput,
  signal?: AbortSignal,
): Promise<{
  generationId: number
  promptVersion: string
  validatorVersion: string
  suggestion: NormalizedCsDraft
  requiresManualReview: true
}> {
  if (isAiOutboundHardDisabled()) {
    throw csAiHardDisabled('AI 客服已由进程级硬熔断暂停，请手动编辑配置草稿')
  }

  const [merchant, banned, runtime] = await Promise.all([
    prisma.merchant.findUnique({
      where: { id: merchantId },
      select: { id: true, userId: true, status: true, name: true, description: true, customerServiceAiPilot: true },
    }),
    isAccountBanned(ownerUserId),
    getAiRuntimeConfig(),
  ])

  if (!merchant || merchant.userId !== ownerUserId) throw notFound('店铺不存在')
  if (banned || merchant.status !== 'active') throw forbidden('当前店铺状态不可使用 AI 起草')

  if (
    !runtime.enabled
    || !runtime.customerServiceAiEnabled
    || !runtime.apiKey
    || runtime.credentialError
    || !isRolloutModeCoveringMerchant(runtime.customerServiceAiAudience, merchant.customerServiceAiPilot)
  ) {
    throw new HttpError(404, 'CS_FEATURE_DISABLED', '当前店铺暂未开放客服 AI 起草功能')
  }
  if (!aiCustomerServiceDraftReady(runtime)) {
    throw new HttpError(
      409,
      'MODEL_CAPABILITY_UNAVAILABLE',
      '当前 AI 模型渠道尚未通过受信任登记验证，或输出能力不足 2,048 tokens，暂不可使用免费 AI 起草',
    )
  }

  // Strictly query only public non-archived active products belonging to THIS merchant.
  const requestedIds = [...new Set(input.productIds ?? [])]
  if (requestedIds.length > 0) {
    const ownedCount = await prisma.product.count({
      where: {
        id: { in: requestedIds },
        merchantId,
        archivedAt: null,
      },
    })
    if (ownedCount !== requestedIds.length) {
      throw notFound('所选商品不存在或不可用')
    }
  }

  const products = await prisma.product.findMany({
    where: {
      merchantId,
      status: 'active',
      archivedAt: null,
      ...(requestedIds.length > 0 ? { id: { in: requestedIds } } : {}),
    },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    take: 10,
    select: {
      id: true,
      name: true,
      description: true,
      templateKey: true,
      category: { select: { label: true } },
    },
  })

  const allowedProductIds = new Set(products.map((p) => p.id))

  const safeInput = buildDraftAssistAiContext({
    shopName: merchant.name,
    shopDescription: merchant.description,
    templateKey: input.templateKey,
    merchantHint: input.hint ?? null,
    products: products.map((p) => ({
      id: p.id,
      name: p.name,
      categoryName: p.category?.label ?? null,
      description: p.description,
      templateKey: p.templateKey,
    })),
  })

  const wireSettings = {
    outputMode: runtime.outputMode,
    reasoningMode: runtime.customerServiceAiReasoningMode,
    chatTokenParameter: runtime.chatTokenParameter,
    chatSendStoreFalse: runtime.chatSendStoreFalse,
  }
  const draftWireReq = {
    model: runtime.model,
    reasoningEffort: 'none' as const,
    schemaName: 'customer_service_draft_suggestion',
    system: DRAFT_ASSIST_SYSTEM_PROMPT,
    input: safeInput,
    outputSchema: DRAFT_ASSIST_OUTPUT_SCHEMA,
    maxOutputTokens: 2048,
  }
  const exactDraftWire = serializeStructuredWireBody(runtime.protocol, wireSettings, draftWireReq)
  const worstDraftWire = serializeWorstCaseStructuredWireBody(draftWireReq)
  const longestDraftWire = exactDraftWire.length >= worstDraftWire.length ? exactDraftWire : worstDraftWire
  const draftEffectiveInputCap = computeEffectiveInputTokens({
    featureMaxInputTokens: CS_CONTEXT_BUDGET_DEFAULTS.maxInputTokens,
    contextWindowTokens: runtime.modelResolution.contextWindowTokens,
    maxInputTokens: runtime.modelResolution.maxInputTokens,
    reservedOutputTokens: 2048,
    safetyMarginTokens: CS_CONTEXT_BUDGET_DEFAULTS.safetyMarginTokens,
  })
  if (
    draftEffectiveInputCap <= 0
    || estimateConservativeTokens(longestDraftWire) > draftEffectiveInputCap
  ) {
    throw new HttpError(400, 'AI_CONTEXT_TOO_LARGE', '起草输入超出当前模型渠道上下文预算上限，请减少所选商品或提示后重试')
  }

  const inputHash = computeAiInputHash(safeInput)

  const { generationId, value } = await runCsFreeAiTask<NormalizedCsDraft>({
    feature: 'customer_service_draft',
    merchantId,
    actorUserId: ownerUserId,
    targetType: 'cs_config',
    targetId: merchantId,
    promptVersion: CS_DRAFT_PROMPT_VERSION,
    validatorVersion: CS_DRAFT_VALIDATOR_VERSION,
    inputHash,
    deadlineMs: config.ai.timeoutMs,
    callTimeoutMs: config.ai.timeoutMs,
    signal,
    authorizeInTx: async (tx, lockedRuntime) => {
      const [freshMerchant, freshBanned] = await Promise.all([
        tx.merchant.findUnique({
          where: { id: merchantId },
          select: { id: true, userId: true, status: true, customerServiceAiPilot: true },
        }),
        isAccountBanned(ownerUserId, tx),
      ])
      if (!freshMerchant || freshMerchant.userId !== ownerUserId) throw notFound('店铺不存在')
      if (freshBanned || freshMerchant.status !== 'active') throw forbidden('当前店铺状态不可使用 AI 起草')
      if (!isRolloutModeCoveringMerchant(lockedRuntime.customerServiceAiAudience, freshMerchant.customerServiceAiPilot)) {
        throw new HttpError(404, 'CS_FEATURE_DISABLED', '当前店铺暂未开放客服 AI 起草功能')
      }
      if (
        !aiCustomerServiceDraftReady(lockedRuntime)
        || lockedRuntime.version !== runtime.version
        || lockedRuntime.model !== runtime.model
        || lockedRuntime.protocol !== runtime.protocol
        || lockedRuntime.modelResolution.capabilityRevision !== runtime.modelResolution.capabilityRevision
        || lockedRuntime.modelResolution.contextWindowTokens !== runtime.modelResolution.contextWindowTokens
        || lockedRuntime.modelResolution.maxInputTokens !== runtime.modelResolution.maxInputTokens
        || lockedRuntime.modelResolution.maxOutputTokens !== runtime.modelResolution.maxOutputTokens
      ) {
        throw new HttpError(409, 'MODEL_CAPABILITY_UNAVAILABLE', 'AI 模型渠道能力在等待起草许可期间已变更，请重试')
      }
    },
    run: async (task) => {
      const raw = await task.generate({
        schemaName: 'customer_service_draft_suggestion',
        system: DRAFT_ASSIST_SYSTEM_PROMPT,
        input: safeInput,
        outputSchema: DRAFT_ASSIST_OUTPUT_SCHEMA,
        maxOutputTokens: 2048,
      })

      const parsed = saveMerchantCsDraftSchema.safeParse(raw)
      if (!parsed.success) {
        throw new HttpError(502, 'AI_OUTPUT_INVALID', 'AI 返回的草稿结构不符合校验要求，请重试或手动编辑')
      }

      // Clamp any hallucinated productId not in this merchant's allowed active list to null (shop-wide).
      const normalized: NormalizedCsDraft = {
        serviceOverview: normalizeNfcText(parsed.data.serviceOverview),
        serviceHoursText: normalizeOptionalNfcText(parsed.data.serviceHoursText),
        policyBoundary: normalizeNfcText(parsed.data.policyBoundary),
        handoffRule: normalizeNfcText(parsed.data.handoffRule),
        faqItems: parsed.data.faqItems.map((item) =>
          normalizeFaqDraftItem({
            ...item,
            productId: item.productId !== null && allowedProductIds.has(item.productId) ? item.productId : null,
          }),
        ),
      }

      // Run identical safety + blanket-no-refund pre-check on suggested draft before returning.
      try {
        assertDraftPassesSensitivePrecheck(normalized)
      } catch {
        throw new HttpError(502, 'AI_OUTPUT_INVALID', 'AI 建议内容未通过安全与合规校验，请重试或手动编辑')
      }

      return { value: normalized, stopReason: 'completed' }
    },
  })

  return {
    generationId,
    promptVersion: CS_DRAFT_PROMPT_VERSION,
    validatorVersion: CS_DRAFT_VALIDATOR_VERSION,
    suggestion: value,
    requiresManualReview: true,
  }
}
