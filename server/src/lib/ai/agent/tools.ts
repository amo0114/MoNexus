// add-paid-customer-service-v1 (M3a / S-0 / P1-11): Discriminated-union AgentToolRegistry
// permanently banning Tool-L3 via closed positive capability allowlists, requiring dual-projection
// declarations, and enforcing recursive server-injected identity (design.md §2.5).

import { AgentPolicyViolationError, type AgentActorRole } from './contracts.js'

export interface AgentToolDualProjection<TObservation = unknown, TEvidenceCard = unknown> {
  /** Minimal sanitized observation returned to model. */
  readonly observation: TObservation
  /** Structured evidence card rendered to human operator/buyer UI. */
  readonly evidenceCard: TEvidenceCard
}

/** Mandatory registration contract proving every tool separates model observation from human evidence card. */
export interface AgentToolDualProjectionContract {
  readonly observationSchemaId: string
  readonly evidenceCardSchemaId: string
  readonly stripsSecretFields: true
}

export interface AgentToolAuditPolicy {
  readonly recordLatency: boolean
  readonly recordControlledDigest: boolean
  readonly persistPlaintext: false
}

/**
 * Closed positive allowlist of read-only domains permitted for Tool-L1 (default-deny).
 * Excludes raw delivery secrets, inventory codes, wallet ledgers, and private credentials.
 */
export const ALLOWED_TOOL_L1_READ_DOMAINS = [
  'catalog_public',
  'knowledge_published',
  'order_summary_redacted',
  'merchant_metrics_summary',
  'conversation_metadata',
  'quality_report_aggregate',
] as const

export type AllowedToolL1ReadDomain = (typeof ALLOWED_TOOL_L1_READ_DOMAINS)[number]

/**
 * Closed positive allowlist of proposal-only action categories permitted for Tool-L2 (default-deny).
 * High-risk Tool-L3 domains (wallet/points mutation, refund execution, card/inventory delivery,
 * order price override, settlement payout, user ban, permission grant, dispute adjudication)
 * are unrepresentable here and rejected by default.
 */
export const ALLOWED_TOOL_L2_ACTION_CATEGORIES = [
  'draft_order_proposal',
  'draft_renewal_proposal',
  'draft_refund_request_proposal',
  'draft_listing_proposal',
  'draft_price_proposal',
  'draft_restock_proposal',
  'draft_dispute_evidence_pack',
  'draft_risk_flag_proposal',
] as const

export type AllowedToolL2ActionCategory = (typeof ALLOWED_TOOL_L2_ACTION_CATEGORIES)[number]

const ALLOWED_TOOL_L1_SET = new Set<string>(ALLOWED_TOOL_L1_READ_DOMAINS)
const ALLOWED_TOOL_L2_SET = new Set<string>(ALLOWED_TOOL_L2_ACTION_CATEGORIES)
const SAFE_TOOL_NAME_RE = /^[a-z][a-z0-9_]{1,63}$/
const SAFE_SCHEMA_ID_RE = /^[a-z][a-z0-9._:/-]{1,63}$/

export interface AgentToolDefinitionBase {
  readonly name: string
  readonly version: string
  readonly allowedRoles: readonly AgentActorRole[]
  readonly idempotencyDomain: string
  readonly auditPolicy: AgentToolAuditPolicy
  readonly dualProjection: AgentToolDualProjectionContract
  readonly description: string
}

export interface AgentReadOnlyToolDefinition extends AgentToolDefinitionBase {
  readonly tier: 'Tool-L1'
  readonly sideEffect: 'none'
  readonly readDomain: AllowedToolL1ReadDomain
}

export interface AgentProposeActionToolDefinition extends AgentToolDefinitionBase {
  readonly tier: 'Tool-L2'
  readonly sideEffect: 'proposal_only'
  /** Must belong to the closed positive `ALLOWED_TOOL_L2_ACTION_CATEGORIES` allowlist. */
  readonly actionCategory: AllowedToolL2ActionCategory
}

