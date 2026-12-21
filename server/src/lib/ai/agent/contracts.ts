// add-paid-customer-service-v1 (M3a / S-0): Domain-agnostic Agent infrastructure
// contract ports & V1 safety guards (design.md §2.5 & §2.7).
//
// Red lines:
// - ZERO imports from `server/src/modules/*` (enforced by architecture-rules.mjs).
// - ZERO domain-specific customer-service fields, lock slots, or product SQL.
// - ZERO new database tables or external runtime dependencies.

export type AgentActorRole = 'buyer' | 'merchant_owner' | 'merchant_staff' | 'admin' | 'system'

export type AgentToolTier = 'Tool-L0' | 'Tool-L1' | 'Tool-L2' | 'Tool-L3'

export type AgentWorkflowStatus =
  | 'running'
  | 'waiting_confirmation'
  | 'completed'
  | 'cancelled'
  | 'failed'
  | 'failed_unknown_requires_human'

/**
 * Domain-agnostic in-memory context budget report (zero message prose, zero DB persistence).
 */
export interface AgentContextBudgetReport {
  policyVersion: string
  maxContextChars: number
  maxInputTokens: number
  reservedOutputTokens: number
  safetyMarginTokens: number
  estimatedInputTokens: number
  finalContextChars: number
  truncated: boolean
  omittedSections: readonly string[]
  droppedHistoricalTurns: number
  droppedKnowledgeItems: number
}

export interface AgentContextBudgetPort<TContextInput, TProjected> {
  readonly policyVersion: string
  projectWithinBudget(input: TContextInput): {
    projected: TProjected
    report: AgentContextBudgetReport
    exceedsHardCap: boolean
  }
}

/**
 * Domain-agnostic governance snapshot binding scope epochs & referenced logical keys
 * (pure integers & opaque logical keys; zero plaintext).
 */
export interface AgentReferencedMemoryKey {
  readonly scope: string
  readonly purpose: string
  readonly category: string
  readonly memoryKey: string
  readonly keyDeletionVersion: number
}

export interface AgentMemoryGovernanceSnapshot {
  readonly globalConsentEpoch: number
  readonly globalMemoryGeneration: number
  readonly tenantConsentEpoch?: number | null
  readonly tenantMemoryGeneration?: number | null
  readonly principalOwnerEpoch?: number | null
  readonly referencedMemoryKeys: readonly AgentReferencedMemoryKey[]
}

/**
 * Read-only port contract for short-term structured working state (V2 activation only).
 */
export interface AgentShortTermMemoryPort<TWorkingState> {
  readWorkingState(runId: string): Promise<TWorkingState | null>
}

/**
 * Read-only port contract for scoped long-term preference hints (V2 activation only).
 */
export interface AgentLongTermMemoryReadPort<TQuery, THint> {
  readAuthorizedHints(query: TQuery): Promise<{
    hints: readonly THint[]
    governanceSnapshot: AgentMemoryGovernanceSnapshot
  }>
}

/**
 * V1 runtime guard options ensuring zero rolling-summary calls (including ephemeral
 * unpersisted summaries) and zero long-term memory reads/writes.
 */
export interface AgentV1MemoryFeatureFlags {
  rollingSummaryEnabled?: boolean
  ephemeralSummaryEnabled?: boolean
  longTermMemoryReadEnabled?: boolean
  longTermMemoryWriteEnabled?: boolean
}

export class AgentPolicyViolationError extends Error {
  constructor(
    public readonly code:
      | 'AGENT_TOOL_L3_FORBIDDEN'
      | 'AGENT_TOOL_L0_MUST_BE_EMPTY'
      | 'AGENT_UNTRUSTED_IDENTITY_ARG'
      | 'AGENT_CHECKPOINT_UNSAFE'
      | 'AGENT_AUDIT_PLAINTEXT_FORBIDDEN'
      | 'AGENT_V1_ROLLING_SUMMARY_FORBIDDEN'
      | 'AGENT_V1_LONG_TERM_MEMORY_FORBIDDEN',
    message: string,
  ) {
    super(message)
    this.name = 'AgentPolicyViolationError'
  }
}

/** Hard startup/runtime guard banning rolling summaries (including unpersisted) in V1. */
export function assertV1NoRollingSummary(flags?: Pick<AgentV1MemoryFeatureFlags, 'rollingSummaryEnabled' | 'ephemeralSummaryEnabled'>): void {
  if (flags?.rollingSummaryEnabled || flags?.ephemeralSummaryEnabled) {
    throw new AgentPolicyViolationError(
      'AGENT_V1_ROLLING_SUMMARY_FORBIDDEN',
      'V1 agent runtime forbids rolling summary model calls (including ephemeral unpersisted summaries)',
    )
  }
}

/** Hard startup/runtime guard banning long-term memory reads and writes in V1. */
export function assertV1NoLongTermMemory(flags?: Pick<AgentV1MemoryFeatureFlags, 'longTermMemoryReadEnabled' | 'longTermMemoryWriteEnabled'>): void {
  if (flags?.longTermMemoryReadEnabled || flags?.longTermMemoryWriteEnabled) {
    throw new AgentPolicyViolationError(
      'AGENT_V1_LONG_TERM_MEMORY_FORBIDDEN',
      'V1 agent runtime forbids long-term memory reads and writes',
    )
  }
}
