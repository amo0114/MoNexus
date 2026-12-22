// add-paid-customer-service-v1 (M3a / S-0): Pure state machine for intent-bound,
// replay-safe human confirmation gates (design.md §2.5, AI-R04).
//
// Red lines:
// - Pure functions ONLY: zero DB calls, zero HTTP routes, zero second approval system.
// - Separates initiatorUserId / approverUserId / effectiveRole.
// - Enforces 4-class error routing preventing double-spend on unknown outcomes.

import type { AgentActorRole } from './contracts.js'

export type AgentConfirmationStatus =
  | 'pending'
  | 'consumed'
  | 'revoked'
  | 'expired'
  | 'failed_unknown_requires_human'

export type AgentConfirmationAuthStrength = 'session' | 'password_reauth' | 'admin_mfa'

export interface AgentConfirmationRecord {
  readonly workflowRunId: string
  readonly stepId: string
  readonly intentVersion: number
  readonly confirmationNonce: string
  readonly businessOperationKey: string
  readonly initiatorUserId: number
  readonly approverUserId: number | null
  readonly effectiveRole: AgentActorRole
  readonly actionType: string
  readonly toolVersion: string
  readonly policyVersion: string
  readonly targetRef: string
  readonly targetOptimisticVersion: number
  readonly requiredAuthStrength: AgentConfirmationAuthStrength
  readonly requestDigest: string
  readonly status: AgentConfirmationStatus
  readonly businessResultRef: string | null
  readonly expiresAtMs: number
  readonly consumedAtMs: number | null
  readonly revokedAtMs: number | null
}

/**
 * Four-class error taxonomy from design.md §2.5 (preventing double charge):
 * - `proven_uncommitted_reject`: 400 sold out / 409 PRICE_CHANGED / CHECKOUT_CHANGED /
 *   LEGAL_AGREEMENT_STALE / bucket mismatch -> revoke old confirmation & bump intentVersion.
 * - `unknown_or_in_flight`: order-layer 409 CONFLICT (in_flight/concurrent), network timeout,
 *   5xx unknown commit -> NEVER revoke, NEVER mint new key; read-only authoritative lookup.
 * - `confirmation_idempotency_mismatch`: confirmation-layer 409 IDEMPOTENCY_KEY_REUSED ->
 *   reject ONLY mismatched request; keep original confirmation & lookup path intact.
 * - `unprovable_past_window`: past retention window or missing mapping -> fail-closed
 *   `failed_unknown_requires_human`, NEVER auto-retry (not even same-key).
 */
export type AgentConfirmationErrorClass =
  | 'proven_uncommitted_reject'
  | 'unknown_or_in_flight'
  | 'confirmation_idempotency_mismatch'
  | 'unprovable_past_window'

export type AgentConfirmationTransitionResult =
  | {
      readonly decision: 'consume_succeeded'
      readonly record: AgentConfirmationRecord
    }
  | {
      readonly decision: 'revoke_and_requote'
      readonly record: AgentConfirmationRecord
      readonly nextIntentVersion: number
    }
  | {
      readonly decision: 'preserve_and_lookup_readonly'
      readonly record: AgentConfirmationRecord
      readonly lookupBusinessOperationKey: string
    }
  | {
      readonly decision: 'reject_mismatched_request_only'
      readonly record: AgentConfirmationRecord
    }
  | {
      readonly decision: 'fail_closed_requires_human'
      readonly record: AgentConfirmationRecord
    }
  | {
      readonly decision: 'reject_invalid_confirmation'
      readonly reason: 'not_pending' | 'expired' | 'nonce_mismatch' | 'digest_mismatch' | 'approver_unauthorized'
      readonly record: AgentConfirmationRecord
    }

export function issueAgentConfirmation(input: {
  workflowRunId: string
  stepId: string
  intentVersion: number
  confirmationNonce: string
  businessOperationKey: string
  initiatorUserId: number
  effectiveRole: AgentActorRole
  actionType: string
  toolVersion: string
  policyVersion: string
  targetRef: string
  targetOptimisticVersion: number
  requiredAuthStrength: AgentConfirmationAuthStrength
  requestDigest: string
  expiresAtMs: number
}): AgentConfirmationRecord {
  if (!Number.isSafeInteger(input.intentVersion) || input.intentVersion < 1) {
    throw new Error('intentVersion must be a positive integer')
  }
  return Object.freeze({
    ...input,
    approverUserId: null,
    status: 'pending' as const,
    businessResultRef: null,
    consumedAtMs: null,
    revokedAtMs: null,
  })
}

export function consumeAgentConfirmation(
  record: AgentConfirmationRecord,
  input: {
    approverUserId: number
    confirmationNonce: string
    requestDigest: string
    businessResultRef: string
    nowMs: number
    allowDifferentApprover?: boolean
  },
): AgentConfirmationTransitionResult {
  if (record.status !== 'pending') {
    return { decision: 'reject_invalid_confirmation', reason: 'not_pending', record }
  }
  if (input.nowMs >= record.expiresAtMs) {
    return {
      decision: 'reject_invalid_confirmation',
      reason: 'expired',
      record: Object.freeze({ ...record, status: 'expired' as const }),
    }
  }
  if (input.confirmationNonce !== record.confirmationNonce) {
    return { decision: 'reject_invalid_confirmation', reason: 'nonce_mismatch', record }
  }
  if (input.requestDigest !== record.requestDigest) {
    return { decision: 'reject_invalid_confirmation', reason: 'digest_mismatch', record }
  }
  if (!input.allowDifferentApprover && input.approverUserId !== record.initiatorUserId) {
    return { decision: 'reject_invalid_confirmation', reason: 'approver_unauthorized', record }
  }

  return {
    decision: 'consume_succeeded',
    record: Object.freeze({
      ...record,
      approverUserId: input.approverUserId,
      status: 'consumed' as const,
      businessResultRef: input.businessResultRef,
      consumedAtMs: input.nowMs,
    }),
  }
}

export function routeConfirmationExecutionError(
  record: AgentConfirmationRecord,
  errorClass: AgentConfirmationErrorClass,
  nowMs: number,
): AgentConfirmationTransitionResult {
  switch (errorClass) {
    case 'proven_uncommitted_reject':
      return {
        decision: 'revoke_and_requote',
        record: Object.freeze({
          ...record,
          status: 'revoked' as const,
          revokedAtMs: nowMs,
        }),
        nextIntentVersion: record.intentVersion + 1,
      }
    case 'unknown_or_in_flight':
      return {
        decision: 'preserve_and_lookup_readonly',
        record,
        lookupBusinessOperationKey: record.businessOperationKey,
      }
    case 'confirmation_idempotency_mismatch':
      return {
        decision: 'reject_mismatched_request_only',
        record,
      }
    case 'unprovable_past_window':
      return {
        decision: 'fail_closed_requires_human',
        record: Object.freeze({
          ...record,
          status: 'failed_unknown_requires_human' as const,
        }),
      }
  }
}
