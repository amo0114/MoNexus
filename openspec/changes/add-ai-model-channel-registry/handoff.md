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

## Astra Round 1 Closure (13/13 Findings Fixed)
1. **P1-01 (`AdminAiModelRegistrySection.tsx`)**: Restricted auto-discovery trigger to active runtime triple only; added monotonic `editorSessionSeq` + `(protocol, baseUrlNormalized, modelId, runtimeVersion)` matching to discard stale/cross-channel in-flight discovery responses and reset `discovering` on editor transitions.
2. **P1-02 (`modelDiscovery.ts`)**: Collected all positive integer declarations (`>= 1`) before range filtering so low real declarations (`< 4096` / `< 1024` / `< 256`) are never dropped or masked by larger siblings; sets `hasBelowMinimumDeclaration: true` and refuses automatic prefill (including same-channel official reference).
3. **P1-03 (`modelDiscovery.ts`)**: Extended `AbortController` 10s deadline across full streaming body read (`readBoundedJson(response, maxBytes, signal)`), cancels reader on abort, and maps all stream/abort errors cleanly to closed `'timeout' | 'unavailable'`.
4. **P1-04 (`aiModelProbeAiContext.ts`, `aiModelRegistry.ts`)**: Enforced closed probe JSON (`z.object({ ok: z.literal(true) }).strict()` + exact 1-key runtime guard) and rejected `result.outputCompat !== undefined` (`repeated_json` compat repairs).
5. **P1-05 (`aiModelRegistry.ts`)**: Checked `controller.signal.aborted || Date.now() >= deadlineMs` even when the provider resolves late, and verified DB-clock `row.probeLeaseUntil > dbNow` inside Transaction B so expired probes discard cleanly without clobbering newer leases.
6. **P1-06 (`aiModelRegistry.ts`)**: Acquired `pg_advisory_xact_lock_shared(hashtextextended('admin-authorizations', 0))` in Transaction B after `Slot 2 EX` (acyclic with `setAuthorization`), re-checked live `authorization(adminUserId, tx)` for `'ai.manage'`, committed lease release + discard `AdminLog`, and threw `409`.
7. **P1-07 (`aiModelRegistry.ts`, `AdminAiModelRegistrySection.tsx`)**: Rejected `/discover` and `/:id/verify` with `400` (zero outbound calls) when runtime config is `environment` fallback (`version=0` / no DB row).
8. **P2-01 (`aiModelRegistry.ts`, `AdminAiModelRegistrySection.tsx`)**: Added server-side `assertSourceProvenanceInTx` validating `builtin_ref` against official direct triples and `channel_models` against recent server `/discover` `AdminLog` records; frontend renders read-only source kind and auto-switches to `'manual'` + resets confirmation checkbox on any numeric edit.
9. **P2-02 (`AdminAiSettingsPanel.tsx`, `AdminAiModelRegistrySection.tsx`)**: Added `syncSettingsMetadata()` so registry verify/disable/restore refreshes metadata without wiping unsaved form edits or resetting probe feedback; differentiated health-check failure copy on `enabled` rows.
10. **P2-03 (`aiModelRegistry.ts`, `src/api/adminAi.ts`, `AdminAiModelRegistrySection.tsx`)**: Returned `currentRegistryItem` independently of list filters/pagination; frontend prevents duplicate create when `currentResolution.registryId !== null` and adds search (`q`) + pagination controls.
11. **P2-04 (`aiModelRegistry.ts`)**: Rejected capability edits (`PUT /:id`) with `409` while `probeStatus === 'running' && probeLeaseUntil > dbNow`, while preserving immediate emergency `POST /:id/disable`.
12. **P2-05 (`monexus-api-openapi.json`, `ai-model-channel-registry.test.ts`)**: Replaced open object placeholders with strict `additionalProperties: false` reusable component schemas (`AdminAiModelResolution`, `AdminAiModelRegistryRuntimeSummary`, `AdminAiModelRegistryItem`, `AdminAiDiscoveryFieldEvidence`, `AdminAiDiscoveryReport`, `AdminAiRolloutDowngrade`), OAS 3.0.3 `oneOf` nullable `$ref`, nullable enums, and list query parameters; added negative Ajv assertions rejecting `{}`.
13. **P3-01 (`merchantCustomerService/configService.ts`)**: Removed unused `lockPlatformAiConfigShared` / `getAiRuntimeConfig` / `computeEffectivePreviewSuiteVersion` reads from draft/switches/pause/rollback paths (retained strictly in `publishMerchantCsKnowledge`).

