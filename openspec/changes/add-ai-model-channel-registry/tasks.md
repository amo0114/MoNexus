# Tasks — `add-ai-model-channel-registry` (PR 1)

## 1. Schema, Migration & Core Pure Infrastructure
- [x] 1.1 Add `AiModelChannelRegistry` model to `server/prisma/schema.prisma` and create incremental safe migration `20261222120000_ai_model_channel_registry` with `channelKeyHash` unique key and DB CHECK constraints; update `server/src/__tests__/setup.ts` TRUNCATE list and `server/src/modules/portable-backups/service.ts` legacy target-only drop list.
- [x] 1.2 Upgrade `server/src/lib/ai/modelWindows.ts` to bind official built-in models strictly to official direct `(protocol, baseUrlNormalized, modelId)` triples with `maxOutputTokens`, `BUILTIN_CATALOG_VERSION`, and read-only reference lookup.
- [x] 1.3 Implement `server/src/lib/ai/modelRegistry.ts` (canonical key + SHA-256 hash, 4-state 3-layer resolver, conservative tier floor, feature eligibility & effective input budget formula).
- [x] 1.4 Implement `server/src/lib/ai/modelDiscovery.ts` (bounded 2 MiB streaming `/models` & `/models/{id}` metadata fetch via `createAiFetch`, closed status enum, non-recursive allowlisted semantic field parser).
- [x] 1.5 Update `server/src/lib/ai/runtimeConfig.ts` (`getAiRuntimeConfig(tx)` loads matching registry row with zero process cache, attaches `modelResolution`, exports `aiCustomerServiceConfigReady`, `aiCustomerServicePreviewReady`, `aiCustomerServiceDraftReady`, `aiCustomerServiceEnabled`) and update `server/src/lib/ai/README.md`.

## 2. Admin APIs, Slot 2 EX Serialization & Two-Phase Probe
- [x] 2.1 Extract shared `downgradeCsCommercialRolloutIfNeededInTx` helper for `Slot 2 EX` commercial switch safety (`csPaidPurchaseMode`/`csTrialMode -> off`, preserving `csPreSalesMode`, never auto-upgrading).
- [x] 2.2 Implement `server/src/modules/admin/aiModelRegistry.ts` with endpoints under `/api/admin/ai/model-registry` (`GET`, `POST /discover`, `POST`, `PUT /:id`, `POST /:id/verify`, `POST /:id/disable`, `POST /:id/restore-builtin`), rate limiters, two-phase probe transactions, strict DTO validation, and `AdminLog` auditing.
- [x] 2.3 Update `server/src/modules/admin/aiSettings.ts`, `server/src/modules/admin/README.md`, and `docs/superpowers/specs/monexus-api-openapi.json` to document all new routes and `modelResolution` fields.

## 3. Runtime, Preview, Draft & Publish Consistency Closure
- [x] 3.1 Update `server/src/lib/ai/systemTask.ts`, `server/src/modules/customerServiceAi/projectionAiContext.ts`, `linearCsPipeline.ts`, and `publish.ts` (extend `ExpectedWireFingerprint`, pass into Checkpoint ③ `validateTaskCheckpointInTx`, enforce `maxInputTokens`/`maxOutputTokens`, verify ABA resistance).
- [x] 3.2 Update `server/src/lib/ai/csQuota.ts`, `server/src/modules/merchantCustomerService/previewAiContext.ts`, `preview.ts`, `draftAssist.ts`, and `configService.ts` (enforce trusted capability & per-feature output floors, bind unpublished preview passes to model capability fingerprint under `Slot 2 SH -> Slot 4 -> Slot 6` lock order).
- [x] 3.3 Update `server/src/scripts/ai-eval-customer-service.ts` for strict channel-aware signature compatibility.

## 4. Admin Frontend UI & Tests
- [x] 4.1 Extend `src/api/adminAi.ts` with model registry, discovery, verify, disable, and restore-builtin client APIs and types.
- [x] 4.2 Add model channel registry management panel and one-click discover/register/verify flow inside `src/components/admin/AdminAiSettingsPanel.tsx` (+ `AdminAiModelRegistrySection.tsx`), obeying Tailwind `var()` rules, FE-03 Asia/Shanghai datetime formatting, and `dirty` form protection.
- [x] 4.3 Add comprehensive frontend unit tests covering discovery prefill, conflict display, manual confirmation, probe feedback, dirty-form guard, and disable subscription warning.

## 5. R01–R30 Verification & Review
- [x] 5.1 Update existing unit/integration tests and add dedicated R01–R30 regression suite (`server/src/lib/ai/modelRegistry.test.ts` + `server/src/__tests__/ai-model-channel-registry.test.ts`).
- [x] 5.2 Run full local verification (root & server builds, architecture/migration/OpenAPI/OpenSpec checks, full frontend unit tests, all relevant backend PostgreSQL integration tests on disposable DB `monexus_test_ai_registry`).
- [ ] 5.3 Complete fixed Astra independent review until `APPROVE`, open PR with `run-e2e` label, and verify CI green.
