// add-paid-customer-service-v1 (M3b / SPEC-07 / P0-01 / P0-04 / P1-06):
// Physically independent server-side outbound sensitive content gate (`outboundGate.ts`).
//
// Red lines:
// - Physically separated from `projectionAiContext.ts`: loads sensitive order secrets
//   (`DeliveryRecord`, `Order.purchaseFormAnswers`, buyer `User.email`) strictly in-memory
//   within this file and returns ONLY a boolean verdict `{ allowed, rejectionKind? }`.
// - Raw secrets NEVER escape this module into projections, prompts, logs, or Sentry.
// - Stage 1 ALWAYS scans FULL UNTRUNCATED texts BEFORE any length/budget truncation
//   (including trigger messages exceeding 2,000 chars!).
// - Stage 2 re-scans the final serialized wire JSON body after projection & budget pruning.
// - `P0-01`: Known order secrets (`exactSecrets`, incl. short delivery codes like `Z7Q4`
//   and short purchase form answers like `小明`) are NEVER dropped by generic length thresholds;
//   only auxiliary token splits from long text (`derivedFragments`) apply a `>= 6` char threshold.

import { parseStoredStructuredContent } from '../../lib/deliveryFields.js'
import { prisma } from '../../lib/prisma.js'
import {
  scanUntruncatedOutboundTexts,
  type CsOutboundRejectionKind,
  type OutboundGateVerdict,
} from './outboundScanner.js'

export {
  scanUntruncatedOutboundTexts,
  type CsOutboundRejectionKind,
  type OutboundGateVerdict,
}

interface LoadedSecretFingerprints {
  exactSecrets: string[]
  derivedFragments: string[]
}

const DERIVED_FRAGMENT_MIN_LEN = 6

function collectTextSecrets(
  rawText: string,
  exactOut: Set<string>,
  derivedOut: Set<string>,
  options: { extractLabelValue?: boolean } = {},
): void {
  const trimmed = rawText.trim()
  if (!trimmed) return
  exactOut.add(trimmed)

  for (const line of trimmed.split(/[\r\n]+/)) {
    const part = line.trim()
    if (!part) continue
    exactOut.add(part)

    // Structured canonical delivery text formats lines as `标签: 值` or `标签：值`.
    // Extract the right-hand value as an exact secret so short field values (e.g. `Z7Q4`)
    // are ALWAYS caught even when the buyer pastes only the value without the label.
    if (options.extractLabelValue) {
      const colonIdx = part.search(/[:：]/)
      if (colonIdx > 0) {
        const rhs = part.slice(colonIdx + 1).trim()
        if (rhs) exactOut.add(rhs)
      }
    }

    // Auxiliary token fragments from longer multi-token lines (min length 6).
    for (const tok of part.split(/[\s:：=,;|]+/)) {
      const cleanTok = tok.trim()
      if (cleanTok.length >= DERIVED_FRAGMENT_MIN_LEN) {
        derivedOut.add(cleanTok)
      }
    }
  }
}

/**
 * Recursively extract exact secret string leaves (min length 1) and derived token
 * fragments (`>= 6` chars) from `Order.purchaseFormAnswers` or fallback JSON shapes.
 */
function collectJsonSecretLeaves(
  value: unknown,
  exactOut: Set<string>,
  derivedOut: Set<string>,
  depth = 0,
): void {
  if (depth > 8 || value == null) return
  if (typeof value === 'string') {
    collectTextSecrets(value, exactOut, derivedOut)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectJsonSecretLeaves(item, exactOut, derivedOut, depth + 1)
    return
  }
  if (typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) {
      collectJsonSecretLeaves(v, exactOut, derivedOut, depth + 1)
    }
  }
}

