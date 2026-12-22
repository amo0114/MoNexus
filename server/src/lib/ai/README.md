# lib/ai — AI runtime (SPEC-AI-001)

Contract: `docs/specs/ai-foundation.md` (v1.4.1). Current consumers: `modules/catalog/contentCopilot` (SPEC-AI-PRODUCT-001), `modules/catalog/draftAssistant` (SPEC-AI-PRODUCT-002), `modules/merchant/agent` (SPEC-MERCHANT-AGENT-001), `modules/customerServiceBilling` (M2a hard kill-switch + runtime config), and `modules/merchantCustomerService` (M2b free AI draft assist, 3-case preview gate, lexical retrieval & circuit governance).

Paid customer service (`openspec/changes/add-paid-customer-service-v1/`) now includes M2a/M2b runtime primitives below; Phase 2 (M3) adds the `agent/` pure TypeScript seam contracts and `runSystemAiTask`.

## Red lines

- AI never writes business tables, except the narrowly scoped `AI-R03-EX1` customer-service public-message exception in `SPEC-AI-001 §3.4` (published by deterministic CS services after three-checkpoint verification; never by model tools). Metadata writes go to `AiGeneration` (no prompt / input / output columns, ever; `AI-R20`).
- Prices, inventory, points, checkout versions, order state, settlement, RBAC/MFA/ownership and organic ranking are never decided by AI (`SPEC-AI-001 §3.2`).
- No retries, model switching, fallback chains or model routers. A failed call is a failed call; manual paths keep working (`AI-R05`).
- Infrastructure boundary (`scripts/architecture-rules.mjs`): files under `server/src/lib/ai/` MUST NOT import from `server/src/modules/*`.
- Hard kill-switch (`AI_OUTBOUND_HARD_DISABLED`, default `false`): overrides DB `AiRuntimeConfig` across feature flags, `getLlmProvider` (before test overrides), `createAiFetch`, `runAiTask`, `runCsFreeAiTask`, admin connection probe, and CS billing new-purchase/trial eligibility.

## Adding an AI feature

1. Write its spec first (projection, output schema, validator, permissions, flag).
2. Build model input only through a projection file (`*AiContext.ts` / `projection.ts`) that calls `markAiSafe` on an explicitly constructed allowlist — never Prisma entities, API DTOs or `JSON.stringify(entity)`. `markAiSafe` may only be called from projection files.
3. Projection tests must use `src/__tests__/aiProjection.ts`: sentinel leak, key-path allowlist, unknown preserved, truncation, and an integration test proving fail-closed behavior before any provider call.
4. Call the model only through `runAiGeneration` / `runAiTask` / `runCsFreeAiTask` (flags, quota, in-flight dedupe, timeout, metadata, metrics).
5. Bind prompt, projection, schema and call parameters to a `promptVersion` constant; changing them or the model requires an offline `Test-L3` eval run.

## Implemented files (16 non-test `.ts` files)

