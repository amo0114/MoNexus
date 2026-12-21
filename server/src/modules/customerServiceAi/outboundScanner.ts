// add-paid-customer-service-v1 (M3b / SPEC-07 / P0-01 / P0-R2-01 / P0-04 / P1-06):
// Pure in-memory untruncated outbound sensitive scanner (zero DB / config imports)
// shared by `outboundGate.ts` and the offline `--lexical-only` eval script.
//
// Red lines (`P0-01` & `P0-R2-01`):
// - Known order secrets (`exactSecrets`: full `DeliveryRecord.content`, every non-empty
//   line, `标签:值` RHS, `structuredContent.values` leaves, `Order.purchaseFormAnswers`
//   leaves, buyer email) are NEVER dropped by a 4/6-char length threshold.
// - Derived token splits from longer lines (`derivedFragments`) keep a `>= 6` char
//   threshold so labels/stop-words don't explode false positives.
// - Stage 2 (`isSerializedWirePayload: true`) ALWAYS recursively decodes nested JSON
//   string leaves AND scans BOTH raw serialized wire text AND every decoded leaf against
//   ALL `exactSecrets` (multi-char & 1-char), `derivedFragments`, and `scanCsTextSafety`,
//   so JSON-escaped quotes/backslashes (e.g. `Q"7K`, `Q\7K`) NEVER bypass Stage 2!
// - Short exact secret collisions fail CLOSED (handoff to human, zero outbound call).

import { scanCsTextSafety } from '../../lib/ai/csPolicyCore.js'

export type CsOutboundRejectionKind =
  | 'sensitive_order_secret'
  | 'sensitive_pattern'
  | 'sensitive_final_payload'

export interface OutboundGateVerdict {
  readonly allowed: boolean
  readonly rejectionKind?: CsOutboundRejectionKind
}

export function normalizeOutboundSecretForMatch(raw: string): string {
  return raw.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isAsciiAlnum(ch: string): boolean {
  return /^[a-z0-9]$/.test(ch)
}

function matchesSingleCharExactSecret(rawText: string, singleCharSecret: string): boolean {
  const nfkcLower = rawText.normalize('NFKC').toLowerCase()
  if (!isAsciiAlnum(singleCharSecret)) {
    // Non-ASCII / CJK 1-char secret (e.g. single CJK char form answer): conservative substring match.
    return normalizeOutboundSecretForMatch(rawText).includes(singleCharSecret)
  }
  // ASCII single char: match standalone token boundary so JSON syntax chars don't false-hit inside words,
  // while `"我的卡密是 7"` or `"7"` ALWAYS hits.
  const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(singleCharSecret)}(?:$|[^a-z0-9])`)
  return re.test(nfkcLower)
}

/**
 * Recursively collect ALL decoded string leaf values from a serialized JSON wire payload
 * (including nested JSON-encoded `input` strings) so secrets containing JSON-escaped characters
 * (`"`, `\`, `\n`, `\uXXXX`) are matched in their unescaped canonical form (`P0-R2-01`).
 */
function collectJsonStringValues(raw: string, out: string[], depth = 0): void {
  if (depth > 6) {
    out.push(raw)
    return
  }
  const trimmed = raw.trim()
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      const walk = (node: unknown, walkDepth: number) => {
        if (walkDepth > 16 || node == null) return
        if (typeof node === 'string') {
          collectJsonStringValues(node, out, depth + 1)
          return
        }
        if (Array.isArray(node)) {
          for (const item of node) walk(item, walkDepth + 1)
          return
        }
        if (typeof node === 'object') {
          for (const v of Object.values(node as Record<string, unknown>)) {
            walk(v, walkDepth + 1)
          }
        }
      }
      walk(parsed, 0)
      return
    } catch {
      // Fall through and scan raw text conservatively.
    }
  }
  out.push(raw)
}

/**
 * Pure Stage 1 / Stage 2 scanner against caller-provided untruncated texts & secrets (Test-L1 testable).
 * Returns ONLY a boolean safety verdict — raw secrets NEVER escape this module.
 */
