// add-paid-customer-service-v1 (M3a / S-0 / P1-10): CheckpointSafe<T> brand &
// strict default-deny full-channel serialization rejection guard (design.md §2.5 & §2.7).
//
// Red lines:
// - Passing AiSafe<T> does NOT imply checkpoint-safe.
// - True default-deny: ONLY explicitly approved field schemas and closed value domains
//   are accepted:
//   1. Closed status/domain enums (explicit enum membership, NEVER arbitrary strings);
//   2. Non-negative safe integers for approved version/epoch/ID/counter fields (NEVER arbitrary numbers);
//   3. Strict structural opaque refs / versioned knowledge IDs / SHA-256 hashes (MUST match
//      structured delimiter or hex/UUID format — NEVER bare prose words like 'hello');
//   4. Closed ASCII field key regex `^[a-z][A-Za-z0-9_]{0,63}$` (NEVER CJK/whitespace/sentinel keys);
//   5. Any unknown/unapproved key or value is REJECTED by default unless explicitly registered
//      in a V2 approved field schema (`approvedFieldSchemas`).

import { AgentPolicyViolationError } from './contracts.js'

declare const CHECKPOINT_SAFE_BRAND: unique symbol

export type CheckpointSafe<T> = T & { readonly [CHECKPOINT_SAFE_BRAND]: true }

export const CHECKPOINT_CHANNELS = [
  'state',
  'metadata',
  'pendingWrites',
  'interrupt',
  'resume',
  'error',
  'tracing',
  'backup',
  'log',
  'sentry',
] as const

export type CheckpointChannel = (typeof CHECKPOINT_CHANNELS)[number]

/** Strict closed ASCII object key identifier — rejects CJK, whitespace, punctuation, and sentinel keys. */
const SAFE_OBJECT_KEY_RE = /^[a-z][A-Za-z0-9_]{0,63}$/

/** Closed structural opaque-reference formats (UUID, SHA-256 hex, versioned `v1:...`, or scoped `prefix:id` / `a/b` / `a-b` containing a delimiter or digit). */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i
const STRUCTURED_OPAQUE_REF_RE = /^(?:[a-z][a-z0-9_]{0,31}:[A-Za-z0-9._:/-]{1,95}|v\d+(?:\.\d+){0,2}(?::[A-Za-z0-9._:/-]{1,95})?|[a-z][a-z0-9_]{1,31}-[A-Za-z0-9._-]{1,64}|[a-z][a-z0-9_]{1,31}\/[A-Za-z0-9._/-]{1,64})$/

const CLOSED_ENUM_SETS: Readonly<Record<string, ReadonlySet<string>>> = {
  status: new Set([
    'running',
    'waiting_confirmation',
    'completed',
    'cancelled',
    'failed',
    'failed_unknown_requires_human',
    'pending',
    'leased',
    'published',
    'handoff',
    'superseded',
    'discarded_stale',
    'failed_terminal',
    'issued',
    'confirmed',
    'rejected',
    'expired',
    'executed',
    'in_flight',
    'active',
    'invalidated',
    'deleted',
  ]),
  channel: new Set(['pre_sales', 'after_sales']),
  role: new Set(['buyer', 'merchant_owner', 'merchant_staff', 'admin', 'system']),
  effectiveRole: new Set(['buyer', 'merchant_owner', 'merchant_staff', 'admin', 'system']),
  actorRole: new Set(['buyer', 'merchant_owner', 'merchant_staff', 'admin', 'system']),
  action: new Set(['reply', 'clarify', 'handoff']),
  tier: new Set(['Tool-L0', 'Tool-L1', 'Tool-L2']),
  verificationKind: new Set(['system_verified', 'user_reported']),
  scope: new Set(['buyer_global', 'buyer_shop', 'merchant_shop', 'merchant_owner_personal']),
  purpose: new Set(['buyer_assistant', 'buyer_chat_style', 'merchant_cs_style', 'merchant_ops_pref']),
  allowedAudience: new Set([
    'buyer_self_assistant_only',
    'buyer_shop_cs_runtime_only',
    'merchant_cs_runtime_and_owner_staff_readonly',
    'owner_self_workbench_only',
  ]),
  category: new Set([
    'tone',
    'verbosity',
    'language',
    'greeting',
    'ops_digest',
    'delivery',
    'usage',
    'after_sales',
    'other',
  ]),
  stage: new Set([
    'init',
    'retrieve',
    'propose',
    'await_confirmation',
    'execute',
    'completed',
    'handoff',
  ]),
  activeTaskStage: new Set([
    'init',
    'retrieve',
    'propose',
    'await_confirmation',
    'execute',
    'completed',
    'handoff',
  ]),
  activeTaskType: new Set([
    'buyer_assisted_order',
    'buyer_card_troubleshoot',
    'buyer_refund_assist',
    'merchant_guided_listing',
    'merchant_ops_assist',
    'platform_dispute_pack',
    'platform_risk_flag',
  ]),
}

