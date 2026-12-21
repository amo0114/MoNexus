// add-paid-customer-service-v1 (M3a / S-0 / P1-10 / P1-R2-06): CheckpointSafe<T> brand &
// strict default-deny full-channel serialization rejection guard (design.md §2.5 & §2.7).
//
// Red lines:
// - Passing AiSafe<T> does NOT imply checkpoint-safe.
// - True default-deny: ONLY explicitly approved field schemas and closed value domains
//   are accepted — EVEN when the field's value is `null` or `undefined`!
//   1. Closed status/domain enums (explicit enum membership, NEVER arbitrary strings);
//   2. Non-negative safe integers for approved version/epoch/ID/counter fields (NEVER arbitrary numbers);
//   3. Strict 64-hex SHA-256 hashes for digest/hash keys (NEVER `"hello-world"`!);
//   4. Strict colon-scoped opaque refs (`domain:id` / `v1:...`) or UUIDs for ref keys (NEVER bare prose!);
//   5. Closed ASCII field key regex `^[a-z][A-Za-z0-9_]{0,63}$` (NEVER CJK/whitespace/sentinel keys);
//   6. Rejects symbol keys, non-enumerable own properties, getters/setters, and `toJSON`;
//   7. Rebuilds & freezes a clean plain-data clone during validation and serializes ONLY that clone
//      so `markCheckpointSafe` and `serializeCheckpointSafe` can NEVER diverge;
//   8. Error messages NEVER interpolate raw untrusted key names into logs/Sentry.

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

/** Strict UUID and 64-hex SHA-256 formats. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i

/**
 * Strict domain-scoped opaque reference format (`domain:id` or `v1:...` or UUID).
 * Deliberately rejects arbitrary hyphenated prose like `"hello-world"`.
 */
const STRUCTURED_OPAQUE_REF_RE =
  /^(?:[a-z][a-z0-9_]{0,31}:[A-Za-z0-9._:/-]{1,95}|v\d+(?:\.\d+){0,2}(?::[A-Za-z0-9._:/-]{1,95})?)$/

const CLOSED_ENUM_SETS: ReadonlyMap<string, ReadonlySet<string>> = new Map<string, ReadonlySet<string>>([
  ['status', new Set([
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
  ])],
  ['channel', new Set(['pre_sales', 'after_sales'])],
  ['role', new Set(['buyer', 'merchant_owner', 'merchant_staff', 'admin', 'system'])],
  ['effectiveRole', new Set(['buyer', 'merchant_owner', 'merchant_staff', 'admin', 'system'])],
  ['actorRole', new Set(['buyer', 'merchant_owner', 'merchant_staff', 'admin', 'system'])],
  ['action', new Set(['reply', 'clarify', 'handoff'])],
  ['tier', new Set(['Tool-L0', 'Tool-L1', 'Tool-L2'])],
  ['verificationKind', new Set(['system_verified', 'user_reported'])],
  ['scope', new Set(['buyer_global', 'buyer_shop', 'merchant_shop', 'merchant_owner_personal'])],
  ['purpose', new Set(['buyer_assistant', 'buyer_chat_style', 'merchant_cs_style', 'merchant_ops_pref'])],
  ['allowedAudience', new Set([
    'buyer_self_assistant_only',
    'buyer_shop_cs_runtime_only',
    'merchant_cs_runtime_and_owner_staff_readonly',
    'owner_self_workbench_only',
  ])],
  ['category', new Set([
    'tone',
    'verbosity',
    'language',
    'greeting',
    'ops_digest',
    'delivery',
    'usage',
    'after_sales',
    'other',
  ])],
  ['stage', new Set([
    'init',
    'retrieve',
    'propose',
    'await_confirmation',
    'execute',
    'completed',
    'handoff',
  ])],
  ['activeTaskStage', new Set([
    'init',
    'retrieve',
    'propose',
    'await_confirmation',
    'execute',
    'completed',
    'handoff',
  ])],
  ['activeTaskType', new Set([
    'buyer_assisted_order',
    'buyer_card_troubleshoot',
    'buyer_refund_assist',
    'merchant_guided_listing',
    'merchant_ops_assist',
    'platform_dispute_pack',
    'platform_risk_flag',
  ])],
])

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