export function scanUntruncatedOutboundTexts(params: {
  texts: readonly string[]
  /**
   * Exact known order secrets (delivery code, form answers, email).
   * NEVER filtered out by a 4/6-char length threshold (`P0-01`).
   */
  exactSecrets?: readonly string[]
  /** Auxiliary token fragments split from long multi-token delivery text (`>= 6` chars). */
  derivedFragments?: readonly string[]
  /** Legacy alias treated strictly as `exactSecrets` so direct callers never drop short secrets. */
  secretLiterals?: readonly string[]
  /** True when scanning serialized wire JSON body in Stage 2. */
  isSerializedWirePayload?: boolean
}): OutboundGateVerdict {
  const exactMultiChar: string[] = []
  const exactSingleChar: string[] = []
  const exactSeen = new Set<string>()

  const registerExact = (raw: string) => {
    const norm = normalizeOutboundSecretForMatch(raw)
    if (norm.length === 0 || exactSeen.has(norm)) return
    exactSeen.add(norm)
    if (norm.length === 1) exactSingleChar.push(norm)
    else exactMultiChar.push(norm)
  }

  for (const s of params.exactSecrets ?? []) registerExact(s)
  for (const s of params.secretLiterals ?? []) registerExact(s)

  const derivedMultiChar: string[] = []
  const derivedSeen = new Set<string>()
  for (const raw of params.derivedFragments ?? []) {
    const norm = normalizeOutboundSecretForMatch(raw)
    if (norm.length >= 6 && !exactSeen.has(norm) && !derivedSeen.has(norm)) {
      derivedSeen.add(norm)
      derivedMultiChar.push(norm)
    }
  }

  const checkMultiCharSecretsAndPatterns = (text: string): OutboundGateVerdict | null => {
    if (!text) return null
    if (exactMultiChar.length > 0 || derivedMultiChar.length > 0) {
      const normText = normalizeOutboundSecretForMatch(text)
      for (const secret of exactMultiChar) {
        if (normText.includes(secret)) {
          return { allowed: false, rejectionKind: 'sensitive_order_secret' }
        }
      }
      for (const frag of derivedMultiChar) {
        if (normText.includes(frag)) {
          return { allowed: false, rejectionKind: 'sensitive_order_secret' }
        }
      }
    }
    const safety = scanCsTextSafety(text, {
      checkPhone: true,
      checkExternalLinks: false,
      checkBlanketNoRefund: false,
      checkCredentialSolicitation: false,
      checkUnauthorizedPromises: false,
    })
    if (!safety.allowed) {
      return { allowed: false, rejectionKind: 'sensitive_pattern' }
    }
    return null
  }

  for (const raw of params.texts) {
    if (!raw) continue

    // Always scan raw text directly.
    const rawVerdict = checkMultiCharSecretsAndPatterns(raw)
    if (rawVerdict) return rawVerdict

    if (params.isSerializedWirePayload) {
      // P0-R2-01: Recursively decode ALL nested JSON string leaves and scan EVERY decoded leaf
      // against ALL multi-char exact secrets, derived fragments, single-char exact secrets,
      // and generic credential/PII patterns so JSON escaping (`\"`, `\\`) NEVER bypasses Stage 2!
      const decodedLeaves: string[] = []
      collectJsonStringValues(raw, decodedLeaves)
      for (const leaf of decodedLeaves) {
        const leafVerdict = checkMultiCharSecretsAndPatterns(leaf)
        if (leafVerdict) return leafVerdict
        for (const singleSecret of exactSingleChar) {
          if (matchesSingleCharExactSecret(leaf, singleSecret)) {
            return { allowed: false, rejectionKind: 'sensitive_order_secret' }
          }
        }
      }
    } else if (exactSingleChar.length > 0) {
      for (const singleSecret of exactSingleChar) {
        if (matchesSingleCharExactSecret(raw, singleSecret)) {
          return { allowed: false, rejectionKind: 'sensitive_order_secret' }
        }
      }
    }
  }

  return { allowed: true }
}