## Astra Round 2 Closure (6/6 Findings Fixed)
1. **P1-R2-01 (`AdminAiSettingsPanel.tsx`)**: Separated `draftBase` (version + fields loaded into local draft) from background-refreshed `settings` so `syncSettingsMetadata()` NEVER advances `expectedVersion` over dirty edits; displays an explicit concurrent-version conflict warning banner (`vN` vs `vM`) with one-click reload and keeps `expectedVersion = draftBase.version`.
2. **P1-R2-02 (`AdminAiModelRegistrySection.tsx`, `aiModelRegistry.ts`)**: Synchronized live runtime snapshot (`listIsCurrentOrNewer` + `liveRuntimeRef`), auto-invalidated `editorSessionSeq` / closed stale `create_current` draft / reset stale `channel_models` state on runtime version or triple change, bound `channel_models` submissions to `discoveryRuntimeVersion`, and enforced `parsed.runtimeVersion === runtime.version` + active runtime triple match in `assertSourceProvenanceInTx`.
3. **P1-R2-03 (`modelDiscovery.ts`, `AdminAiModelRegistrySection.tsx`, `aiModelRegistry.ts`)**: Marked `officialReference.referenceOnly = true` whenever the channel returns ANY non-ambiguous semantic limit declaration (e.g. `max_input_tokens`/`max_output_tokens` without total context window); frontend refuses `builtin_ref` auto-prefill and preserves lower valid channel limits in `manual` mode; backend rejects `builtin_ref` when the latest `/discover` log for the current runtime version observed channel limit evidence.
4. **P2-R2-01 (`AdminAiModelRegistrySection.tsx`)**: In `openEditItem`, `disabled` rows whose `pendingEvidence` was cleared at promotion (and any non-note-only row lacking verifiable provenance) default to `'manual'` with confirmation checkbox so original values can be immediately confirmed and resubmitted (or re-discovered on the active channel).
5. **P2-R2-02 (`aiModelRegistry.ts`)**: Moved active probe lease guard ahead of `isNoteOnlyEdit` in `PUT /:id` (blocking note-only edits during active probes with `409`), AND separated probe lease ownership (`probeStatus === 'running' && probeRevision === claimedProbeRevision`) from `row.version` in Transaction B discard so a probe ALWAYS cleanly releases its own lease without clobbering a newer probe.
6. **P2-R2-03 (`AdminAiModelRegistrySection.tsx`)**: Auto-clamped `page` back to `respTotalPages` whenever a filtered/paginated last page shrinks past bounds, and kept pagination controls visible whenever `page > 1 || pagination.page > 1`.

## Local Verification Record — Round 3 (Disposable DB `monexus_test_ai_registry`)
- `npm --prefix server run build` (`tsc` + `check:build`): exit 0
- `npm run build` (`tsc -b && vite build`): exit 0
- `npm test`: exit 0 (310/310 files, 2,699/2,699 frontend tests passed)
- `npm run test:architecture`: exit 0 (23/23 passed)
- `npm run check:architecture`: exit 0 (Compose env + architecture boundaries + OpenAPI references passed)
- `npm run check:migrations`: exit 0 (2/2 tests + new migration index safety passed)
- `npx --yes @fission-ai/openspec validate add-ai-model-channel-registry --strict --no-interactive`: exit 0
- `git diff --check`: exit 0
- Backend PostgreSQL tests (`REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000`):
  - `src/lib/ai/modelRegistry.test.ts` (6/6) + `src/__tests__/ai-model-channel-registry.test.ts` (9/9, R01–R30 + Astra R1 & R2 closures) + `src/__tests__/admin-ai-settings.test.ts` (15/15): exit 0 (30/30 passed)
  - Previous Round 2 suites untouched since `b7817019` (`customer-service-ai-runtime.test.ts` 14/14, `cs-m1-migrations-and-backup.test.ts` 2/2, `customer-service-billing.test.ts` 8/8, `runtimeCore.test.ts` 10/10, `merchant-customer-service-config.test.ts` 4/4, `openapi-contract.test.ts` 4/4): exit 0

## Next Step
- Ready for fixed Astra independent review (`Round 3`).
