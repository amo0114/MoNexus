// add-paid-customer-service-v1 (M3a / S-0): CheckpointSafe<T> brand & full-channel
// serialization rejection guard (design.md §2.5 & §2.7).
//
// Red lines:
// - Passing AiSafe<T> does NOT imply checkpoint-safe.
// - Default-deny: allows ONLY closed status enums, finite safe integers (versions/IDs),
//   null/undefined, and strictly formatted opaque references (ASCII identifiers/refs).
// - Rejects free prose, raw dialogue/draft/summary/memory text, formAnswers, secrets,
//   arbitrary strings, functions, symbols, and forbidden field names across ALL channels:
//   state, metadata, pendingWrites, interrupt, resume, error, tracing, backup, log, sentry.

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

/**
 * Closed structural reference format: ASCII enum codes, opaque refs, SHA-256 hex,
 * UUIDs, or colon/slash/dash scoped identifiers up to 128 chars — NO whitespace,
 * NO newlines, NO CJK prose, NO HTML/script angle brackets.
 */
const SAFE_OPAQUE_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/

/**
 * Forbidden field names that may NEVER appear at any depth inside a checkpoint payload.
 * Checked case-insensitively on normalized key names.
 */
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
}

function normalizeKey(key: string): string {
  return key.replace(/[_-]/g, '').toLowerCase()
}

function validateCheckpointValue(
  value: unknown,
  channel: CheckpointChannel,
  path: string,
  depth: number,
  state: { nodes: number; maxDepth: number; maxNodes: number; approvedBooleanKeys: ReadonlySet<string> },
  parentKey?: string,
): void {
  state.nodes += 1
  if (state.nodes > state.maxNodes) {
    throw new AgentPolicyViolationError(
      'AGENT_CHECKPOINT_UNSAFE',
      `Checkpoint payload on channel "${channel}" exceeds max node limit at ${path}`,
    )
  }
  if (depth > state.maxDepth) {
    throw new AgentPolicyViolationError(
      'AGENT_CHECKPOINT_UNSAFE',
      `Checkpoint payload on channel "${channel}" exceeds max depth at ${path}`,
    )
  }

  if (value === null || value === undefined) return

  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new AgentPolicyViolationError(
        'AGENT_CHECKPOINT_UNSAFE',
        `Checkpoint payload on channel "${channel}" rejects non-integer number at ${path}`,
      )
    }
    return
  }

  if (typeof value === 'boolean') {
    if (!parentKey || !state.approvedBooleanKeys.has(parentKey)) {
      throw new AgentPolicyViolationError(
        'AGENT_CHECKPOINT_UNSAFE',
        `Checkpoint payload on channel "${channel}" rejects unapproved boolean at ${path}`,
      )
    }
    return
  }

  if (typeof value === 'string') {
    if (SECRET_SENTINEL_RE.test(value) || !SAFE_OPAQUE_TOKEN_RE.test(value)) {
      throw new AgentPolicyViolationError(
        'AGENT_CHECKPOINT_UNSAFE',
        `Checkpoint payload on channel "${channel}" rejects free-text or sensitive string at ${path}`,
      )
    }
    return
  }

  if (value instanceof Error) {
    throw new AgentPolicyViolationError(
      'AGENT_CHECKPOINT_UNSAFE',
      `Checkpoint payload on channel "${channel}" rejects raw Error instance at ${path}`,
    )
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      validateCheckpointValue(value[i], channel, `${path}[${i}]`, depth + 1, state)
    }
    return
  }

  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value)
    if (proto !== Object.prototype && proto !== null) {
      throw new AgentPolicyViolationError(
        'AGENT_CHECKPOINT_UNSAFE',
        `Checkpoint payload on channel "${channel}" rejects non-plain object at ${path}`,
      )
    }
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_CHECKPOINT_KEYS.has(normalizeKey(k))) {
        throw new AgentPolicyViolationError(
          'AGENT_CHECKPOINT_UNSAFE',
          `Checkpoint payload on channel "${channel}" forbids key "${k}" at ${path}`,
        )
      }
      validateCheckpointValue(v, channel, `${path}.${k}`, depth + 1, state, k)
    }
    return
  }

  throw new AgentPolicyViolationError(
    'AGENT_CHECKPOINT_UNSAFE',
    `Checkpoint payload on channel "${channel}" rejects unsupported type "${typeof value}" at ${path}`,
  )
}

/** Assert and brand a payload as `CheckpointSafe<T>` for a specific channel. */
export function markCheckpointSafe<T>(
  value: T,
  options: CheckpointSafeValidationOptions = {},
): CheckpointSafe<T> {
  const channel = options.channel ?? 'state'
  validateCheckpointValue(value, channel, '$', 0, {
    nodes: 0,
    maxDepth: options.maxDepth ?? 8,
    maxNodes: options.maxNodes ?? 500,
    approvedBooleanKeys: options.approvedBooleanKeys ?? new Set<string>(),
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
