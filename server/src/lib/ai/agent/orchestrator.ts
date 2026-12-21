// add-paid-customer-service-v1 (M3a / S-0): Domain-agnostic AgentOrchestrator port
// implemented by V1 `customerServiceAi/linearCsPipeline.ts` (Tool-L0) and future V2 graphs.

import type { AgentV1MemoryFeatureFlags } from './contracts.js'
import type { AgentToolRegistry } from './tools.js'

export interface AgentOrchestratorMetadata {
  readonly orchestratorId: string
  readonly version: string
  readonly toolRegistry: AgentToolRegistry
  readonly memoryFlags?: AgentV1MemoryFeatureFlags
}

export interface AgentOrchestrator<TInput, TOutput> {
  readonly metadata: AgentOrchestratorMetadata
  execute(input: TInput, signal?: AbortSignal): Promise<TOutput>
}
