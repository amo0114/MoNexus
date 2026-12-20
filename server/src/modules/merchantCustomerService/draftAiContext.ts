// add-paid-customer-service-v1 (M2b): AI-safe input projection for free AI draft
// assist (`customer_service_draft`). Named `*AiContext.ts` per ai-foundation.md:107
// so `markAiSafe` is restricted exclusively to audited projection files.

import { scanCsTextSafety } from '../../lib/ai/csPolicyCore.js'
import { markAiSafe, type AiSafe } from '../../lib/ai/safe.js'

export const CS_DRAFT_PROMPT_VERSION = 'cs-draft-prompt-v1'
export const CS_DRAFT_VALIDATOR_VERSION = 'cs-draft-validator-v1'

export const DRAFT_CONTEXT_LIMITS = {
  shopNameMaxChars: 80,
  shopDescMaxChars: 300,
  productNameMaxChars: 80,
  productSummaryMaxChars: 240,
  hintMaxChars: 300,
  maxProducts: 10,
} as const

export interface DraftAssistProductSource {
  id: number
  name: string
  categoryName?: string | null
  description?: string | null
  templateKey?: string | null
}

export interface DraftAssistSource {
  shopName: string
  shopDescription?: string | null
  templateKey: 'general' | 'digital_code' | 'subscription' | 'manual_service'
  merchantHint?: string | null
  products: readonly DraftAssistProductSource[]
}

export interface DraftAssistAiPayload {
  templateKey: 'general' | 'digital_code' | 'subscription' | 'manual_service'
  shop: {
    shopName: string
    description: string | null
  }
  products: Array<{
    id: number
    name: string
    category: string | null
    summary: string | null
    templateKey: string | null
  }>
  merchantHint: string | null
  truncated: boolean
}

function sanitizeOptionalText(raw: string | null | undefined, maxChars: number): { value: string | null; truncated: boolean } {
  if (raw == null) return { value: null, truncated: false }
  const cleaned = raw.normalize('NFC').replace(/\s+/g, ' ').trim()
  if (!cleaned) return { value: null, truncated: false }
  const safety = scanCsTextSafety(cleaned, { checkPhone: true })
  if (!safety.allowed) {
    // Strip untrusted sensitive field rather than forwarding credentials/PII to the model.
    return { value: null, truncated: false }
  }
  if (cleaned.length <= maxChars) return { value: cleaned, truncated: false }
  return { value: cleaned.slice(0, maxChars), truncated: true }
}

function sanitizeRequiredText(raw: string, maxChars: number, fallback: string): { value: string; truncated: boolean } {
  const res = sanitizeOptionalText(raw, maxChars)
  return { value: res.value ?? fallback, truncated: res.truncated }
}

/**
 * Construct an explicit allowlist `AiSafe<DraftAssistAiPayload>` from public shop
 * & active product metadata. Never accepts raw Prisma entities, secrets, inventory,
 * delivery records, or wallet balances.
 */
export function buildDraftAssistAiContext(source: DraftAssistSource): AiSafe<DraftAssistAiPayload> {
  let truncated = false

  const shopName = sanitizeRequiredText(source.shopName, DRAFT_CONTEXT_LIMITS.shopNameMaxChars, '店铺')
  const shopDesc = sanitizeOptionalText(source.shopDescription, DRAFT_CONTEXT_LIMITS.shopDescMaxChars)
  const hint = sanitizeOptionalText(source.merchantHint, DRAFT_CONTEXT_LIMITS.hintMaxChars)
  if (shopName.truncated || shopDesc.truncated || hint.truncated) truncated = true

  const selectedProducts = source.products.slice(0, DRAFT_CONTEXT_LIMITS.maxProducts)
  if (source.products.length > DRAFT_CONTEXT_LIMITS.maxProducts) truncated = true

  const products = selectedProducts.map((p) => {
    const name = sanitizeRequiredText(p.name, DRAFT_CONTEXT_LIMITS.productNameMaxChars, `商品#${p.id}`)
    const category = sanitizeOptionalText(p.categoryName, 40)
    const summary = sanitizeOptionalText(p.description, DRAFT_CONTEXT_LIMITS.productSummaryMaxChars)
    const templateKey = sanitizeOptionalText(p.templateKey, 40)
    if (name.truncated || category.truncated || summary.truncated || templateKey.truncated) truncated = true
    return {
      id: p.id,
      name: name.value,
      category: category.value,
      summary: summary.value,
      templateKey: templateKey.value,
    }
  })

  return markAiSafe({
    templateKey: source.templateKey,
    shop: {
      shopName: shopName.value,
      description: shopDesc.value,
    },
    products,
    merchantHint: hint.value,
    truncated,
  })
}
