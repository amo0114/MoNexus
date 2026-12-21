// add-paid-customer-service-v1 (M3a / S-0): Discriminated-union AgentToolRegistry
// permanently banning Tool-L3 and enforcing server-injected identity (design.md §2.5).

import { AgentPolicyViolationError, type AgentActorRole } from './contracts.js'

export interface AgentToolDualProjection<TObservation = unknown, TEvidenceCard = unknown> {
  /** Minimal sanitized observation returned to model. */
  readonly observation: TObservation
  /** Structured evidence card rendered to human operator/buyer UI. */
  readonly evidenceCard: TEvidenceCard
}

export interface AgentToolAuditPolicy {
  readonly recordLatency: boolean
  readonly recordControlledDigest: boolean
  readonly persistPlaintext: false
}

export interface AgentToolDefinitionBase {
  readonly name: string
  readonly version: string
  readonly allowedRoles: readonly AgentActorRole[]
  readonly idempotencyDomain: string
  readonly auditPolicy: AgentToolAuditPolicy
  readonly description: string
}

export interface AgentReadOnlyToolDefinition extends AgentToolDefinitionBase {
  readonly tier: 'Tool-L1'
  readonly sideEffect: 'none'
}

export interface AgentProposeActionToolDefinition extends AgentToolDefinitionBase {
  readonly tier: 'Tool-L2'
  readonly sideEffect: 'proposal_only'
  /** Domain actions that belong to Tool-L3 can NEVER be downgraded to Tool-L2. */
  readonly actionCategory: string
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
 * High-risk Tool-L3 action categories that may NEVER be registered in any model tool
 * catalog, even if wrapped behind a single confirmation flag.
 */
const FORBIDDEN_TOOL_L3_PATTERNS: readonly RegExp[] = [
  /wallet|point_?(?:spend|deduct|refund|adjust|credit|debit)|balance_?mutate/i,
  /deliver_?card|issue_?secret|card_?code|inventory_?(?:write|consume|release)/i,
  /order_?(?:refund|cancel_?direct|edit|price_?override)|direct_?refund|\brefund\b|chargeback|revoke_?entitlement/i,
  /settlement_?(?:execute|payout)|ban_?user|unban_?user|permission_?grant|dispute_?adjudicate/i,
]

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

export function createToolL0EmptyRegistry(): Extract<AgentToolRegistry, { mode: 'none' }> {
  return Object.freeze({ mode: 'none' as const, tools: Object.freeze([]) as readonly [] })
}

export function assertToolL0EmptyRegistry(registry: AgentToolRegistry): asserts registry is Extract<AgentToolRegistry, { mode: 'none' }> {
  if (registry.mode !== 'none' || registry.tools.length !== 0) {
    throw new AgentPolicyViolationError(
      'AGENT_TOOL_L0_MUST_BE_EMPTY',
      'V1 customer service runtime MUST use Tool-L0 empty tool registry (mode="none", tools=[])',
    )
  }
}

/**
 * Validate and register a tool list into a target mode, permanently blocking Tool-L3
 * and any Tool-L3 action disguised as Tool-L2.
 */
export function createAgentToolRegistry(
  mode: AgentToolRegistry['mode'],
  tools: readonly (RegistrableAgentTool | { tier: string; name: string; actionCategory?: string })[] = [],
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
    const tool = raw as RegistrableAgentTool
    const probeText = `${tool.name} ${tool.tier === 'Tool-L2' ? tool.actionCategory : ''}`
    if (FORBIDDEN_TOOL_L3_PATTERNS.some((re) => re.test(probeText))) {
      throw new AgentPolicyViolationError(
        'AGENT_TOOL_L3_FORBIDDEN',
        `Tool "${tool.name}" touches a permanently forbidden Tool-L3 domain and cannot be downgraded to ${tool.tier}`,
      )
    }
    if (!tool.allowedRoles.length) {
      throw new AgentPolicyViolationError(
        'AGENT_TOOL_L3_FORBIDDEN',
        `Tool "${tool.name}" must declare non-empty allowedRoles`,
      )
    }
    if (!tool.idempotencyDomain.trim() || tool.auditPolicy.persistPlaintext !== false) {
      throw new AgentPolicyViolationError(
        'AGENT_AUDIT_PLAINTEXT_FORBIDDEN',
        `Tool "${tool.name}" must declare idempotencyDomain and persistPlaintext=false`,
      )
    }
    if (seenNames.has(tool.name)) {
      throw new AgentPolicyViolationError(
        'AGENT_TOOL_L3_FORBIDDEN',
        `Duplicate tool registration "${tool.name}"`,
      )
    }
    seenNames.add(tool.name)
    validated.push(tool)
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
