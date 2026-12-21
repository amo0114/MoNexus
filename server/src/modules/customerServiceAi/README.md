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

## Operations, Alerts & Incident Runbook

### Prometheus Alerts (`docs/operations/background-alerts.rules.yml`)

| Alert | Signal | Primary Cause & First Check |
|---|---|---|
| `MoNexusCsAiQueueBacklog` | Fresh (`<180s`) `monexus_cs_ai_queue_backlog{state="pending_due"} >= 50` (5m) | Surge in buyer messages, slow upstream LLM responses, or insufficient `PROCESS_ROLE=worker` concurrency. Refreshed on BOTH reaper cron and `/api/metrics` (10s cache). |
| `MoNexusCsAiQueueUnclaimed` | Fresh (`<180s`) `monexus_cs_ai_queue_oldest_due_age_seconds > 120` with `pending_due > 0` (3m) | `PROCESS_ROLE=worker` replica absent/stopped, DB connectivity issue, or `AI_OUTBOUND_HARD_DISABLED=true` while old pending tasks remain. |
| `MoNexusCsAiWorkerAbsent` | `monexus_cs_ai_worker_expected == 1` and `monexus_cs_ai_worker_heartbeat_timestamp_seconds` absent or stale `> 120s` (2m) | All `PROCESS_ROLE=worker` replicas missing or stuck while CS AI is enabled and not hard-disabled. |
| `MoNexusCsAiHighErrorRate` | Cross-replica `AI_ERROR_RATE_PROMQL > 0.2` with `>= 20` calls (5m) | Upstream AI provider outage, invalid key/model, or gateway misconfiguration. |
| `MoNexusCsAiUsageMissing` | `monexus_cs_ai_usage_missing_total` `>= 5` (15m) | Provider returned completions with `NULL` input/output tokens (recorded separately; never treated as zero cost). |
| `MoNexusCsAiBurnBreakerTripped` | `monexus_cs_ai_burn_breaker_trips_total` `> 0` (15m) | A merchant hit abnormal sliding-window quota burn; owner alert emitted and AI paused for that shop. |
| `MoNexusCronStale{job="cs-ai-task-reaper"}` | Reaper cron > 3 intervals stale | `server-worker` (`PROCESS_ROLE=worker` or `all`) not running or stuck `CronLease`. |

### Distinguishing Normal Off-State vs Hard-Disable vs Worker Outage

| State | `customerServiceAiEnabled` | `AI_OUTBOUND_HARD_DISABLED` | Expected Queue & Metric Signature |
|---|---|---|---|
| **Normal Disabled** | `false` | `false` | API enqueues **0** new tasks; `pending_due == 0`, `oldest_due_age_seconds == 0`, no alerts fire. |
| **Emergency Hard-Disable** | `true` or `false` | `true` | API refuses new AI enqueues (`503 CS_AI_HARD_DISABLED` on billing); `worker` claims **0** tasks; **`cs-ai-task-reaper` stays running** so in-flight leased tasks expire cleanly into `failed_terminal` and escalate conversations to `waiting_human`. |
| **Worker Outage** | `true` | `false` | API keeps enqueuing tasks (`pending_due` and `oldest_due_age_seconds` rise steadily) while `monexus_cs_ai_worker_inflight == 0` and no provider errors occur → `MoNexusCsAiQueueUnclaimed` fires within ~5 min. Restore `PROCESS_ROLE=worker` replica. |

### Manual Recovery & Safety Red Lines

1. **NEVER replay or re-enqueue `aiGenerationId IS NOT NULL` tasks**:
   - Any `CustomerServiceAiTask` in `failed_terminal` with `lastOutcomeCode = 'outbound_outcome_unknown'` (Branch 4) ALREADY persisted an `AiGeneration` before the crash/timeout/shutdown. The upstream provider may have accepted and billed that request.
   - Operators MUST NOT reset its `status` back to `pending` or manually resend it; the reaper has already transitioned eligible open conversations to `waiting_human` for human agent takeover.
2. **`merchant_burn:<merchantId>` Circuit Reset**:
   - Confirm the spike was legitimate (not bot abuse or misconfigured client loops) via `CustomerServiceQuotaLedger` and admin metrics (`GET /api/admin/customer-service/circuit-states`).
   - Reset ONLY through the MFA-protected admin endpoint `POST /api/admin/customer-service/circuit-states/:scope/reset` (with `:scope` set to `merchant_burn:<merchantId>`, URL-encoded as `merchant_burn%3A<merchantId>`, and JSON body `{ "reason": "<operator audit reason>" }`); resetting the circuit NEVER auto-reopens `csPaidPurchaseMode` or overrides `aiPaused`.
3. **Emergency Outbound Stop**:
   - Set `AI_OUTBOUND_HARD_DISABLED=true` on BOTH `server` (`PROCESS_ROLE=api`) and `server-worker` (`PROCESS_ROLE=worker`) and restart; keep `server-worker` alive so `cs-ai-task-reaper` finishes draining expired leases into `waiting_human`.
