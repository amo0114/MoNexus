# Handoff: `redesign-presales-entry-and-chat`

- **Branch**: `feat/cs-buyer-entry-and-chat-redesign` (branched from `origin/develop` `e34efb45`)
- **Worktree**: `/root/projects/worktrees/cs-buyer-entry-and-chat-redesign`
- **Status**: All R1–R8 Astra findings (including R8 1 P1 + 1 P2) fixed under Owner Round 9 authorization (2026-12-22), with strict OpenSpec validation (`openspec validate --strict`) and full strict (`set -euo pipefail`) local verification green; entering Astra R9 independent code review.

## Astra R1–R7 Findings Addressed (Commits `ab72979f`, `dc4f2794`, `7d951961`, `65db5408`, `8872eee9`, `60d59072`, `d6f12537`)

- **R1 (10/10)**: `P0-01` session-matched router state & cross-account wipe; `P1-01` 2D disclosure visibility; `P1-02` stable entry probe deps & `targetProductId`; `P1-03` live `/new` gating; `P1-04` allowlisted login `returnTo`; `P1-05` interaction-safe mobile Slot-1 swap; `P1-06` same-merchant candidate guard; `P2-01` unified breakpoint reconciliation; `P2-02` strict positive `/read` overlap; `P2-03` mobile fatal error back link.
- **R2 (4/4)**: `P1-R2-01` real session scope / `MOBILE_MEDIA_QUERY` / `resetAllMocks` / `act()` test fixtures; `P1-R2-02` unknown-outcome retry reconciliation without key rotation; `P1-R2-03` shared 2D X+Y `visualViewport` + clipping ancestor helper; `P2-R2-01` mobile loading back bar & desktop inline-bar flash fix.
- **R3 (6/6)**: `P1-R3-01` preserve pending & `Idempotency-Key` across `429` / `IDEMPOTENCY_KEY_REUSED`; `P1-R3-02` strict context reconciliation on `/new` & existing conversations; `P1-R3-03` AI-disabled/grace human-only same-key recovery; `P2-R3-01` preserve initial `priorMaxMessageId`; `P2-R3-02` zero-width/zero-height clipping ancestor rejection; `P2-R3-03` desktop right-rail skeleton synced with `loading`.
- **R4 (4/4)**: `P1-R4-01` only add disclosure versions to `attemptedDisclosureVersions` on unknown outcomes (`status === undefined || status >= 500`); `P2-R4-01` block human-only POST on reconciliation `failed`/`unavailable`; `P2-R4-02` commit retryable error state when initial detail is missing; `P2-R4-03` strict OpenSpec 2.1.0 delta spec passing `openspec validate --strict`.
- **R5 (3/3)**: `P1-R5-01` coalesce background polls & invalidations while a load is in flight; `P1-R5-02` `detailCommitSeqRef` concurrent reconciliation guard; `P1-R5-03` `buildSanitizedProductLoginReturnTo` stripping `xboardAccountLinkId` while preserving single valid `offerId`.
- **R6 (4/4)**: `P1-R6-01` snapshot props before `getPreSalesEntry` so stale initial AI-enabled props never veto fresh `aiEnabled: false`; `P1-R6-02` consume buffered realtime invalidations on non-fatal existing-detail background failure; `P1-R6-03` unified monotonic `fetchSeqRef`/`lastCommittedFetchSeqRef` preserving merged messages & terminal `closed`; `P1-R6-04` post-await synchronous re-verification & late-poll header protection.
- **R7 (3/3)**: `P1-R7-01` pause degraded polling while `sending`/`reconcilingRef`; `P1-R7-02` `invalidationGenRef` + triple pre-POST synchronous verification; `P1-R7-03` `/new` `existing_mismatch` stops creation preserving draft & `K1`.

## Astra R8 Findings Addressed (1 P1 + 1 P2 — Round 9 Authorized by Owner)

- **P1-R8-01**: Added `requiresReconcileBeforeReplay?: boolean` to `PendingUnknownSend` in `PreSalesChatPanel.tsx`: when reconciliation returns `existing_mismatch` or `unavailable`, this flag is set so subsequent retries MUST re-probe `getPreSalesEntry` even after scrolling the AI disclosure banner back into view (bypassing fast-path replay). Once re-probe confirms eligibility, replays with the original `K1` only when disclosure visibility matches both before and after reconciliation (never auto-submitting if AI just re-enabled mid-flight) (`PreSalesAndBuyerSync.test.tsx`: `canStart=true/false` mismatch + banner-scroll-back & `unavailable`/`allowed`/`match` re-probe tests).
- **P2-R8-02**: Replaced boolean `pendingBgSyncRef` with typed `pendingBgSyncReasonRef: 'none' | 'poll' | 'realtime'` in `PreSalesChatPanel.tsx` (`source: 'poll' | 'realtime'` on `loadDetail`). When an earlier slow load settles while `reconcilingRef.current` is active, stale pre-queued `'poll'` signals are dropped without advancing `fetchSeqRef` so slow reconciliation succeeds on the very first attempt, while buffered `'realtime'` invalidations (`cs.buyer` / `all.visible`) are always consumed (`PreSalesAndBuyerSync.test.tsx`: pre-queued degraded poll behind slow 12s GET with `failed=false` and `failed=true`).

## Verified Checks (R9 Ready — Strict `set -euo pipefail`, Exit 0)

- `openspec validate redesign-presales-entry-and-chat --strict` (`@fission-ai/openspec@2.1.0`): valid (exit 0)
- `npm run build` (`tsc -b && vite build`): exit 0
- `npm run lint`: exit 0 (0 errors, 0 new warnings)
- `npm run test:architecture && npm run check:architecture && npm run check:migrations`: exit 0
- `npm test -- --run`: **314 / 314 test files passed, 2773 / 2773 tests passed** (exit 0)
- `npx playwright test --config=playwright.mobile-island.config.ts e2e/mobile-island-quality.spec.ts`: **17 / 17 passed** (exit 0)
- `npx playwright test e2e/paid-customer-service.spec.ts` (`monexus_test`): **2 / 2 passed** (exit 0)