export type RegistrableAgentTool = AgentReadOnlyToolDefinition | AgentProposeActionToolDefinition

/**
 * Discriminated union registry contract:
 * - `mode: 'none'` (Tool-L0): strictly empty tools tuple — ONLY mode permitted for V1 CS runtime.
 * - `mode: 'read_only'` (Tool-L1): read-only tools only.
 * - `mode: 'propose_action'` (Tool-L2): read-only + proposal-only tools (never direct business writes).
 * Tool-L3 is unrepresentable in the type system AND rejected at runtime.
 */
export type AgentToolRegistry =
  | { readonly mode: 'none'; readonly tools: readonly [] }
  | { readonly mode: 'read_only'; readonly tools: readonly AgentReadOnlyToolDefinition[] }
  | { readonly mode: 'propose_action'; readonly tools: readonly RegistrableAgentTool[] }

/**
 * Defense-in-depth forbidden token segments on tool names (split on `_`/`-`/whitespace so
 * aliases like `refund_order`, `direct_credit`, `issue_card`, `mutate_wallet` are ALWAYS caught!).
 */
const FORBIDDEN_TOOL_L3_NAME_TOKENS = new Set([
  'wallet',
  'point',
  'points',
  'balance',
  'spend',
  'deduct',
  'credit',
  'debit',
  'refund',
  'chargeback',
  'payout',
  'settlement',
  'deliver',
  'delivery',
  'card',
  'secret',
  'inventory',
  'revoke',
  'ban',
  'unban',
  'permission',
  'privilege',
  'adjudicate',
  'override',
  'close',
  'cancel',
  'execute',
  'mutate',
  'write',
])

const SERVER_IDENTITY_FIELDS_NORMALIZED = new Set([
  'actoruserid',
  'userid',
  'buyeruserid',
  'merchantid',
  'owneruserid',
  'adminuserid',
  'effectiverole',
  'actorrole',
  'tenantid',
  'initiatoruserid',
  'approveruserid',
])

function normalizeFieldName(key: string): string {
  return key.replace(/[_-]/g, '').toLowerCase()
}

function hasForbiddenToolL3NameToken(name: string): boolean {
  const segments = name.toLowerCase().split(/[_\-\s.]+/).filter(Boolean)
  return segments.some((seg) => FORBIDDEN_TOOL_L3_NAME_TOKENS.has(seg))
}

export function createToolL0EmptyRegistry(): Extract<AgentToolRegistry, { mode: 'none' }> {
  return Object.freeze({ mode: 'none' as const, tools: Object.freeze([]) as readonly [] })
}

export function assertToolL0EmptyRegistry(
  registry: AgentToolRegistry,
): asserts registry is Extract<AgentToolRegistry, { mode: 'none' }> {
  if (registry.mode !== 'none' || registry.tools.length !== 0) {
    throw new AgentPolicyViolationError(
      'AGENT_TOOL_L0_MUST_BE_EMPTY',
      'V1 customer service runtime MUST use Tool-L0 empty tool registry (mode="none", tools=[])',
    )
  }
}

/**
 * Validate and register a tool list into a target mode using closed positive allowlists,
 * permanently blocking Tool-L3, unknown categories/aliases, and missing dual-projection contracts.
 */
