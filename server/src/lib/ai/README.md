# lib/ai — AI runtime (SPEC-AI-001)

Contract: `docs/specs/ai-foundation.md` (v1.4.1). Current consumers: `modules/catalog/contentCopilot` (SPEC-AI-PRODUCT-001), `modules/catalog/draftAssistant` (SPEC-AI-PRODUCT-002), and `modules/merchant/agent` (SPEC-MERCHANT-AGENT-001).

`modules/catalog/draftAssistant` adds creation-time extraction under the same product Copilot flag/quota; `product_draft` targets identify the actor's pending form, never a placeholder business row. Paid customer service (`openspec/changes/add-paid-customer-service-v1/`) adds schema columns in M1 (partially read by `preSales/core.ts` and `support/core.ts` for enqueue checks); its runtime extensions are planned for Phase 1 (M2) and Phase 2 (M3) below.

## Red lines

- AI never writes business tables, except the narrowly scoped `AI-R03-EX1` customer-service public-message exception in `SPEC-AI-001 §3.4` (published by deterministic CS services after three-checkpoint verification; never by model tools). Metadata writes go to `AiGeneration` (no prompt / input / output columns, ever; `AI-R20`).
- Prices, inventory, points, checkout versions, order state, settlement, RBAC/MFA/ownership and organic ranking are never decided by AI (`SPEC-AI-001 §3.2`).
- No retries, model switching, fallback chains or model routers. A failed call is a failed call; manual paths keep working (`AI-R05`).
- Infrastructure boundary (`scripts/architecture-rules.mjs`): files under `server/src/lib/ai/` MUST NOT import from `server/src/modules/*`.

## Adding an AI feature

1. Write its spec first (projection, output schema, validator, permissions, flag).
2. Build model input only through a projection file that calls `markAiSafe` on an explicitly constructed allowlist — never Prisma entities, API DTOs or `JSON.stringify(entity)`. `markAiSafe` may only be called from projection files.
3. Projection tests must use `src/__tests__/aiProjection.ts`: sentinel leak, key-path allowlist, unknown preserved, truncation, and an integration test proving 404 before any provider call.
4. Call the model only through `runAiGeneration` / `runAiTask` (flags, quota, in-flight dedupe, timeout, metadata, metrics).
5. Bind prompt, projection, schema and call parameters to a `promptVersion` constant; changing them or the model requires an offline `Test-L3` eval run.

## Implemented files (12 non-test `.ts` files)

| File | Role |
| --- | --- |
| `safe.ts` | `AiSafe<T>` compile-time brand and `markAiSafe` |
| `protocol.ts` | Wire protocol enums (`openai_responses`, `openai_chat`, `anthropic_messages`), output/reasoning modes, static `structuredSystem` builder |
| `endpoint.ts` | HTTPS base URL validation, DNS pinning + public-IP SSRF guard (`undici@7.30.2` dispatcher), no redirects |
| `credentialsCrypto.ts` | AES-256-GCM encryption/decryption for `AiRuntimeConfig` API keys using `AI_CREDENTIALS_ENC_KEY` |
| `runtimeConfig.ts` | `resolveAiRuntimeConfig`, `getAiRuntimeConfig` (DB-over-env with fail-closed `credentialError`), `aiProductCopilotEnabled`, `aiMerchantAgentEnabled` |
| `provider.ts` | `LlmProvider` interface, `LlmError` / `LlmErrorDetail`, bounded `repeated_json` `parseStructuredText`, `getLlmProvider`, test override |
| `openaiProvider.ts` | OpenAI Responses adapter (`store: false`, `maxRetries: 0`); the only file allowed to import `openai@7.28.0` |
| `compatibleProvider.ts` | OpenAI Chat Completions & Anthropic Messages adapters over guarded fetch (2 MiB cap, `maxRetries: 0`) + Anthropic connection probe |
| `featurePolicy.ts` | Feature registry (`product_content_copilot`, `merchant_operations_agent`), per-feature role quota lookup, effective reasoning mode |
| `task.ts` | Controlled multi-step / single-step run container `runAiTask` (shared deadline, per-actor advisory-lock daily quota, `AiGeneration` lifecycle, metrics) |
| `generation.ts` | Single-shot wrapper `runAiGeneration`, HMAC `computeAiInputHash` / `computeAiAgentRunInputHash`, applied-field telemetry |
| `metrics.ts` | `monexus_ai_*` Prometheus metrics (`generation_total`, `generation_duration_seconds`, `tokens_total`, `validation_rejections_total`, `output_compat_total`) |

*(Unit tests in this directory: `endpoint.test.ts`, `openaiProvider.test.ts`, `compatibleProvider.test.ts`.)*

## Planned extensions (M2 / M3 — NOT yet implemented)

- **Phase 1 (M2a)**: Process-level hard kill-switch `AI_OUTBOUND_HARD_DISABLED` wired into `config/index.ts`, `runtimeConfig.ts`, `provider.ts` (`getLlmProvider`), and `task.ts` (`runAiTask`) above DB config (and `customerServiceBilling` new purchase/renewal/trial delivery eligibility).
- **Phase 1 (M2b)**: `csQuota.ts` (platform → merchant two-tier advisory-lock daily quota for `customer_service_draft` & `customer_service_preview`, including legacy `pending` rows), `csCircuitBreaker.ts` (pure-infra shared circuit breaker reading/writing M1 `CustomerServiceAiCircuitState` — covering `platform`, `merchant:<id>`, and `merchant_burn:<id>` scopes — with zero reverse imports into `modules/*`), and `csLexicalRetrieval.ts` (pure-function zero-extension app-layer CJK unigram+bigram + ASCII token query-coverage scorer shared by M2b 3-case preview and M3b runtime, zero DB/module/LLM imports); verify zero outbound on draft/preview when `AI_OUTBOUND_HARD_DISABLED=true`.
- **Phase 2 (M3a)**: `agent/` pure TypeScript seam contracts (`contracts.ts`, `checkpoint.ts`, `tools.ts`, `confirmation.ts`, `audit.ts`, `orchestrator.ts` — `CheckpointSafe<T>`, discriminated-union `AgentToolRegistry` banning `Tool-L3`, `AgentConfirmationGate`, zero-plaintext `AgentToolCallAuditPort`, `AgentOrchestrator`, zero business-module imports).
- **Phase 2 (M3b)**: `runSystemAiTask` (`Slot -1 → [1]..9` atomic outbound-permit linearization for background customer-service auto-reply including 3-scope circuit verification & `half_open` probe CAS, extending `AI_OUTBOUND_HARD_DISABLED` coverage to `runSystemAiTask` & CS worker for full 5-entry verification) and configurable `store: false` for `openai_chat` in `compatibleProvider.ts`.
