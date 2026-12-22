# Handoff: `redesign-presales-entry-and-chat`

- **Branch**: `feat/cs-buyer-entry-and-chat-redesign` (branched from `origin/develop` `e34efb45`)
- **Worktree**: `/root/projects/worktrees/cs-buyer-entry-and-chat-redesign`
- **Status**: All R1 (10/10), R2 (4/4), R3 (6/6), R4 (4/4), R5 (3/3), and R6 (4/4 P1) Astra findings fixed under Owner Round 7 authorization (2026-12-22), with strict OpenSpec validation (`openspec validate --strict`) and full strict (`set -euo pipefail`) local verification green; entering Astra R7 independent code review.

## Astra R1–R5 Findings Addressed (Commits `ab72979f`, `dc4f2794`, `7d951961`, `65db5408`, `8872eee9`)

- **R1 (10/10)**: `P0-01` session-matched router state & cross-account wipe; `P1-01` 2D disclosure visibility; `P1-02` stable entry probe deps & `targetProductId`; `P1-03` live `/new` gating; `P1-04` allowlisted login `returnTo`; `P1-05` interaction-safe mobile Slot-1 swap; `P1-06` same-merchant candidate guard; `P2-01` unified breakpoint reconciliation; `P2-02` strict positive `/read` overlap; `P2-03` mobile fatal error back link.
- **R2 (4/4)**: `P1-R2-01` real session scope / `MOBILE_MEDIA_QUERY` / `resetAllMocks` / `act()` test fixtures; `P1-R2-02` unknown-outcome retry reconciliation without key rotation; `P1-R2-03` shared 2D X+Y `visualViewport` + clipping ancestor helper; `P2-R2-01` mobile loading back bar & desktop inline-bar flash fix.
- **R3 (6/6)**: `P1-R3-01` preserve pending & `Idempotency-Key` across `429` / `IDEMPOTENCY_KEY_REUSED`; `P1-R3-02` strict context reconciliation on `/new` & existing conversations; `P1-R3-03` AI-disabled/grace human-only same-key recovery; `P2-R3-01` preserve initial `priorMaxMessageId`; `P2-R3-02` zero-width/zero-height clipping ancestor rejection; `P2-R3-03` desktop right-rail skeleton synced with `loading`.
- **R4 (4/4)**: `P1-R4-01` only add disclosure versions to `attemptedDisclosureVersions` on unknown outcomes (`status === undefined || status >= 500`); `P2-R4-01` block human-only POST on reconciliation `failed`/`unavailable`; `P2-R4-02` commit retryable error state when initial detail is missing; `P2-R4-03` strict OpenSpec 2.1.0 delta spec passing `openspec validate --strict`.
- **R5 (3/3)**: `P1-R5-01` coalesce background polls & invalidations while a load is in flight; `P1-R5-02` `detailCommitSeqRef` concurrent reconciliation guard; `P1-R5-03` `buildSanitizedProductLoginReturnTo` stripping `xboardAccountLinkId` while preserving single valid `offerId`.

## Astra R6 Findings Addressed (4 / 4 P1 — Round 7 Authorized by Owner)

- **P1-R6-01**: In `reconcilePendingSend` (`op === 'create'`), snapshot `disclosurePropBeforeEntry = candidateDisclosureRef.current` before `await getPreSalesEntry(...)` and only treat props as re-enabling AI when props genuinely transitioned from disabled → enabled during the await; stale initial AI-enabled props no longer veto a fresh `aiEnabled: false, canStart: true` entry response, allowing same-key human-only retry (`PreSalesPage.test.tsx`).
- **P1-R6-02**: In `loadDetail` `catch`, separate initial-load / fatal failures from non-fatal background failures when an existing conversation `detail` is already loaded: when `!stillMissingDetail && pendingBgSyncRef.current`, consume the buffered invalidation once and immediately run an incremental refresh so healthy-SSE `cs.buyer` events are never dropped (`PreSalesAndBuyerSync.test.tsx`).
- **P1-R6-03**: Unified all conversation fetches (`loadDetail`, `reconcilePendingSend`, `sendBuyerPreSalesMessage`, `switchPreSalesContextProduct`, `handoffBuyerPreSales`, `closeBuyerPreSales`) onto a strictly monotonic `fetchSeqRef` / `lastCommittedFetchSeqRef`. `commitDetailSnapshot` ALWAYS monotonically union-merges `messages` and promotes terminal `closed` (also clearing `aiEnabled`/`aiDisclosureVersion` on terminal close), while guarding non-terminal header updates via `fetchStartSeq >= lastCommittedFetchSeqRef.current`; reconciliation evaluates `committed` / `closed` / `aiDisclosureActive` on the merged authoritative state so newer delivered messages and terminal `closed` are never dropped (`PreSalesAndBuyerSync.test.tsx`).
- **P1-R6-04**: Closed BOTH concurrency windows:
  1. `reconcilePendingSend` returns `{ outcome: 'stale' }` if `fetchSeqRef.current > reconcileFetchSeq` (a newer sync was already initiated), AND `handleSend` re-checks `detailRef.current` (`closed` / `aiEnabled`) and `detailCommitSeqRef.current === rec.commitSeq` synchronously right before firing a human-only POST, eliminating the same-microtask-tick race (`PreSalesAndBuyerSync.test.tsx`: `closed` & `ai` same-tick tests).
  2. Earlier-started slow background polls carry a lower `fetchStartSeq < lastCommittedFetchSeqRef.current` so they can never overwrite a newer same-timestamp `aiEnabled: true` snapshot restored by reconciliation (`PreSalesAndBuyerSync.test.tsx`).

## Verified Checks (R7 Ready — Strict `set -euo pipefail`, Exit 0)

- `openspec validate redesign-presales-entry-and-chat --strict` (`@fission-ai/openspec@2.1.0`): valid (exit 0)
- `npm run build` (`tsc -b && vite build`): exit 0
- `npm run lint`: exit 0 (0 errors, 0 new warnings)
- `npm run test:architecture && npm run check:architecture && npm run check:migrations`: exit 0
- `npm test -- --run`: **314 / 314 test files passed, 2758 / 2758 tests passed** (exit 0)
- `npx playwright test --config=playwright.mobile-island.config.ts e2e/mobile-island-quality.spec.ts`: **17 / 17 passed** (exit 0)
- `npx playwright test e2e/paid-customer-service.spec.ts` (`monexus_test`): **2 / 2 passed** (exit 0)