/** Approved non-negative safe integer keys (versions, epochs, DB IDs, bounded counters). */
const APPROVED_INT_KEYS = new Set([
  'id',
  'version',
  'runVersion',
  'resumeEpoch',
  'authEpoch',
  'configAuthEpochSnapshot',
  'runtimeConfigVersionSnapshot',
  'knowledgeVersionId',
  'knowledgeVersionIdSnapshot',
  'entitlementId',
  'periodGroupId',
  'conversationId',
  'merchantId',
  'buyerUserId',
  'initiatorUserId',
  'orderId',
  'productId',
  'sourceProductIdSnapshot',
  'triggerMessageId',
  'sourceMessageId',
  'buyerMessageEpoch',
  'productContextEpoch',
  'intentVersion',
  'attemptCount',
  'maxAttempts',
  'stepIndex',
  'globalConsentEpoch',
  'globalMemoryGeneration',
  'tenantConsentEpoch',
  'tenantMemoryGeneration',
  'shopConsentEpoch',
  'shopMemoryGeneration',
  'principalOwnerEpoch',
  'merchantOwnerEpoch',
  'keyDeletionVersion',
  'expectedMemoryId',
  'expectedVersion',
  'summaryRevision',
  'rollCount',
])

/** Approved structured opaque-ref / hash / versioned-ID string keys. */
const APPROVED_OPAQUE_REF_KEYS = new Set([
  'runId',
  'checkpointId',
  'parentId',
  'namespace',
  'schemaVersion',
  'workingMemorySchemaVersion',
  'workflowType',
  'workflowVersion',
  'tenantScope',
  'stepId',
  'stepCode',
  'questionCode',
  'confirmationId',
  'targetRef',
  'businessResultRef',
  'intentDigest',
  'payloadDigest',
  'orderStateDigest',
  'snapshotHash',
  'contentHash',
  'draftHash',
  'knowledgeItemId',
  'memoryKey',
  'slotKey',
  'idempotencyKey',
  'correlationId',
  'reasonCode',
])

/** Approved container object/array keys whose children are recursively validated under the same default-deny rules. */
const APPROVED_CONTAINER_KEYS = new Set([
  'state',
  'metadata',
  'pendingWrites',
  'conversationRef',
  'memoryGovernanceSnapshot',
  'referencedMemoryKeys',
  'authoritativeFactRefs',
  'citedKnowledgeItemIds',
  'completedCheckSteps',
  'questionCodes',
  'unverifiedSlots',
])

/** Approved array keys whose scalar elements must be structured opaque refs (never prose). */
const APPROVED_OPAQUE_REF_ARRAY_KEYS = new Set([
  'citedKnowledgeItemIds',
  'questionCodes',
])

/** Defense-in-depth forbidden field names (checked even against custom V2 approvedFieldSchemas). */
const FORBIDDEN_CHECKPOINT_KEYS = new Set([
  'body',
  'message',
  'messagebody',
  'replytext',
  'prompt',
  'systemprompt',
  'rawoutput',
  'modeloutput',
  'candidate',
  'draft',
  'drafttext',
  'summary',
  'summarytext',
  'rollingsummary',
  'structuredsummaryjson',
  'memoryvalue',
  'valuejson',
  'formanswers',
  'purchaseformanswers',
  'extensioninput',
  'xboardaccountlinkid',
  'cardcode',
  'deliverycontent',
  'fixedcontent',
  'content',
  'structuredcontent',
  'password',
  'secret',
  'apikey',
  'token',
  'accesstoken',
  'refreshtoken',
  'cookie',
  'authorization',
  'email',
  'phone',
  'buyermessage',
  'untrusted',
  'credential',
  'credentials',
  'apikeyciphertext',
  'formdata',
  'answer',
  'answers',
  'mobile',
  'idcard',
])