/** Approved cryptographic digest/hash keys — STRICTLY 64-hex SHA-256 ONLY (`P1-R2-06`). */
const APPROVED_HASH_KEYS = new Set([
  'intentDigest',
  'payloadDigest',
  'orderStateDigest',
  'snapshotHash',
  'contentHash',
  'draftHash',
])

/** Approved structured opaque-ref / UUID / versioned-ID string keys (`domain:id` or UUID). */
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
  'tojson',
])

const SECRET_SENTINEL_RE = /(?:sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{8,}|sk_(?:live|test)_[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|Bearer\s+[A-Za-z0-9._-]{8,}|BEGIN\s+(?:RSA\s+)?PRIVATE\s+KEY)/i

export type ApprovedCheckpointFieldRule =
  | { kind: 'enum'; values: ReadonlySet<string> }
  | { kind: 'int'; min?: number; max?: number }
  | { kind: 'opaque_ref' }
  | { kind: 'sha256_hash' }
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

function isStrictSha256Hash(value: string): boolean {
  return SHA256_HEX_RE.test(value)
}

function isStructuredOpaqueRef(value: string): boolean {
  if (value.length === 0 || value.length > 128) return false
  if (SECRET_SENTINEL_RE.test(value)) return false
  return UUID_RE.test(value) || STRUCTURED_OPAQUE_REF_RE.test(value)
}

function fail(channel: CheckpointChannel, safePath: string, reason: string): never {
  throw new AgentPolicyViolationError(
    'AGENT_CHECKPOINT_UNSAFE',
    `Checkpoint payload on channel "${channel}" rejected at ${safePath}: ${reason}`,
  )
}

function getApprovedCustomFieldRule(
  schemas: Readonly<Record<string, ApprovedCheckpointFieldRule>> | undefined,
  key: string,
): ApprovedCheckpointFieldRule | undefined {
  if (!schemas || !Object.hasOwn(schemas, key)) return undefined
  return schemas[key]
}

function isApprovedKey(
  key: string,
  opts: {
    approvedBooleanKeys: ReadonlySet<string>
    approvedFieldSchemas?: Readonly<Record<string, ApprovedCheckpointFieldRule>>
  },
): boolean {
  return Boolean(
    getApprovedCustomFieldRule(opts.approvedFieldSchemas, key)
    || opts.approvedBooleanKeys.has(key)
    || CLOSED_ENUM_SETS.has(key)
    || APPROVED_INT_KEYS.has(key)
    || APPROVED_HASH_KEYS.has(key)
    || APPROVED_OPAQUE_REF_KEYS.has(key)
    || APPROVED_CONTAINER_KEYS.has(key),
  )
}

function validateAndCloneLeafValue(
  key: string,
  value: unknown,
  channel: CheckpointChannel,
  safePath: string,
  opts: {
    approvedBooleanKeys: ReadonlySet<string>
    approvedFieldSchemas?: Readonly<Record<string, ApprovedCheckpointFieldRule>>
  },
): unknown {
  // P1-R2-06: Key approval runs EVEN WHEN value is `null` or `undefined` (default-deny)!
  if (!isApprovedKey(key, opts)) {
    fail(channel, safePath, 'unapproved checkpoint field (default-deny)')
  }
  if (value === null || value === undefined) return value

  const customRule = getApprovedCustomFieldRule(opts.approvedFieldSchemas, key)
  if (customRule) {
    if (customRule.kind === 'enum') {
      if (typeof value !== 'string' || SECRET_SENTINEL_RE.test(value) || !customRule.values.has(value)) {
        fail(channel, safePath, `value for "${key}" is not in approved closed enum`)
      }
      return value
    }
    if (customRule.kind === 'int') {
      if (
        typeof value !== 'number'
        || !Number.isSafeInteger(value)
        || (customRule.min !== undefined && value < customRule.min)
        || (customRule.max !== undefined && value > customRule.max)
      ) {
        fail(channel, safePath, `value for "${key}" is not within approved integer bounds`)
      }
      return value
    }
    if (customRule.kind === 'sha256_hash') {
      if (typeof value !== 'string' || !isStrictSha256Hash(value)) {
        fail(channel, safePath, `value for "${key}" is not a valid 64-hex SHA-256 digest`)
      }
      return value
    }
    if (customRule.kind === 'opaque_ref') {
      if (typeof value !== 'string' || !isStructuredOpaqueRef(value)) {
        fail(channel, safePath, `value for "${key}" is not a valid structured opaque reference`)
      }
      return value
    }
    if (customRule.kind === 'boolean') {
      if (typeof value !== 'boolean') {
        fail(channel, safePath, `value for "${key}" must be boolean`)
      }
      return value
    }
  }

  if (typeof value === 'boolean') {
    if (!opts.approvedBooleanKeys.has(key)) {
      fail(channel, safePath, `unapproved boolean field "${key}"`)
    }
    return value
  }

  const enumSet = CLOSED_ENUM_SETS.get(key)
  if (enumSet) {
    if (typeof value !== 'string' || SECRET_SENTINEL_RE.test(value) || !enumSet.has(value)) {
      fail(channel, safePath, `invalid enum value for "${key}"`)
    }
    return value
  }

  if (APPROVED_INT_KEYS.has(key)) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      fail(channel, safePath, `expected non-negative safe integer for "${key}"`)
    }
    return value
  }

  if (APPROVED_HASH_KEYS.has(key)) {
    if (typeof value !== 'string' || !isStrictSha256Hash(value)) {
      fail(channel, safePath, `expected 64-hex SHA-256 digest for "${key}"`)
    }
    return value
  }

  if (APPROVED_OPAQUE_REF_KEYS.has(key)) {
    if (typeof value !== 'string' || !isStructuredOpaqueRef(value)) {
      fail(channel, safePath, `expected structured opaque reference for "${key}"`)
    }
    return value
  }

  // Container key received a non-object primitive (not null/undefined):
  fail(channel, safePath, `expected structured container for "${key}"`)
}

