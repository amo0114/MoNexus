// add-paid-customer-service-v1 (M3a / S-0): Zero-plaintext tool call audit port
// strictly separated from Test-L2 / Test-L2.5 synthetic/sanitized replay (design.md §2.5).

import { AgentPolicyViolationError } from './contracts.js'

const SAFE_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/
const SHA256_HEX_RE = /^[0-9a-f]{64}$/

export interface AgentToolCallAuditRecord {
  readonly runId: string
  readonly toolName: string
  readonly toolVersion: string
  readonly stepIndex: number
  readonly logicalCallId: string
  readonly attempt: number
  readonly confirmationRef: string | null
  readonly outcomeCode: string
  readonly latencyMs: number
  readonly controlledHmacDigest: string
  readonly businessResultRef: string | null
}

const ALLOWED_AUDIT_KEYS = new Set<string>([
  'runId',
  'toolName',
  'toolVersion',
  'stepIndex',
  'logicalCallId',
  'attempt',
  'confirmationRef',
  'outcomeCode',
  'latencyMs',
  'controlledHmacDigest',
  'businessResultRef',
])

/** Enforce strict zero-plaintext schema on tool-call audit metadata (AI-R20). */
export function assertZeroPlaintextAuditRecord(raw: unknown): asserts raw is AgentToolCallAuditRecord {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AgentPolicyViolationError('AGENT_AUDIT_PLAINTEXT_FORBIDDEN', 'Audit record must be a plain object')
  }
  const rec = raw as Record<string, unknown>
  for (const key of Object.keys(rec)) {
    if (!ALLOWED_AUDIT_KEYS.has(key)) {
      throw new AgentPolicyViolationError(
        'AGENT_AUDIT_PLAINTEXT_FORBIDDEN',
        `Unexpected field "${key}" is forbidden in zero-plaintext AgentToolCallAuditRecord`,
      )
    }
  }
  const stringFields = ['runId', 'toolName', 'toolVersion', 'logicalCallId', 'outcomeCode'] as const
  for (const field of stringFields) {
    const val = rec[field]
    if (typeof val !== 'string' || !SAFE_CODE_RE.test(val)) {
      throw new AgentPolicyViolationError(
        'AGENT_AUDIT_PLAINTEXT_FORBIDDEN',
        `Audit field "${field}" must be a bounded opaque identifier`,
      )
    }
  }
  if (typeof rec.controlledHmacDigest !== 'string' || !SHA256_HEX_RE.test(rec.controlledHmacDigest)) {
    throw new AgentPolicyViolationError(
      'AGENT_AUDIT_PLAINTEXT_FORBIDDEN',
      'Audit field "controlledHmacDigest" must be a 64-char lowercase hex HMAC digest',
    )
  }
  for (const opt of ['confirmationRef', 'businessResultRef'] as const) {
    const val = rec[opt]
    if (val !== null && (typeof val !== 'string' || !SAFE_CODE_RE.test(val))) {
      throw new AgentPolicyViolationError(
        'AGENT_AUDIT_PLAINTEXT_FORBIDDEN',
        `Optional audit field "${opt}" must be null or a bounded opaque identifier`,
      )
    }
  }
  for (const num of ['stepIndex', 'attempt', 'latencyMs'] as const) {
    const val = rec[num]
    if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 0) {
      throw new AgentPolicyViolationError(
        'AGENT_AUDIT_PLAINTEXT_FORBIDDEN',
        `Audit field "${num}" must be a non-negative integer`,
      )
    }
  }
}

export interface AgentToolCallAuditPort {
  record(entry: AgentToolCallAuditRecord): Promise<void>
}