const SECRET_SENTINEL_RE = /(?:sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{8,}|sk_(?:live|test)_[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|Bearer\s+[A-Za-z0-9._-]{8,}|BEGIN\s+(?:RSA\s+)?PRIVATE\s+KEY)/i

export type ApprovedCheckpointFieldRule =
  | { kind: 'enum'; values: ReadonlySet<string> }
  | { kind: 'int'; min?: number; max?: number }
  | { kind: 'opaque_ref' }
  | { kind: 'boolean' }

export interface CheckpointSafeValidationOptions {
  /** Optional channel name for deterministic error reporting. */
  channel?: CheckpointChannel
  /** Max nesting depth (default 8). */
  maxDepth?: number
  /** Max total nodes inspected (default 500). */
  maxNodes?: number
  /**
   * Explicitly approved boolean keys for future V2 schema-bound fields.
   * Empty by default: booleans are rejected unless explicitly approved.
   */
  approvedBooleanKeys?: ReadonlySet<string>
  /**
   * Explicitly approved extra V2 field schemas (still subject to ASCII key format,
   * FORBIDDEN_CHECKPOINT_KEYS, and secret sentinel checks).
   */
  approvedFieldSchemas?: Readonly<Record<string, ApprovedCheckpointFieldRule>>
}

function normalizeKey(key: string): string {
  return key.replace(/[_-]/g, '').toLowerCase()
}

function isStructuredOpaqueRef(value: string): boolean {
  if (value.length === 0 || value.length > 128) return false
  if (SECRET_SENTINEL_RE.test(value)) return false
  return UUID_RE.test(value) || SHA256_HEX_RE.test(value) || STRUCTURED_OPAQUE_REF_RE.test(value)
}

function fail(channel: CheckpointChannel, path: string, reason: string): never {
  throw new AgentPolicyViolationError(
    'AGENT_CHECKPOINT_UNSAFE',
    `Checkpoint payload on channel "${channel}" rejected at ${path}: ${reason}`,
  )
}

function validateLeafValue(
  key: string,
  value: unknown,
  channel: CheckpointChannel,
  path: string,
  opts: {
    approvedBooleanKeys: ReadonlySet<string>
    approvedFieldSchemas?: Readonly<Record<string, ApprovedCheckpointFieldRule>>
  },
): void {
  if (value === null || value === undefined) return

  const customRule = opts.approvedFieldSchemas?.[key]
  if (customRule) {
    if (customRule.kind === 'enum') {
      if (typeof value !== 'string' || SECRET_SENTINEL_RE.test(value) || !customRule.values.has(value)) {
        fail(channel, path, `value for "${key}" is not in approved closed enum`)
      }
      return
    }
    if (customRule.kind === 'int') {
      if (
        typeof value !== 'number'
        || !Number.isSafeInteger(value)
        || (customRule.min !== undefined && value < customRule.min)
        || (customRule.max !== undefined && value > customRule.max)
      ) {
        fail(channel, path, `value for "${key}" is not within approved integer bounds`)
      }
      return
    }
    if (customRule.kind === 'opaque_ref') {
      if (typeof value !== 'string' || !isStructuredOpaqueRef(value)) {
        fail(channel, path, `value for "${key}" is not a valid structured opaque reference`)
      }
      return
    }
    if (customRule.kind === 'boolean') {
      if (typeof value !== 'boolean') {
        fail(channel, path, `value for "${key}" must be boolean`)
      }
      return
    }
  }

  if (typeof value === 'boolean') {
    if (!opts.approvedBooleanKeys.has(key)) {
      fail(channel, path, `unapproved boolean field "${key}"`)
    }
    return
  }

  const enumSet = CLOSED_ENUM_SETS[key]
  if (enumSet) {
    if (typeof value !== 'string' || SECRET_SENTINEL_RE.test(value) || !enumSet.has(value)) {
      fail(channel, path, `invalid enum value for "${key}"`)
    }
    return
  }

  if (APPROVED_INT_KEYS.has(key)) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      fail(channel, path, `expected non-negative safe integer for "${key}"`)
    }
    return
  }

  if (APPROVED_OPAQUE_REF_KEYS.has(key)) {
    if (typeof value !== 'string' || !isStructuredOpaqueRef(value)) {
      fail(channel, path, `expected structured opaque reference for "${key}"`)
    }
    return
  }

  // Default-deny: any key not in closed enum / approved int / approved opaque ref / approved schema is REJECTED!
  fail(channel, path, `unapproved checkpoint field "${key}" (default-deny)`)
}

