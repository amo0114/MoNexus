# `customerServiceAi` Module

Top-level consumer implementing the restricted Paid Customer Service AI runtime
(`AI-R03-EX1`, `openspec/changes/add-paid-customer-service-v1/`).

## Module Boundaries (Zero AG-05 Cycles)

- **Top-level leaf consumer**: NO other business module may import `customerServiceAi`.
- **Unidirectional dependencies**: consumes `lib/pgRowLeaseWorker`, `lib/ai/*`
  (`systemTask`, `csCircuitBreaker`, `csLexicalRetrieval`, `csPolicyCore`, `agent/*`),
  `customerServiceBilling`, `merchantCustomerService`, `customerServiceTasks`,
  `preSales`, `support`, `notifications`, `accountGovernance`, `merchantGovernance`, `legal`.
- **Tool-L0 strict**: `LinearCsPipelineOrchestrator` asserts an empty `Tool-L0` registry,
  zero rolling summary calls (including ephemeral unpersisted summaries), and zero long-term
  memory reads/writes at construction time.
- **Physical separation**: `outboundGate.ts` scans full untruncated text and after-sales
  order secrets in memory and returns ONLY a boolean safety verdict; `projectionAiContext.ts`
  never queries S-tier columns (`DeliveryRecord`, `InventoryItem`, `purchaseFormAnswers`,
  `User.email`) or wallet balances.

## Process Role Contract

| `PROCESS_ROLE` | `customerServiceAi` Worker | `cs-ai-task-reaper` Cron |
|---|---|---|
| `api` | Disabled | Disabled |
| `all` | Disabled | Enabled |
| `worker` | Enabled (unless `AI_OUTBOUND_HARD_DISABLED=true`) | Enabled (even when hard-disabled) |

For local development with the AI worker active, start a dedicated worker process with
`PROCESS_ROLE=worker` alongside the API server.

## Lock Order & Checkpoints

- **Worker `claimNext()`**: short transaction holding ONLY Slot 8 (`FOR UPDATE SKIP LOCKED`),
  committed before pre-checks or outbound HTTP calls.
- **Deterministic suppression write-back**: `Slot 5 (EX) -> Slot 8 (EX)`.
- **Checkpoint ② (`runSystemAiTask`)**:
  `Slot -1 (Platform -> Merchant budget EX) -> [1 Order SH] -> 2..7 SH -> 8 AiTask EX -> 9 (merchant:<id> -> merchant_burn:<id> -> platform)`.
- **Checkpoint ② burn governance tx**: `4 SH -> 6 SH -> 7 SH -> 9 (merchant_burn:<id> EX)`.
- **Checkpoint ③ atomic publish**:
  `[1 Order SH] -> 2 SH -> 3 SH -> 4 SH -> 5 EX -> 6 SH -> 7 EX (PeriodGroup -> Entitlement) -> 8 EX -> 9 (merchant:<id> SH -> merchant_burn:<id> EX -> platform SH)`.
- **`cs-ai-task-reaper` (Branches 4 & 5)**: `Slot 5 (EX) -> Slot 8 (EX)`.