| File | Role |
| --- | --- |
| `safe.ts` | `AiSafe<T>` compile-time brand and `markAiSafe` |
| `protocol.ts` | Wire protocol enums (`openai_responses`, `openai_chat`, `anthropic_messages`), output/reasoning modes, static `structuredSystem` builder |
| `endpoint.ts` | HTTPS base URL validation, DNS pinning + public-IP SSRF guard (`undici@7.30.2` dispatcher), no redirects, `AI_OUTBOUND_HARD_DISABLED` network stop |
| `credentialsCrypto.ts` | AES-256-GCM encryption/decryption for `AiRuntimeConfig` API keys using `AI_CREDENTIALS_ENC_KEY` |
| `runtimeConfig.ts` | `isAiOutboundHardDisabled`, `resolveAiRuntimeConfig`, `getAiRuntimeConfig` (DB-over-env with fail-closed `credentialError` + uncached `AiModelChannelRegistry` capability resolution), `aiProductCopilotEnabled`, `aiMerchantAgentEnabled`, `aiCustomerServiceModelSupported`, `aiCustomerServiceConfigReady`, `aiCustomerServicePreviewReady`, `aiCustomerServiceDraftReady`, `aiCustomerServiceEnabled` |
| `modelWindows.ts` | Official direct-endpoint built-in catalog strictly bound to `(protocol, baseUrlNormalized, exactModelId)` triples (`BUILTIN_CATALOG_VERSION`) + display-only `lookupBuiltinModelReference` |
| `modelRegistry.ts` | Pure channel key derivation (`channelKeyHash`), 4-state 3-layer resolver (`disabled -> enabled -> official builtin -> pending/unknown`), conservative context tier floor, per-feature capability eligibility & effective input budget formula |
| `modelDiscovery.ts` | Bounded (2 MiB, 10s, 5,000 items, 0 retries, `createAiFetch`, `AI_OUTBOUND_HARD_DISABLED`) metadata discovery over saved channel `/models` & `/models/{id}` with non-recursive allowlisted semantic field parser |
| `csRolloutSafety.ts` | Shared `Slot 2 EX` helper (`downgradeCsCommercialRolloutIfNeededInTx`) atomically downgrading `csPaidPurchaseMode`/`csTrialMode` while preserving `csPreSalesMode` and never auto-upgrading |
| `provider.ts` | `LlmProvider` interface, `LlmError` / `LlmErrorDetail`, bounded `repeated_json` `parseStructuredText`, `getLlmProvider` (enforcing hard kill-switch before test override) |
| `openaiProvider.ts` | OpenAI Responses adapter (`store: false`, `maxRetries: 0`); the only file allowed to import `openai@7.28.0` |
| `compatibleProvider.ts` | OpenAI Chat Completions & Anthropic Messages adapters over guarded fetch (2 MiB cap, `maxRetries: 0`) + Anthropic connection probe |
| `featurePolicy.ts` | Feature registry (`product_content_copilot`, `merchant_operations_agent`), per-feature role quota lookup, effective reasoning mode |
| `task.ts` | Controlled multi-step / single-step run container `runAiTask` (shared deadline, per-actor advisory-lock daily quota, `AiGeneration` lifecycle, metrics, hard kill-switch) |
| `generation.ts` | Single-shot wrapper `runAiGeneration`, HMAC `computeAiInputHash` / `computeAiAgentRunInputHash`, applied-field telemetry |
| `metrics.ts` | `monexus_ai_*` Prometheus metrics (`generation_total`, `generation_duration_seconds`, `tokens_total`, `validation_rejections_total`, `output_compat_total`) |
| `csCircuitBreaker.ts` | Multi-replica circuit breaker over `CustomerServiceAiCircuitState` (`platform`, `merchant:<id>`, `merchant_burn:<id>`), fixed 3-scope lock order, single-probe `half_open` CAS, version-guarded writeback, admin MFA reset |
| `csQuota.ts` | Two-tier platform -> merchant (`merchantId`) advisory-lock daily quota & controlled run container `runCsFreeAiTask` for `customer_service_draft` and `customer_service_preview` (single post-lock `clock_timestamp()`, Shanghai day boundary, counts legacy `pending`, in-flight dedupe, circuit check, zero `modules/*` imports) |
| `csLexicalRetrieval.ts` | Pure-function zero-extension CJK `unigram(1)+bigram(3)` + ASCII `(3)` integer basis-point query-coverage scorer (`CS_RETRIEVAL_POLICY_VERSION`), zero cross-field bigrams, zero duplicate-token inflation, deterministic tie-breaking (`product-specific -> itemKey ASC`), shared by M2b preview & M3b runtime |
| `csPolicyCore.ts` | Pure-function shared CS output validator (`CS_VALIDATOR_VERSION`), whole-FAQ context budget pruner, sensitive/blanket-no-refund/promise scanner, polarity & numeric consistency guards |

*(Unit tests in this directory: `endpoint.test.ts`, `openaiProvider.test.ts`, `compatibleProvider.test.ts`, `csLexicalRetrieval.test.ts`, `csPolicyCore.test.ts`.)*

## Planned extensions (M3 — NOT yet implemented)

- **Phase 2 (M3a)**: `agent/` pure TypeScript seam contracts (`contracts.ts`, `checkpoint.ts`, `tools.ts`, `confirmation.ts`, `audit.ts`, `orchestrator.ts` — `CheckpointSafe<T>`, discriminated-union `AgentToolRegistry` banning `Tool-L3`, `AgentConfirmationGate`, zero-plaintext `AgentToolCallAuditPort`, `AgentOrchestrator`, zero business-module imports).
- **Phase 2 (M3b)**: `runSystemAiTask` (`Slot -1 -> [1]..9` atomic outbound-permit linearization for background customer-service auto-reply including 3-scope circuit verification & `half_open` probe CAS, extending `AI_OUTBOUND_HARD_DISABLED` coverage to `runSystemAiTask` & CS worker for full 5-entry verification) and configurable `store: false` for `openai_chat` in `compatibleProvider.ts`.