export function createAgentToolRegistry(
  mode: AgentToolRegistry['mode'],
  tools: readonly (
    | RegistrableAgentTool
    | (Partial<AgentToolDefinitionBase> & {
        tier: string
        name: string
        sideEffect?: string
        readDomain?: string
        actionCategory?: string
      })
  )[] = [],
): AgentToolRegistry {
  if (mode === 'none') {
    if (tools.length > 0) {
      throw new AgentPolicyViolationError(
        'AGENT_TOOL_L0_MUST_BE_EMPTY',
        'Cannot register any tool in a Tool-L0 (mode="none") registry',
      )
    }
    return createToolL0EmptyRegistry()
  }

  const seenNames = new Set<string>()
  const validated: RegistrableAgentTool[] = []

  for (const raw of tools) {
    if (raw.tier === 'Tool-L3' || (raw.tier !== 'Tool-L1' && raw.tier !== 'Tool-L2')) {
      throw new AgentPolicyViolationError(
        'AGENT_TOOL_L3_FORBIDDEN',
        `Tool "${raw.name}" with tier "${raw.tier}" is permanently forbidden from model tool registries`,
      )
    }
    if (mode === 'read_only' && raw.tier !== 'Tool-L1') {
      throw new AgentPolicyViolationError(
        'AGENT_TOOL_L3_FORBIDDEN',
        `Tool "${raw.name}" (${raw.tier}) cannot be registered in a read_only (Tool-L1) registry`,
      )
    }
    if (!SAFE_TOOL_NAME_RE.test(raw.name)) {
      throw new AgentPolicyViolationError(
        'AGENT_TOOL_L3_FORBIDDEN',
        `Tool name "${raw.name}" must match snake_case identifier format`,
      )
    }
    if (hasForbiddenToolL3NameToken(raw.name)) {
      throw new AgentPolicyViolationError(
        'AGENT_TOOL_L3_FORBIDDEN',
        `Tool "${raw.name}" contains a permanently forbidden Tool-L3 action token`,
      )
    }

    if (raw.tier === 'Tool-L1') {
      if (raw.sideEffect !== 'none') {
        throw new AgentPolicyViolationError(
          'AGENT_TOOL_L3_FORBIDDEN',
          `Tool-L1 "${raw.name}" must declare sideEffect="none"`,
        )
      }
      if (!raw.readDomain || !ALLOWED_TOOL_L1_SET.has(raw.readDomain)) {
        throw new AgentPolicyViolationError(
          'AGENT_TOOL_L3_FORBIDDEN',
          `Tool-L1 "${raw.name}" readDomain "${raw.readDomain ?? ''}" is not in closed positive allowlist`,
        )
      }
    } else {
      if (raw.sideEffect !== 'proposal_only') {
        throw new AgentPolicyViolationError(
          'AGENT_TOOL_L3_FORBIDDEN',
          `Tool-L2 "${raw.name}" must declare sideEffect="proposal_only"`,
        )
      }
      if (!raw.actionCategory || !ALLOWED_TOOL_L2_SET.has(raw.actionCategory)) {
        throw new AgentPolicyViolationError(
          'AGENT_TOOL_L3_FORBIDDEN',
          `Tool-L2 "${raw.name}" actionCategory "${raw.actionCategory ?? ''}" is not in closed positive allowlist`,
        )
      }
    }

    const tool = raw as RegistrableAgentTool
    if (!Array.isArray(tool.allowedRoles) || !tool.allowedRoles.length) {
      throw new AgentPolicyViolationError(
        'AGENT_TOOL_L3_FORBIDDEN',
        `Tool "${tool.name}" must declare non-empty allowedRoles`,
      )
    }
    if (!tool.idempotencyDomain?.trim() || tool.auditPolicy?.persistPlaintext !== false) {
      throw new AgentPolicyViolationError(
        'AGENT_AUDIT_PLAINTEXT_FORBIDDEN',
        `Tool "${tool.name}" must declare idempotencyDomain and persistPlaintext=false`,
      )
    }
    // Mandatory dual-projection contract validation (P1-11):
    const dp = tool.dualProjection as Partial<AgentToolDualProjectionContract> | undefined
    if (
      !dp
      || dp.stripsSecretFields !== true
      || typeof dp.observationSchemaId !== 'string'
      || !SAFE_SCHEMA_ID_RE.test(dp.observationSchemaId)
      || typeof dp.evidenceCardSchemaId !== 'string'
      || !SAFE_SCHEMA_ID_RE.test(dp.evidenceCardSchemaId)
    ) {
      throw new AgentPolicyViolationError(
        'AGENT_TOOL_L3_FORBIDDEN',
        `Tool "${tool.name}" must declare a valid AgentToolDualProjectionContract with stripsSecretFields=true`,
      )
    }
    if (seenNames.has(tool.name)) {
      throw new AgentPolicyViolationError(
        'AGENT_TOOL_L3_FORBIDDEN',
        `Duplicate tool registration "${tool.name}"`,
      )
    }
    seenNames.add(tool.name)

    // P2-R2-01: Deeply copy and recursively freeze every registered tool definition and nested
    // contract so caller-side mutation after registration can NEVER alter tier/action/dualProjection!
    const frozenRoles = Object.freeze([...tool.allowedRoles])
    const frozenAudit: AgentToolAuditPolicy = Object.freeze({
      recordLatency: Boolean(tool.auditPolicy.recordLatency),
      recordControlledDigest: Boolean(tool.auditPolicy.recordControlledDigest),
      persistPlaintext: false as const,
    })
    const frozenDualProjection: AgentToolDualProjectionContract = Object.freeze({
      observationSchemaId: dp.observationSchemaId,
      evidenceCardSchemaId: dp.evidenceCardSchemaId,
      stripsSecretFields: true as const,
    })

    if (tool.tier === 'Tool-L1') {
      validated.push(
        Object.freeze({
          tier: 'Tool-L1' as const,
          sideEffect: 'none' as const,
          readDomain: tool.readDomain,
          name: tool.name,
          version: tool.version,
          allowedRoles: frozenRoles,
          idempotencyDomain: tool.idempotencyDomain,
          auditPolicy: frozenAudit,
          dualProjection: frozenDualProjection,
          description: tool.description,
        }),
      )
    } else {
      validated.push(
        Object.freeze({
          tier: 'Tool-L2' as const,
          sideEffect: 'proposal_only' as const,
          actionCategory: tool.actionCategory,
          name: tool.name,
          version: tool.version,
          allowedRoles: frozenRoles,
          idempotencyDomain: tool.idempotencyDomain,
          auditPolicy: frozenAudit,
          dualProjection: frozenDualProjection,
          description: tool.description,
        }),
      )
    }
  }

  if (mode === 'read_only') {
    return Object.freeze({
      mode: 'read_only' as const,
      tools: Object.freeze(validated as AgentReadOnlyToolDefinition[]),
    })
  }
  return Object.freeze({
    mode: 'propose_action' as const,
    tools: Object.freeze(validated),
  })
}

/**
 * Enforce server-injected identity: recursively reject any model-supplied argument
 * object/array that attempts to specify caller identity or tenant fields.
 */
export function assertNoModelSuppliedIdentityArgs(modelArgs: unknown, depth = 0): void {
  if (depth > 12) {
    throw new AgentPolicyViolationError(
      'AGENT_UNTRUSTED_IDENTITY_ARG',
      'Model tool arguments exceed maximum nesting depth',
    )
  }
  if (!modelArgs || typeof modelArgs !== 'object') return
  if (Array.isArray(modelArgs)) {
    for (const item of modelArgs) {
      assertNoModelSuppliedIdentityArgs(item, depth + 1)
    }
    return
  }
  for (const [key, val] of Object.entries(modelArgs as Record<string, unknown>)) {
    if (SERVER_IDENTITY_FIELDS_NORMALIZED.has(normalizeFieldName(key))) {
      throw new AgentPolicyViolationError(
        'AGENT_UNTRUSTED_IDENTITY_ARG',
        `Model tool arguments must not supply server-owned identity field "${key}"`,
      )
    }
    if (val && typeof val === 'object') {
      assertNoModelSuppliedIdentityArgs(val, depth + 1)
    }
  }
}
