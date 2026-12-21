// add-paid-customer-service-v1 (M3b / SPEC-07 / P0-04 / P1-06):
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

import { prisma } from '../../lib/prisma.js'
import {
  normalizeOutboundSecretForMatch,
  scanUntruncatedOutboundTexts,
  type CsOutboundRejectionKind,
  type OutboundGateVerdict,
} from './outboundScanner.js'

export {
  scanUntruncatedOutboundTexts,
  type CsOutboundRejectionKind,
  type OutboundGateVerdict,
}

/**
 * Extract non-trivial literal secret fragments from `DeliveryRecord` content/structuredContent
 * and `Order.purchaseFormAnswers` strictly in-memory for exact substring fingerprinting.
 */
function collectStringLeaves(value: unknown, minLen: number, out: Set<string>, depth = 0): void {
  if (depth > 8 || value == null) return
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed.length >= minLen) out.add(trimmed)
    // Also split multiline card deliveries so pasting one line/code of a multi-line delivery hits!
    for (const line of trimmed.split(/[\r\n]+/)) {
      const part = line.trim()
      if (part.length >= minLen) out.add(part)
      // Also capture whitespace/colon-delimited credential tokens >= 8 chars.
      for (const tok of part.split(/[\s:：=,;|]+/)) {
        const cleanTok = tok.trim()
        if (cleanTok.length >= 8) out.add(cleanTok)
      }
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStringLeaves(item, minLen, out, depth + 1)
    return
  }
  if (typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) {
      collectStringLeaves(v, minLen, out, depth + 1)
    }
  }
}

async function loadAfterSalesSecretFingerprints(params: {
  orderId: number | null
  buyerUserId: number
}): Promise<string[]> {
  const rawTokens = new Set<string>()

  const buyer = await prisma.user.findUnique({
    where: { id: params.buyerUserId },
    select: { email: true },
  })
  if (buyer?.email && buyer.email.trim().length >= 5) {
    rawTokens.add(buyer.email.trim())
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
      collectStringLeaves(order.purchaseFormAnswers, 4, rawTokens)
    }
    for (const rec of deliveries) {
      if (rec.content) collectStringLeaves(rec.content, 6, rawTokens)
      if (rec.structuredContent) collectStringLeaves(rec.structuredContent, 6, rawTokens)
    }
  }

  const normalized: string[] = []
  for (const token of rawTokens) {
    const norm = normalizeOutboundSecretForMatch(token)
    if (norm.length >= 4) normalized.push(norm)
  }
  return normalized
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
  const secretLiterals = await loadAfterSalesSecretFingerprints({
    orderId: params.channel === 'after_sales' ? params.orderId : null,
    buyerUserId: params.buyerUserId,
  })
  return scanUntruncatedOutboundTexts({
    texts: params.untruncatedTexts,
    secretLiterals,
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
  const secretLiterals = await loadAfterSalesSecretFingerprints({
    orderId: params.channel === 'after_sales' ? params.orderId : null,
    buyerUserId: params.buyerUserId,
  })
  const verdict = scanUntruncatedOutboundTexts({
    texts: [params.serializedWireBody],
    secretLiterals,
  })
  if (!verdict.allowed) {
    return { allowed: false, rejectionKind: 'sensitive_final_payload' }
  }
  return { allowed: true }
}