function validateCheckpointNode(
  value: unknown,
  channel: CheckpointChannel,
  path: string,
  depth: number,
  state: {
    nodes: number
    maxDepth: number
    maxNodes: number
    approvedBooleanKeys: ReadonlySet<string>
    approvedFieldSchemas?: Readonly<Record<string, ApprovedCheckpointFieldRule>>
  },
  parentKey?: string,
): void {
  state.nodes += 1
  if (state.nodes > state.maxNodes) fail(channel, path, 'exceeds max node limit')
  if (depth > state.maxDepth) fail(channel, path, 'exceeds max depth')

  if (value === null || value === undefined) return
  if (value instanceof Error) fail(channel, path, 'raw Error instance forbidden')

  if (Array.isArray(value)) {
    if (parentKey && !APPROVED_CONTAINER_KEYS.has(parentKey)) {
      fail(channel, path, `unapproved array field "${parentKey}"`)
    }
    const expectsOpaqueRefElement = Boolean(parentKey && APPROVED_OPAQUE_REF_ARRAY_KEYS.has(parentKey))
    for (let i = 0; i < value.length; i += 1) {
      const elem = value[i]
      if (expectsOpaqueRefElement) {
        if (typeof elem !== 'string' || !isStructuredOpaqueRef(elem)) {
          fail(channel, `${path}[${i}]`, 'array element must be a structured opaque reference')
        }
      } else if (elem && typeof elem === 'object' && !Array.isArray(elem)) {
        validateCheckpointNode(elem, channel, `${path}[${i}]`, depth + 1, state)
      } else {
        fail(channel, `${path}[${i}]`, 'unapproved scalar/nested array element')
      }
    }
    return
  }

  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value)
    if (proto !== Object.prototype && proto !== null) {
      fail(channel, path, 'non-plain object forbidden')
    }
    if (parentKey && !APPROVED_CONTAINER_KEYS.has(parentKey)) {
      fail(channel, path, `unapproved nested object field "${parentKey}"`)
    }
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (!SAFE_OBJECT_KEY_RE.test(k)) {
        fail(channel, `${path}.${k}`, 'object key violates closed ASCII identifier format')
      }
      if (FORBIDDEN_CHECKPOINT_KEYS.has(normalizeKey(k))) {
        fail(channel, `${path}.${k}`, `forbidden checkpoint key "${k}"`)
      }
      if (v !== null && v !== undefined && typeof v === 'object') {
        validateCheckpointNode(v, channel, `${path}.${k}`, depth + 1, state, k)
      } else {
        validateLeafValue(k, v, channel, `${path}.${k}`, state)
      }
    }
    return
  }

  // Root scalar values are rejected (checkpoints must be structured plain objects).
  fail(channel, path, `unsupported root/value type "${typeof value}"`)
}

/** Assert and brand a payload as `CheckpointSafe<T>` for a specific channel (default-deny). */
export function markCheckpointSafe<T>(
  value: T,
  options: CheckpointSafeValidationOptions = {},
): CheckpointSafe<T> {
  const channel = options.channel ?? 'state'
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(channel, '$', 'checkpoint root must be a plain object')
  }
  validateCheckpointNode(value, channel, '$', 0, {
    nodes: 0,
    maxDepth: options.maxDepth ?? 8,
    maxNodes: options.maxNodes ?? 500,
    approvedBooleanKeys: options.approvedBooleanKeys ?? new Set<string>(),
    approvedFieldSchemas: options.approvedFieldSchemas,
  })
  return value as CheckpointSafe<T>
}

/** Safe JSON serialization wrapper enforcing `CheckpointSafe` across any channel. */
export function serializeCheckpointSafe<T>(
  value: T,
  options: CheckpointSafeValidationOptions = {},
): string {
  const safe = markCheckpointSafe(value, options)
  return JSON.stringify(safe)
}

export interface AgentWorkflowRunDescriptor {
  readonly runId: string
  readonly workflowType: string
  readonly workflowVersion: string
  readonly initiatorUserId: number | null
  readonly effectiveRole: string
  readonly tenantScope: string
  readonly status: string
  readonly runVersion: number
  readonly resumeEpoch: number
}

export interface AgentWorkflowCheckpointRecord<TState = unknown> {
  readonly runId: string
  readonly namespace: string
  readonly checkpointId: string
  readonly parentId: string | null
  readonly schemaVersion: string
  readonly version: number
  readonly state: CheckpointSafe<TState>
  readonly metadata: CheckpointSafe<Record<string, unknown>>
  readonly pendingWrites: readonly CheckpointSafe<Record<string, unknown>>[]
}

/**
 * LangGraph BaseCheckpointSaver-aligned port interface (`put` / `getTuple` / `list` / `putWrites`).
 * Pure contract ONLY in V1 (no persistence adapter or DB table).
 */
export interface AgentCheckpointSaverPort<TState = unknown> {
  put(record: AgentWorkflowCheckpointRecord<TState>, expectedVersion: number): Promise<void>
  getTuple(runId: string, namespace: string): Promise<AgentWorkflowCheckpointRecord<TState> | null>
  list(runId: string, limit?: number): Promise<readonly AgentWorkflowCheckpointRecord<TState>[]>
  putWrites(
    runId: string,
    checkpointId: string,
    writes: readonly CheckpointSafe<Record<string, unknown>>[],
  ): Promise<void>
}
