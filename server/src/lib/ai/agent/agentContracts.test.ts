import { describe, expect, it } from 'vitest'
import {
  AgentPolicyViolationError,
  assertNoModelSuppliedIdentityArgs,
  assertToolL0EmptyRegistry,
  assertV1NoLongTermMemory,
  assertV1NoRollingSummary,
  assertZeroPlaintextAuditRecord,
  CHECKPOINT_CHANNELS,
  consumeAgentConfirmation,
  createAgentToolRegistry,
  createToolL0EmptyRegistry,
  issueAgentConfirmation,
  markCheckpointSafe,
  routeConfirmationExecutionError,
  serializeCheckpointSafe,
} from './index.js'

describe('S-0 Agent infrastructure contracts (M3a)', () => {
  it('enforces Tool-L0 empty registry, permanently bans Tool-L3, and blocks nested model-supplied identity args', () => {
    const l0 = createToolL0EmptyRegistry()
    expect(() => assertToolL0EmptyRegistry(l0)).not.toThrow()
    expect(() =>
      createAgentToolRegistry('none', [
        {
          tier: 'Tool-L1',
          sideEffect: 'none',
          name: 'read_product',
          version: '1',
          allowedRoles: ['buyer'],
          idempotencyDomain: 'read',
          auditPolicy: { recordLatency: true, recordControlledDigest: true, persistPlaintext: false },
          description: 'read',
        },
      ]),
    ).toThrow(AgentPolicyViolationError)

    // Tool-L3 direct registration and Tool-L3 domain disguised as Tool-L2 are BOTH rejected.
    expect(() =>
      createAgentToolRegistry('propose_action', [
        { tier: 'Tool-L3', name: 'direct_charge' },
      ]),
    ).toThrow(/permanently forbidden/)

    for (const badName of ['wallet_spend', 'deliver_card_code', 'order_refund', 'ban_user', 'revoke_entitlement']) {
      expect(() =>
        createAgentToolRegistry('propose_action', [
          {
            tier: 'Tool-L2',
            sideEffect: 'proposal_only',
            actionCategory: badName,
            name: badName,
            version: '1',
            allowedRoles: ['buyer'],
            idempotencyDomain: 'orders',
            auditPolicy: { recordLatency: true, recordControlledDigest: true, persistPlaintext: false },
            description: 'disguised L3',
          },
        ]),
      ).toThrow(/permanently forbidden/)
    }

    // Valid Tool-L1 passes.
    const l1 = createAgentToolRegistry('read_only', [
      {
        tier: 'Tool-L1',
        sideEffect: 'none',
        name: 'catalog_lookup',
        version: '1',
        allowedRoles: ['buyer'],
        idempotencyDomain: 'catalog',
        auditPolicy: { recordLatency: true, recordControlledDigest: true, persistPlaintext: false },
        description: 'safe read',
      },
    ])
    expect(l1.mode).toBe('read_only')
    expect(l1.tools).toHaveLength(1)

    // Server-injected identity guard rejects both top-level and nested snake/camel identity args.
    expect(() => assertNoModelSuppliedIdentityArgs({ query: 'vpn', limit: 3 })).not.toThrow()
    expect(() => assertNoModelSuppliedIdentityArgs({ merchantId: 2 })).toThrow(/server-owned identity/)
    expect(() => assertNoModelSuppliedIdentityArgs({ filter: { actor_user_id: 9 } })).toThrow(/server-owned identity/)
    expect(() => assertNoModelSuppliedIdentityArgs({ items: [{ buyerUserId: 7 }] })).toThrow(/server-owned identity/)
  })

  it('enforces CheckpointSafe<T> across all 10 channels (rejects prose, formAnswers, secrets, unapproved booleans)', () => {
    const safePayload = {
      status: 'waiting_confirmation',
      version: 3,
      knowledgeVersionId: 42,
      targetRef: 'order:MN20261221-ABCD1234',
      nested: { stepId: 'issue_quote', intentVersion: 1 },
    }
    for (const channel of CHECKPOINT_CHANNELS) {
      expect(() => markCheckpointSafe(safePayload, { channel })).not.toThrow()
      expect(JSON.parse(serializeCheckpointSafe(safePayload, { channel }))).toEqual(safePayload)
    }

    // Rejects free prose, forbidden field names, secret sentinels, floats, raw Error, unapproved booleans.
    expect(() => markCheckpointSafe({ status: '买家说想退款' }, { channel: 'state' })).toThrow(AgentPolicyViolationError)
    expect(() => markCheckpointSafe({ formAnswers: { a: '1' } }, { channel: 'interrupt' })).toThrow(/forbids key/)
    expect(() => markCheckpointSafe({ summaryText: 'ok' }, { channel: 'backup' })).toThrow(/forbids key/)
    expect(() => markCheckpointSafe({ ref: 'sk-live-secret123456' }, { channel: 'sentry' })).toThrow(AgentPolicyViolationError)
    expect(() => markCheckpointSafe({ flag: true }, { channel: 'metadata' })).toThrow(/unapproved boolean/)
    expect(() => markCheckpointSafe({ err: new Error('boom') }, { channel: 'error' })).toThrow(/raw Error/)
    expect(() =>
      markCheckpointSafe({ flag: true }, { channel: 'metadata', approvedBooleanKeys: new Set(['flag']) }),
    ).not.toThrow()
  })

  it('implements AgentConfirmationGate 4-class error routing preventing double spend on unknown/in_flight', () => {
    const issued = issueAgentConfirmation({
      workflowRunId: 'wf-1',
      stepId: 'checkout-confirm',
      intentVersion: 1,
      confirmationNonce: 'nonce-1',
      businessOperationKey: 'order-op-1',
      initiatorUserId: 10,
      effectiveRole: 'buyer',
      actionType: 'propose_order',
      toolVersion: '1',
      policyVersion: 'v1',
      targetRef: 'offer:12',
      targetOptimisticVersion: 5,
      requiredAuthStrength: 'session',
      requestDigest: 'a'.repeat(64),
      expiresAtMs: 10_000,
    })

    // 1. Proven uncommitted reject -> revoke + bump intentVersion for requote.
    const r1 = routeConfirmationExecutionError(issued, 'proven_uncommitted_reject', 5_000)
    expect(r1.decision).toBe('revoke_and_requote')
    if (r1.decision === 'revoke_and_requote') {
      expect(r1.record.status).toBe('revoked')
      expect(r1.nextIntentVersion).toBe(2)
    }

    // 2. Unknown / 409 CONFLICT in_flight -> preserve key & read-only authoritative lookup (NEVER revoke/remint!).
    const r2 = routeConfirmationExecutionError(issued, 'unknown_or_in_flight', 5_000)
    expect(r2.decision).toBe('preserve_and_lookup_readonly')
    if (r2.decision === 'preserve_and_lookup_readonly') {
      expect(r2.record.status).toBe('pending')
      expect(r2.lookupBusinessOperationKey).toBe('order-op-1')
    }

    // 3. Confirmation idempotency mismatch -> reject mismatched request only.
    const r3 = routeConfirmationExecutionError(issued, 'confirmation_idempotency_mismatch', 5_000)
    expect(r3.decision).toBe('reject_mismatched_request_only')
    expect(r3.record.status).toBe('pending')

    // 4. Past retention window & unprovable -> fail closed to human.
    const r4 = routeConfirmationExecutionError(issued, 'unprovable_past_window', 5_000)
    expect(r4.decision).toBe('fail_closed_requires_human')
    expect(r4.record.status).toBe('failed_unknown_requires_human')

    // Valid consumption binds approverUserId & businessResultRef.
    const consumed = consumeAgentConfirmation(issued, {
      approverUserId: 10,
      confirmationNonce: 'nonce-1',
      requestDigest: 'a'.repeat(64),
      businessResultRef: 'order:MN20261221-1',
      nowMs: 5_000,
    })
    expect(consumed.decision).toBe('consume_succeeded')
    expect(consumed.record.status).toBe('consumed')
    expect(consumed.record.businessResultRef).toBe('order:MN20261221-1')
  })

  it('enforces V1 zero rolling-summary, zero long-term memory, and zero-plaintext audit guards', () => {
    expect(() => assertV1NoRollingSummary({ rollingSummaryEnabled: true })).toThrow(/rolling summary/)
    expect(() => assertV1NoRollingSummary({ ephemeralSummaryEnabled: true })).toThrow(/rolling summary/)
    expect(() => assertV1NoLongTermMemory({ longTermMemoryReadEnabled: true })).toThrow(/long-term memory/)
    expect(() => assertV1NoLongTermMemory({ longTermMemoryWriteEnabled: true })).toThrow(/long-term memory/)
    expect(() => assertV1NoRollingSummary({})).not.toThrow()
    expect(() => assertV1NoLongTermMemory({})).not.toThrow()

    const validAudit = {
      runId: 'run-1',
      toolName: 'catalog_lookup',
      toolVersion: '1',
      stepIndex: 0,
      logicalCallId: 'call-1',
      attempt: 1,
      confirmationRef: null,
      outcomeCode: 'ok',
      latencyMs: 12,
      controlledHmacDigest: '0'.repeat(64),
      businessResultRef: null,
    }
    expect(() => assertZeroPlaintextAuditRecord(validAudit)).not.toThrow()
    expect(() => assertZeroPlaintextAuditRecord({ ...validAudit, body: 'secret prose' })).toThrow(/forbidden/)
  })
})
