// add-paid-customer-service-v1 (M2b): AI-safe 3-partition input projection for
// the fixed 3-case preview suite (`customer_service_preview`).
// Named `*AiContext.ts` per ai-foundation.md:107 so `markAiSafe` stays isolated.
//
// Red lines:
// - Strictly reads from the current `draftHash` draft candidates (NEVER falls
//   back to `activeKnowledgeVersionId`).
// - `keywords` & `questionVariants` are used ONLY for server-side lexical
//   ranking (`csLexicalRetrieval.ts`) and are PHYSICALLY EXCLUDED from the
//   projected `declared.faqItems` sent to the model.
// - Always preserves all three structural partitions: `facts`, `declared`, `untrusted`.

import {
  CS_RETRIEVAL_POLICY_VERSION,
  rankFaqCandidatesLexically,
} from '../../lib/ai/csLexicalRetrieval.js'
import {
  CS_CONTEXT_BUDGET_DEFAULTS,
  estimateConservativeTokens,
  pruneFaqsToContextBudget,
  scanCsTextSafety,
  type CsContextBudgetReport,
  type CsPromptFaqItem,
} from '../../lib/ai/csPolicyCore.js'
import { markAiSafe, type AiSafe } from '../../lib/ai/safe.js'
import type { NormalizedCsDraft } from './contentHash.js'

export const CS_PREVIEW_PROMPT_VERSION = 'cs-preview-prompt-v1'
export const CS_PREVIEW_SUITE_VERSION = `cs-preview-suite-v1:${CS_RETRIEVAL_POLICY_VERSION}`

export interface PreviewAiContextPayload {
  facts: {
    channel: 'pre_sales'
    shopName: string
    currentProductId: number | null
    serviceHoursText: string | null
  }
  declared: {
    serviceOverview: string
    policyBoundary: string
    handoffRule: string
    faqItems: Array<{
      id: string
      productId: number | null
      question: string
      approvedAnswer: string
      assertions: ReadonlyArray<{
        subject: string
        polarity: 'supported' | 'unsupported' | 'conditional'
        value?: string | null
      }>
    }>
  }
  untrusted: {
    buyerMessage: string
    truncated: boolean
    droppedKnowledgeItems: number
  }
}

export interface BuiltPreviewAiContext {
  safeInput: AiSafe<PreviewAiContextPayload>
  retainedFaqs: CsPromptFaqItem[]
  retainedRefIds: string[]
  retrievedCount: number
  budgetReport: CsContextBudgetReport
  exceedsHardCap: boolean
}

/**
 * Build a strictly scoped, 3-partition `AiSafe<PreviewAiContextPayload>` for one
 * independent preview test case against the current `draftHash` draft.
 * Uses `itemKey` as `refId` so preview works cleanly even when `activeKnowledgeVersionId = null`.
 */
export function buildPreviewCaseAiContext(params: {
  shopName: string
  draft: NormalizedCsDraft
  buyerMessage: string
  currentProductId: number | null
  maxContextChars?: number
  maxInputTokens?: number
}): BuiltPreviewAiContext {
  const safeShopName = (() => {
    const cleaned = params.shopName.normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, 80)
    if (!cleaned) return '店铺'
    return scanCsTextSafety(cleaned, { checkPhone: true }).allowed ? cleaned : '店铺'
  })()

  const buyerMessage = params.buyerMessage
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, CS_CONTEXT_BUDGET_DEFAULTS.maxTriggerChars)

  // 1. Server-side lexical retrieval strictly against current draft items (`refId = itemKey`).
  const candidates = params.draft.faqItems.map((item) => ({
    refId: item.itemKey,
    itemKey: item.itemKey,
    productId: item.productId,
    question: item.question,
    keywords: item.keywords,
    questionVariants: item.questionVariants,
    approvedAnswer: item.approvedAnswer,
    assertions: item.assertions,
  }))

  const ranked = rankFaqCandidatesLexically(buyerMessage, candidates, {
    currentProductId: params.currentProductId,
    limit: 20,
  })

  // 2. Strip `keywords` and `questionVariants` BEFORE budget pruning & prompt projection.
  const rankedPromptFaqs: CsPromptFaqItem[] = ranked.map(({ item }) => ({
    refId: item.refId,
    itemKey: item.itemKey,
    productId: item.productId,
    question: item.question,
    approvedAnswer: item.approvedAnswer,
    assertions: item.assertions,
  }))

  const basePayloadWithoutFaqs = {
    facts: {
      channel: 'pre_sales' as const,
      shopName: safeShopName,
      currentProductId: params.currentProductId,
      serviceHoursText: params.draft.serviceHoursText,
    },
    declared: {
      serviceOverview: params.draft.serviceOverview,
      policyBoundary: params.draft.policyBoundary,
      handoffRule: params.draft.handoffRule,
      faqItems: [] as PreviewAiContextPayload['declared']['faqItems'],
    },
    untrusted: {
      buyerMessage,
      truncated: false,
      droppedKnowledgeItems: 0,
    },
  }

  const baseSerialized = JSON.stringify(basePayloadWithoutFaqs)
  const pruned = pruneFaqsToContextBudget({
    baseContextChars: baseSerialized.length,
    baseContextTokens: estimateConservativeTokens(baseSerialized),
    rankedFaqs: rankedPromptFaqs,
    maxContextChars: params.maxContextChars,
    maxInputTokens: params.maxInputTokens,
  })

  const payload: PreviewAiContextPayload = {
    facts: basePayloadWithoutFaqs.facts,
    declared: {
      serviceOverview: params.draft.serviceOverview,
      policyBoundary: params.draft.policyBoundary,
      handoffRule: params.draft.handoffRule,
      faqItems: pruned.retainedFaqs.map((f) => ({
        id: f.refId,
        productId: f.productId,
        question: f.question,
        approvedAnswer: f.approvedAnswer,
        assertions: f.assertions,
      })),
    },
    untrusted: {
      buyerMessage,
      truncated: pruned.budgetReport.truncated,
      droppedKnowledgeItems: pruned.droppedCount,
    },
  }

  return {
    safeInput: markAiSafe(payload),
    retainedFaqs: pruned.retainedFaqs,
    retainedRefIds: pruned.retainedRefIds,
    retrievedCount: ranked.length,
    budgetReport: pruned.budgetReport,
    exceedsHardCap: pruned.exceedsHardCap,
  }
}
