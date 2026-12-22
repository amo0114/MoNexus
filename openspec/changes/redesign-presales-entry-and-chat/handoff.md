# Handoff: `redesign-presales-entry-and-chat`

- **Branch**: `feat/cs-buyer-entry-and-chat-redesign` (branched from `origin/develop` `e34efb45`)
- **Worktree**: `/root/projects/worktrees/cs-buyer-entry-and-chat-redesign`
- **Status**: All R1–R9 Astra findings (including R9 2/2 P1) fixed under Owner Round 10 authorization (2026-12-22), with strict OpenSpec validation (`openspec validate --strict`) and full strict (`set -euo pipefail`) local verification green; entering Astra R10 independent code review.

## Astra R1–R8 Findings Addressed (Commits `ab72979f`..`1ee0364c`)

- **R1–R7**: Session-matched router state & P0-15 cross-account isolation (`P0-01`); 2D viewport & clipping-ancestor visibility for AI disclosure and `/read`; stable `/new` entry gating; allowlisted login `returnTo` stripping `xboardAccountLinkId`; interaction-safe mobile Slot-1 swap; unified breakpoint tree; strict `Idempotency-Key` retention across `429`/`IDEMPOTENCY_KEY_REUSED`/timeouts; strict context reconciliation; AI-disabled/grace human-only same-key recovery; desktop right-rail skeleton synced with `loading`; load coalescing; unified monotonic `fetchSeqRef`/`lastCommittedFetchSeqRef`; `invalidationGenRef` + triple pre-POST synchronous verification; strict OpenSpec 2.1.0 delta spec.
- **R8 (`1ee0364c`)**: `P1-R8-01` `requiresReconcileBeforeReplay` gate on mismatch/unavailable; `P2-R8-02` typed `pendingBgSyncReasonRef` (`'none' | 'poll' | 'realtime'`) dropping stale pre-queued polls during reconciliation while always honoring buffered realtime invalidations.

## Astra R9 Findings Addressed (2 / 2 P1 — Round 10 Authorized by Owner)

- **P1-R9-01**: Unified `requiresReconcileBeforeReplay` persistence inside `reconcilePendingSend` AND pre-set `nextPending.requiresReconcileBeforeReplay = true` (under `reconcilingRef.current = true`) on `409 IDEMPOTENCY_KEY_REUSED` conflict reconciliation so any `unavailable`, `existing_mismatch`, or failed reconciliation outcome after a 409 conflict cannot be bypassed by scrolling the disclosure banner back into view (`PreSalesAndBuyerSync.test.tsx`).
- **P1-R9-02**: Set `pendingSend.requiresReconcileBeforeReplay = true` inside `reconcilePendingSend` BEFORE `await getBuyerPreSales(entryRes.existingConversationNo)` (as well as on `!entryRes.available` and `!entryRes.canStart`), so even a `503` on the existing-conversation detail fetch preserves the re-verification gate, draft, and original `K1` after scrolling the disclosure banner back into view (`PreSalesAndBuyerSync.test.tsx`). Also applied the same pre-POST synchronous `targetNo` re-verification (`closed`, `detailCommitSeqRef`, `invalidationGenRef`, `fetchSeqRef`) to the `rec.aiDisclosureActive` replay path.

## Verified Checks (R10 Ready — Strict `set -euo pipefail`, Exit 0)

- `openspec validate redesign-presales-entry-and-chat --strict` (`@fission-ai/openspec@2.1.0`): valid (exit 0)
- `npm run build` (`tsc -b && vite build`): exit 0
- `npm run lint`: exit 0 (0 errors, 0 new warnings)
- `npm run test:architecture && npm run check:architecture && npm run check:migrations`: exit 0
- `npm test -- --run`: **314 / 314 test files passed, 2777 / 2777 tests passed** (exit 0)
- `npx playwright test --config=playwright.mobile-island.config.ts e2e/mobile-island-quality.spec.ts`: **17 / 17 passed** (exit 0)
- `npx playwright test e2e/paid-customer-service.spec.ts` (`monexus_test`): **2 / 2 passed** (exit 0)
