# Handoff — `add-ai-model-channel-registry` (PR 1)

- **Branch / Worktree**: `feat/ai-model-channel-registry` @ `/root/projects/worktrees/ai-model-channel-registry`
- **Base Commit**: `origin/develop` (`38f15ffb`)
- **Owner Approval**: 2026-12-22 11:54 — approved frozen v2 + Astra R2 plan (PR 1 dynamic channel registry + constrained auto-discovery + two-phase probe + `publish.ts`/`csQuota.ts` closure + R01–R30 regressions; PR 2 catalog refresh & external candidate directory deferred).
- **Fixed Astra Design Thread**: `mcp:launch:03a6d27e689f1c14814cf315e718daadcc9715950f223cc388e9fe30fc9caf27` (run 17 R1 + run 18 R2 conditional approve).
- **Fixed Astra Review Thread**: `thread:delegated-task:command:mcp:ebd2e228-854e-41da-962b-2c18d8dfc2af:delegate-task:checkin-points-bucket-review-r1-d118a69f`.

## Implementation Summary
1. **Schema & Migration**: Added `AiModelChannelRegistry` (`server/prisma/schema.prisma`, `server/prisma/migrations/20261222120000_ai_model_channel_registry/migration.sql`) with deterministic SHA-256 `channelKeyHash` unique key on `[protocol, baseUrlNormalized, modelId]`, PostgreSQL CHECK constraints, `setup.ts` TRUNCATE integration, and `portable-backups/service.ts` legacy target-only drop integration.
2. **Strict 3-Tuple Built-in Isolation & 4-State Resolver**: Rewrote `server/src/lib/ai/modelWindows.ts` and added `server/src/lib/ai/modelRegistry.ts` enforcing `(protocol, baseUrlNormalized, case-sensitive modelId)` isolation, explicit `disabled` no-fallback, fail-closed on DB read errors, conservative integer tier flooring, and per-feature capability floors (`reply >= 9728/1024`, `preview >= 9728/1024`, `draft >= 9728/2048`).
3. **Constrained Channel Discovery & Two-Phase Probe**: Added `server/src/lib/ai/modelDiscovery.ts`, `server/src/lib/ai/csRolloutSafety.ts`, `server/src/modules/admin/aiModelProbeAiContext.ts`, and `server/src/modules/admin/aiModelRegistry.ts` under `/api/admin/ai/model-registry*` (`ai.manage` + MFA + `no-store`):
   - Discovery uses ONLY saved `AiRuntimeConfig` channel/key via `createAiFetch`, 10s timeout, 2 MiB streaming cap, 5,000-item scan cap, 0 retries, `redirect: 'error'`, non-recursive top-level allowlist parser (`max_tokens` display-only, cross-channel official built-in `referenceOnly`).
   - Probe runs Tx A (`Slot 2 EX` single-claim 30s lease) -> outside-tx single minimal synthetic `generateStructured({"ok": true})` -> Tx B (`Slot 2 EX` drift/version/active-admin/`isAccountBanned`/hard-disabled recheck; commits lease release + discard `AdminLog` before throwing `409` on drift; promotes `pending -> enabled` only on pass and downgrades `csPaidPurchaseMode`/`csTrialMode` while preserving `csPreSalesMode`).
4. **Runtime / Preview / Draft / Publish Closure**:
   - Extended `ExpectedWireFingerprint` (`channelKey`, `capabilityRevision`, `contextWindowTokens`, `maxInputTokens`, `maxOutputTokens`, `catalogVersion`) in `publish.ts` Checkpoint ③ and `linearCsPipeline.ts` (closing ABA & post-outbound drift gaps).
   - Enforced per-feature capability checks (`409 MODEL_CAPABILITY_UNAVAILABLE`) in `csQuota.ts`, `preview.ts`, `draftAssist.ts`, and bound unpublished `MerchantCsPreviewPass` records to `computeEffectivePreviewSuiteVersion(runtime)` in `configService.ts` under monotonic lock order `Slot 2 SH -> Slot 4 SH -> Slot 6 EX`.
5. **Admin Frontend UI & OpenAPI**: Updated `docs/superpowers/specs/monexus-api-openapi.json`, `src/api/adminAi.ts`, `src/components/admin/AdminAiSettingsPanel.tsx`, and added `src/components/admin/AdminAiModelRegistrySection.tsx` + `AdminAiModelRegistrySection.test.tsx`.

## Local Verification Record (Disposable DB `monexus_test_ai_registry`)
- `npm --prefix server run build` (`tsc` + `check:build`): exit 0
- `npm run build` (`tsc -b && vite build`): exit 0
- `npm test`: exit 0 (310/310 files, 2,692/2,692 frontend tests passed)
- `npm run test:architecture`: exit 0 (23/23 passed)
- `npm run check:architecture`: exit 0 (Compose env + architecture boundaries + OpenAPI references passed)
- `npm run check:migrations`: exit 0 (2/2 tests + new migration index safety passed)
- `npx --yes @fission-ai/openspec validate add-ai-model-channel-registry --strict --no-interactive`: exit 0
- `git diff --check`: exit 0
- Backend PostgreSQL tests (`REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000`):
  - `src/lib/ai/modelRegistry.test.ts` + `src/__tests__/ai-model-channel-registry.test.ts`: exit 0 (14/14 passed, covering R01–R30 + OpenAPI + PG CHECK constraints)
  - `src/modules/customerServiceAi/runtimeCore.test.ts`: exit 0 (10/10 passed)
  - `src/__tests__/admin-ai-settings.test.ts`: exit 0 (15/15 passed)
  - `src/__tests__/customer-service-ai-runtime.test.ts`: exit 0 (14/14 passed)
  - `src/__tests__/openapi-contract.test.ts`: exit 0
  - `src/__tests__/cs-m1-migrations-and-backup.test.ts`: exit 0 (2/2 passed)
  - `src/__tests__/customer-service-billing.test.ts`: exit 0
  - `src/__tests__/merchant-customer-service-config.test.ts`: exit 0 (4/4 passed)

## Next Step
- Ready for fixed Astra independent review (`Round 1`).