function validateAndCloneCheckpointNode(
  value: unknown,
  channel: CheckpointChannel,
  safePath: string,
  depth: number,
  state: {
    nodes: number
    maxDepth: number
    maxNodes: number
    approvedBooleanKeys: ReadonlySet<string>
    approvedFieldSchemas?: Readonly<Record<string, ApprovedCheckpointFieldRule>>
  },
  parentKey?: string,
): unknown {
  state.nodes += 1
  if (state.nodes > state.maxNodes) fail(channel, safePath, 'exceeds max node limit')
  if (depth > state.maxDepth) fail(channel, safePath, 'exceeds max depth')

  if (value === null || value === undefined) return value
  if (value instanceof Error) fail(channel, safePath, 'raw Error instance forbidden')

  if (Array.isArray(value)) {
    if (parentKey && !APPROVED_CONTAINER_KEYS.has(parentKey)) {
      fail(channel, safePath, 'unapproved array field')
    }
    // P2-R3-01: Fast bound check before enumerating huge arrays; every element counts toward `maxNodes`.
    if (state.nodes + value.length > state.maxNodes) {
      fail(channel, safePath, 'exceeds max node limit')
    }
    // Reject custom non-index properties (e.g. non-enumerable `toJSON`) attached to arrays.
    for (const symOrKey of Reflect.ownKeys(value)) {
      if (typeof symOrKey === 'symbol') {
        fail(channel, safePath, 'symbol properties forbidden on array')
      }
      if (symOrKey === 'length') continue
      const idxNum = Number(symOrKey)
      if (!Number.isInteger(idxNum) || idxNum < 0 || String(idxNum) !== symOrKey) {
        fail(channel, safePath, 'custom properties forbidden on array')
      }
      const desc = Object.getOwnPropertyDescriptor(value, symOrKey)
      if (!desc || !desc.enumerable || desc.get || desc.set) {
        fail(channel, safePath, 'accessor or non-enumerable element forbidden on array')
      }
    }

    const expectsOpaqueRefElement = Boolean(parentKey && APPROVED_OPAQUE_REF_ARRAY_KEYS.has(parentKey))
    const clonedArr: unknown[] = []
    for (let i = 0; i < value.length; i += 1) {
      const elem = value[i]
      if (expectsOpaqueRefElement) {
        state.nodes += 1
        if (state.nodes > state.maxNodes) fail(channel, `${safePath}[${i}]`, 'exceeds max node limit')
        if (depth + 1 > state.maxDepth) fail(channel, `${safePath}[${i}]`, 'exceeds max depth')
        if (typeof elem !== 'string' || !isStructuredOpaqueRef(elem)) {
          fail(channel, `${safePath}[${i}]`, 'array element must be a structured opaque reference')
        }
        clonedArr.push(elem)
      } else if (elem && typeof elem === 'object' && !Array.isArray(elem)) {
        clonedArr.push(validateAndCloneCheckpointNode(elem, channel, `${safePath}[${i}]`, depth + 1, state))
      } else {
        fail(channel, `${safePath}[${i}]`, 'unapproved scalar/nested array element')
      }
    }
    return Object.freeze(clonedArr)
  }

  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value)
    if (proto !== Object.prototype && proto !== null) {
      fail(channel, safePath, 'non-plain object forbidden')
    }
    if ('toJSON' in (value as Record<string, unknown>)) {
      fail(channel, safePath, 'custom toJSON serializer forbidden')
    }
    if (parentKey && !APPROVED_CONTAINER_KEYS.has(parentKey)) {
      fail(channel, safePath, 'unapproved nested object field')
    }

    const clonedObj: Record<string, unknown> = {}
    const ownKeys = Reflect.ownKeys(value)
    for (const rawKey of ownKeys) {
      if (typeof rawKey === 'symbol') {
        fail(channel, `${safePath}.<symbol>`, 'symbol keys forbidden')
      }
      const desc = Object.getOwnPropertyDescriptor(value, rawKey)
      if (!desc || !desc.enumerable || desc.get || desc.set) {
        fail(channel, `${safePath}.<untrusted_key>`, 'non-enumerable or accessor properties forbidden')
      }
      // P1-R2-06: NEVER echo raw untrusted key names in error messages!
      if (!SAFE_OBJECT_KEY_RE.test(rawKey)) {
        fail(channel, `${safePath}.<untrusted_key>`, 'object key violates closed ASCII identifier format')
      }
      if (FORBIDDEN_CHECKPOINT_KEYS.has(normalizeKey(rawKey))) {
        fail(channel, `${safePath}.<forbidden_key>`, 'forbidden checkpoint key')
      }
      if (!isApprovedKey(rawKey, state)) {
        fail(channel, `${safePath}.<unapproved_key>`, 'unapproved checkpoint field (default-deny)')
      }

      const v = desc.value
      const childPath = `${safePath}.${rawKey}`
      if (v !== null && v !== undefined && typeof v === 'object') {
        Object.defineProperty(clonedObj, rawKey, {
          value: validateAndCloneCheckpointNode(v, channel, childPath, depth + 1, state, rawKey),
          enumerable: true,
          writable: false,
          configurable: false,
        })
      } else {
        // P2-R3-01: Count every scalar leaf toward `maxNodes` as well.
        state.nodes += 1
        if (state.nodes > state.maxNodes) fail(channel, childPath, 'exceeds max node limit')
        const clonedLeaf = validateAndCloneLeafValue(rawKey, v, channel, childPath, state)
        if (clonedLeaf !== undefined) {
          Object.defineProperty(clonedObj, rawKey, {
            value: clonedLeaf,
            enumerable: true,
            writable: false,
            configurable: false,
          })
        }
      }
    }
    return Object.freeze(clonedObj)
  }

  fail(channel, safePath, `unsupported root/value type "${typeof value}"`)
}

/**
 * Validate, rebuild a clean frozen plain-data clone, and brand as `CheckpointSafe<T>`
 * for a specific channel (default-deny, immune to `toJSON`/accessor/post-validation mutation).
 */
export function markCheckpointSafe<T>(
  value: T,
  options: CheckpointSafeValidationOptions = {},
): CheckpointSafe<T> {
  const channel = options.channel ?? 'state'
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(channel, '$', 'checkpoint root must be a plain object')
  }
  const cloned = validateAndCloneCheckpointNode(value, channel, '$', 0, {
    nodes: 0,
    maxDepth: options.maxDepth ?? 8,
    maxNodes: options.maxNodes ?? 500,
    approvedBooleanKeys: options.approvedBooleanKeys ?? new Set<string>(),
    approvedFieldSchemas: options.approvedFieldSchemas,
  })
  return cloned as CheckpointSafe<T>
}

/** Safe JSON serialization wrapper serializing strictly the validated clean plain-data clone. */
export function serializeCheckpointSafe<T>(
  value: T,
  options: CheckpointSafeValidationOptions = {},
): string {
  const safeClone = markCheckpointSafe(value, options)
  return JSON.stringify(safeClone)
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
