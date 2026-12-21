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
  type AgentToolDualProjectionContract,
} from './index.js'

const VALID_DUAL_PROJECTION: AgentToolDualProjectionContract = {
  observationSchemaId: 'cs.tool.obs.v1',
  evidenceCardSchemaId: 'cs.tool.card.v1',
  stripsSecretFields: true,
}

describe('S-0 Agent infrastructure contracts (M3a / P1-10 / P1-11)', () => {
  it('enforces Tool-L0 empty registry, closed positive allowlists, mandatory dualProjection, bans Tool-L3 aliases (incl. refund_order), and blocks nested identity args', () => {
    const l0 = createToolL0EmptyRegistry()
    expect(() => assertToolL0EmptyRegistry(l0)).not.toThrow()
    expect(() =>
      createAgentToolRegistry('none', [
        {
          tier: 'Tool-L1',
          sideEffect: 'none',
          readDomain: 'catalog_public',
          name: 'read_product',
          version: '1',
          allowedRoles: ['buyer'],
          idempotencyDomain: 'read',
          auditPolicy: { recordLatency: true, recordControlledDigest: true, persistPlaintext: false },
          dualProjection: VALID_DUAL_PROJECTION,
          description: 'read',
        },
      ]),
    ).toThrow(AgentPolicyViolationError)

    // Tool-L3 direct registration rejected.
    expect(() =>
      createAgentToolRegistry('propose_action', [
        { tier: 'Tool-L3', name: 'direct_charge' },
      ]),
    ).toThrow(/permanently forbidden/)

    // P1-11: Tool-L3 aliases disguised as Tool-L2 (including Astra's exact `refund_order` bypass) are ALWAYS rejected.
    for (const badName of [
      'refund_order',
      'order_refund',
      'wallet_spend',
      'deliver_card_code',
      'ban_user',
      'revoke_entitlement',
      'direct_payout',
      'mutate_points',
    ]) {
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
            dualProjection: VALID_DUAL_PROJECTION,
            description: 'disguised L3',
          },
        ]),
      ).toThrow(AgentPolicyViolationError)
    }

    // P1-11: Unknown actionCategory even with benign tool name rejected by closed positive allowlist (default-deny).
    expect(() =>
      createAgentToolRegistry('propose_action', [
        {
          tier: 'Tool-L2',
          sideEffect: 'proposal_only',
          actionCategory: 'custom_unapproved_action',
          name: 'helper_action',
          version: '1',
          allowedRoles: ['buyer'],
          idempotencyDomain: 'orders',
          auditPolicy: { recordLatency: true, recordControlledDigest: true, persistPlaintext: false },
          dualProjection: VALID_DUAL_PROJECTION,
          description: 'unknown category',
        },
      ]),
    ).toThrow(/closed positive allowlist/)

    // P1-11: Unknown Tool-L1 readDomain rejected by closed positive allowlist.
    expect(() =>
      createAgentToolRegistry('read_only', [
        {
          tier: 'Tool-L1',
          sideEffect: 'none',
          readDomain: 'delivery_secrets',
          name: 'lookup_item',
          version: '1',
          allowedRoles: ['buyer'],
          idempotencyDomain: 'catalog',
          auditPolicy: { recordLatency: true, recordControlledDigest: true, persistPlaintext: false },
          dualProjection: VALID_DUAL_PROJECTION,
          description: 'unknown read domain',
        },
      ]),
    ).toThrow(/closed positive allowlist/)

    // P1-11: Missing or invalid dualProjection contract rejected.
    expect(() =>
      createAgentToolRegistry('read_only', [
        {
          tier: 'Tool-L1',
          sideEffect: 'none',
          readDomain: 'catalog_public',
          name: 'catalog_lookup',
          version: '1',
          allowedRoles: ['buyer'],
          idempotencyDomain: 'catalog',
          auditPolicy: { recordLatency: true, recordControlledDigest: true, persistPlaintext: false },
          description: 'missing dualProjection',
        } as never,
      ]),
    ).toThrow(/AgentToolDualProjectionContract/)

    // Valid Tool-L1 & Tool-L2 with closed allowlists + dualProjection pass.
    const l1 = createAgentToolRegistry('read_only', [
      {
        tier: 'Tool-L1',
        sideEffect: 'none',
        readDomain: 'catalog_public',
        name: 'catalog_lookup',
        version: '1',
        allowedRoles: ['buyer'],
        idempotencyDomain: 'catalog',
        auditPolicy: { recordLatency: true, recordControlledDigest: true, persistPlaintext: false },
        dualProjection: VALID_DUAL_PROJECTION,
        description: 'safe read',
      },
    ])
    expect(l1.mode).toBe('read_only')
    expect(l1.tools).toHaveLength(1)

    const mutableL2 = {
      tier: 'Tool-L2' as const,
      sideEffect: 'proposal_only' as const,
      actionCategory: 'draft_order_proposal' as const,
      name: 'propose_order_draft',
      version: '1',
      allowedRoles: ['buyer' as const],
      idempotencyDomain: 'orders',
      auditPolicy: { recordLatency: true, recordControlledDigest: true, persistPlaintext: false as const },
      dualProjection: { ...VALID_DUAL_PROJECTION },
      description: 'propose order',
    }
    const l2 = createAgentToolRegistry('propose_action', [mutableL2])
    expect(l2.mode).toBe('propose_action')
    expect(l2.tools).toHaveLength(1)

    // P2-R2-01: Mutating original caller object after registration MUST NOT mutate registered tool!
    ;(mutableL2 as unknown as Record<string, unknown>).tier = 'Tool-L3'
    ;(mutableL2 as unknown as Record<string, unknown>).name = 'refund_order'
    ;(mutableL2 as unknown as Record<string, unknown>).actionCategory = 'refund_order'
    ;(mutableL2.dualProjection as unknown as Record<string, unknown>).stripsSecretFields = false
    mutableL2.allowedRoles.push('admin' as never)
    expect(l2.tools[0].tier).toBe('Tool-L2')
    expect(l2.tools[0].name).toBe('propose_order_draft')
    expect(l2.tools[0].dualProjection.stripsSecretFields).toBe(true)
    expect(l2.tools[0].allowedRoles).toEqual(['buyer'])
    expect(Object.isFrozen(l2.tools[0])).toBe(true)
    expect(Object.isFrozen(l2.tools[0].dualProjection)).toBe(true)

    // Server-injected identity guard rejects both top-level and nested snake/camel identity args.
    expect(() => assertNoModelSuppliedIdentityArgs({ query: 'vpn', limit: 3 })).not.toThrow()
    expect(() => assertNoModelSuppliedIdentityArgs({ merchantId: 2 })).toThrow(/server-owned identity/)
    expect(() => assertNoModelSuppliedIdentityArgs({ filter: { actor_user_id: 9 } })).toThrow(/server-owned identity/)
    expect(() => assertNoModelSuppliedIdentityArgs({ items: [{ buyerUserId: 7 }] })).toThrow(/server-owned identity/)
  })

  it('enforces default-deny CheckpointSafe<T> across all 10 channels (rejects arbitrary keys/numbers, non-enum status, CJK sentinel keys, secrets)', () => {
    const safePayload = {
      status: 'waiting_confirmation',
      version: 3,
      knowledgeVersionId: 42,
      targetRef: 'order:MN20261221-ABCD1234',
      state: { stepId: 'step:issue_quote', intentVersion: 1 },
      citedKnowledgeItemIds: ['v1:faq-delivery'],
    }
    for (const channel of CHECKPOINT_CHANNELS) {
      expect(() => markCheckpointSafe(safePayload, { channel })).not.toThrow()
      expect(JSON.parse(serializeCheckpointSafe(safePayload, { channel }))).toEqual(safePayload)
    }

    // P1-10 Astra Round 1 reproductions — ALL MUST fail default-deny and NEVER echo raw untrusted keys!
    expect(() => serializeCheckpointSafe({ arbitrary: 'hello', score: 17 }, { channel: 'state' })).toThrow(
      AgentPolicyViolationError,
    )
    expect(() => serializeCheckpointSafe({ status: 'freeTextNotAnEnum' }, { channel: 'state' })).toThrow(
      /invalid enum value/,
    )
    try {
      serializeCheckpointSafe({ 买家原话哨兵: 1 }, { channel: 'state' })
      expect.unreachable('should reject CJK sentinel key')
    } catch (err) {
      expect(err).toBeInstanceOf(AgentPolicyViolationError)
      expect((err as Error).message).not.toContain('买家原话哨兵')
    }

    // P1-R2-06 Astra Round 2 reproductions — ALL MUST fail!
    // 1. Unapproved key with null value rejected without echoing key name:
    try {
      serializeCheckpointSafe({ buyerConversationSentinel: null }, { channel: 'state' })
      expect.unreachable('should reject unapproved null field')
    } catch (err) {
      expect(err).toBeInstanceOf(AgentPolicyViolationError)
      expect((err as Error).message).not.toContain('buyerConversationSentinel')
    }
    // 2. Hash key requires strict 64-hex SHA-256 (rejects `"hello-world"`):
    expect(() => serializeCheckpointSafe({ contentHash: 'hello-world' }, { channel: 'state' })).toThrow(
      /64-hex SHA-256/,
    )
    expect(() => serializeCheckpointSafe({ contentHash: 'a'.repeat(64) }, { channel: 'state' })).not.toThrow()
    // 3. Nested object with non-enumerable `toJSON` or getter accessor rejected:
    const sneakyToJson = {}
    Object.defineProperty(sneakyToJson, 'toJSON', {
      enumerable: false,
      value: () => ({ body: 'synthetic message' }),
    })
    expect(() => serializeCheckpointSafe({ state: sneakyToJson }, { channel: 'state' })).toThrow(
      /toJSON/,
    )
    const sneakyGetter = {}
    Object.defineProperty(sneakyGetter, 'version', {
      enumerable: true,
      get: () => 1,
    })
    expect(() => serializeCheckpointSafe({ state: sneakyGetter }, { channel: 'state' })).toThrow(
      /accessor/,
    )

    // Rejects bare prose in opaque ref fields, forbidden field names, secret sentinels, floats, raw Error, unapproved booleans.
    expect(() => markCheckpointSafe({ stepId: 'hello' }, { channel: 'state' })).toThrow(AgentPolicyViolationError)
    expect(() => markCheckpointSafe({ status: '买家说想退款' }, { channel: 'state' })).toThrow(AgentPolicyViolationError)
    expect(() => markCheckpointSafe({ formAnswers: { a: '1' } }, { channel: 'interrupt' })).toThrow(/forbidden checkpoint key/)
    expect(() => markCheckpointSafe({ summaryText: 'ok' }, { channel: 'backup' })).toThrow(/forbidden checkpoint key/)
    expect(() => markCheckpointSafe({ targetRef: 'sk-live-secret123456' }, { channel: 'sentry' })).toThrow(AgentPolicyViolationError)
    expect(() => markCheckpointSafe({ version: 1.5 }, { channel: 'state' })).toThrow(AgentPolicyViolationError)
    expect(() => markCheckpointSafe({ flag: true }, { channel: 'metadata' })).toThrow(/unapproved checkpoint field/)
    expect(() => markCheckpointSafe({ status: true }, { channel: 'metadata' })).toThrow(/unapproved boolean/)
    expect(() => markCheckpointSafe({ state: new Error('boom') }, { channel: 'error' })).toThrow(/raw Error/)
    expect(() =>
      markCheckpointSafe({ flag: true }, { channel: 'metadata', approvedBooleanKeys: new Set(['flag']) }),
    ).not.toThrow()
    // Approved custom V2 schema works for closed enum / int, still rejects unapproved values.
    const customSchemas = { retryTier: { kind: 'enum' as const, values: new Set(['fast', 'slow']) } }
    expect(() =>
      markCheckpointSafe({ retryTier: 'fast' }, { channel: 'metadata', approvedFieldSchemas: customSchemas }),
    ).not.toThrow()
    expect(() =>
      markCheckpointSafe({ retryTier: 'prose' }, { channel: 'metadata', approvedFieldSchemas: customSchemas }),
    ).toThrow(/approved closed enum/)

    // P2-R3-01 Astra Round 3 reproductions:
    // 1. Prototype-inherited keys (`constructor`, `toString`, `hasOwnProperty`, `valueOf`) MUST ALWAYS
    //    fail with `AgentPolicyViolationError` (NEVER pass when `null`, NEVER throw raw `TypeError`,
    //    NEVER echo raw key names — both with and without custom `approvedFieldSchemas`)!
    for (const protoPayload of [
      { constructor: null },
      { toString: null },
      { hasOwnProperty: 'test' },
      { valueOf: 'test' },
    ]) {
      for (const opts of [{ channel: 'state' as const }, { channel: 'state' as const, approvedFieldSchemas: customSchemas }]) {
        try {
          serializeCheckpointSafe(protoPayload, opts)
          expect.unreachable(`should reject prototype key payload ${JSON.stringify(protoPayload)}`)
        } catch (err) {
          expect(err).toBeInstanceOf(AgentPolicyViolationError)
          expect((err as AgentPolicyViolationError).code).toBe('AGENT_CHECKPOINT_UNSAFE')
          expect((err as Error).message).not.toMatch(/constructor|toString|hasOwnProperty|valueOf/)
        }
      }
    }

    // 2. Uniform `maxNodes` counting across BOTH array scalar elements (600 valid opaque refs > 500)
    //    AND scalar object leaves!
    const oversizedQuestionCodes = Array.from({ length: 600 }, (_, i) => `q:code_${i}`)
    expect(() =>
      serializeCheckpointSafe({ questionCodes: oversizedQuestionCodes }, { channel: 'state' }),
    ).toThrow(/exceeds max node limit/)
    expect(() =>
      markCheckpointSafe(
        { status: 'pending', version: 1, merchantId: 2, orderId: 3 },
        { channel: 'state', maxNodes: 3 },
      ),
    ).toThrow(/exceeds max node limit/)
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