async function loadAfterSalesSecretFingerprints(params: {
  orderId: number | null
  buyerUserId: number
}): Promise<LoadedSecretFingerprints> {
  const exactOut = new Set<string>()
  const derivedOut = new Set<string>()

  const buyer = await prisma.user.findUnique({
    where: { id: params.buyerUserId },
    select: { email: true },
  })
  if (buyer?.email && buyer.email.trim().length > 0) {
    exactOut.add(buyer.email.trim())
  }

  if (params.orderId != null) {
    const [order, deliveries] = await Promise.all([
      prisma.order.findUnique({
        where: { id: params.orderId },
        select: { purchaseFormAnswers: true },
      }),
      prisma.deliveryRecord.findMany({
        where: { orderId: params.orderId },
        select: { content: true, structuredContent: true },
      }),
    ])
    if (order?.purchaseFormAnswers) {
      collectJsonSecretLeaves(order.purchaseFormAnswers, exactOut, derivedOut)
    }
    for (const rec of deliveries) {
      if (rec.content) {
        collectTextSecrets(rec.content, exactOut, derivedOut, { extractLabelValue: true })
      }
      if (rec.structuredContent) {
        // Prefer structured `values` leaves so template metadata (`fields[].label`/`key`)
        // does not collide with benign FAQ terms while EVERY actual field value (even 1–4 chars)
        // enters `exactSecrets`.
        const parsed = parseStoredStructuredContent(rec.structuredContent)
        if (parsed) {
          for (const val of Object.values(parsed.values)) {
            collectTextSecrets(val, exactOut, derivedOut)
          }
        } else if (
          typeof rec.structuredContent === 'object'
          && !Array.isArray(rec.structuredContent)
          && 'values' in (rec.structuredContent as Record<string, unknown>)
          && typeof (rec.structuredContent as Record<string, unknown>).values === 'object'
          && (rec.structuredContent as Record<string, unknown>).values !== null
        ) {
          collectJsonSecretLeaves(
            (rec.structuredContent as Record<string, unknown>).values,
            exactOut,
            derivedOut,
          )
        } else {
          collectJsonSecretLeaves(rec.structuredContent, exactOut, derivedOut)
        }
      }
    }
  }

  return {
    exactSecrets: [...exactOut],
    derivedFragments: [...derivedOut],
  }
}

/**
 * Stage 1 (DB-backed): scans FULL UNTRUNCATED texts (trigger, candidate history,
 * product/shop metadata, published knowledge) BEFORE any truncation, loading
 * after-sales `DeliveryRecord` / `purchaseFormAnswers` / buyer email strictly in-memory.
 */
export async function runOutboundGateStage1(params: {
  channel: 'pre_sales' | 'after_sales'
  orderId: number | null
  buyerUserId: number
  untruncatedTexts: readonly string[]
}): Promise<OutboundGateVerdict> {
  const secrets = await loadAfterSalesSecretFingerprints({
    orderId: params.channel === 'after_sales' ? params.orderId : null,
    buyerUserId: params.buyerUserId,
  })
  return scanUntruncatedOutboundTexts({
    texts: params.untruncatedTexts,
    exactSecrets: secrets.exactSecrets,
    derivedFragments: secrets.derivedFragments,
  })
}

/**
 * Stage 2: re-scan the final serialized wire JSON body after projection & budget pruning
 * to ensure no sensitive credential/email/phone/secret sentinel ever leaves the process.
 */
export async function runOutboundGateStage2(params: {
  channel: 'pre_sales' | 'after_sales'
  orderId: number | null
  buyerUserId: number
  serializedWireBody: string
}): Promise<OutboundGateVerdict> {
  const secrets = await loadAfterSalesSecretFingerprints({
    orderId: params.channel === 'after_sales' ? params.orderId : null,
    buyerUserId: params.buyerUserId,
  })
  const verdict = scanUntruncatedOutboundTexts({
    texts: [params.serializedWireBody],
    exactSecrets: secrets.exactSecrets,
    derivedFragments: secrets.derivedFragments,
    isSerializedWirePayload: true,
  })
  if (!verdict.allowed) {
    return { allowed: false, rejectionKind: 'sensitive_final_payload' }
  }
  return { allowed: true }
}
