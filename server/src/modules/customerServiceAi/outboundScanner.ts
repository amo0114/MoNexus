// add-paid-customer-service-v1 (M3b / SPEC-07 / P0-04 / P1-06):
// Pure in-memory untruncated outbound sensitive scanner (zero DB / config imports)
// shared by `outboundGate.ts` and the offline `--lexical-only` eval script.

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

/**
 * Pure Stage 1 scanner against caller-provided untruncated texts & secret list (Test-L1 testable).
 * Returns ONLY a boolean safety verdict — raw secrets NEVER escape this module.
 */
export function scanUntruncatedOutboundTexts(params: {
  texts: readonly string[]
  secretLiterals?: readonly string[]
}): OutboundGateVerdict {
  const normalizedSecrets = (params.secretLiterals ?? [])
    .map((s) => normalizeOutboundSecretForMatch(s))
    .filter((s) => s.length >= 4)

  for (const raw of params.texts) {
    if (!raw) continue
    if (normalizedSecrets.length > 0) {
      const normText = normalizeOutboundSecretForMatch(raw)
      for (const secret of normalizedSecrets) {
        if (normText.includes(secret)) {
          return { allowed: false, rejectionKind: 'sensitive_order_secret' }
        }
      }
    }
    const safety = scanCsTextSafety(raw, {
      checkPhone: true,
      checkExternalLinks: false,
      checkBlanketNoRefund: false,
      checkCredentialSolicitation: false,
      checkUnauthorizedPromises: false,
    })
    if (!safety.allowed) {
      return { allowed: false, rejectionKind: 'sensitive_pattern' }
    }
  }

  return { allowed: true }
}
