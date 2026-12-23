# Handoff: `redesign-presales-entry-and-chat`

- **Branch**: `feat/cs-buyer-entry-and-chat-redesign` (branched from `origin/develop` `e34efb45`)
- **Worktree**: `/root/projects/worktrees/cs-buyer-entry-and-chat-redesign`
- **Status**: All R1–R10 Astra findings (including R10 1 P1 + 1 P2) fixed under Owner Round 11 authorization (2026-12-22), with strict OpenSpec validation (`openspec validate --strict`) and full strict (`set -euo pipefail`) local verification green; entering Astra R11 independent code review.

## Astra R1–R9 Findings Addressed (Commits `ab72979f`..`c9573447`)

- **R1–R7**: Session-matched router state & P0-15 cross-account isolation (`P0-01`); 2D viewport & clipping-ancestor visibility for AI disclosure and `/read`; stable `/new` entry gating; allowlisted login `returnTo` stripping `xboardAccountLinkId`; interaction-safe mobile Slot-1 swap; unified breakpoint tree; strict `Idempotency-Key` retention across `429`/`IDEMPOTENCY_KEY_REUSED`/timeouts; strict context reconciliation; AI-disabled/grace human-only same-key recovery; desktop right-rail skeleton synced with `loading`; load coalescing; unified monotonic `fetchSeqRef`/`lastCommittedFetchSeqRef`; `invalidationGenRef` + triple pre-POST synchronous verification; strict OpenSpec 2.1.0 delta spec.
- **R8 (`1ee0364c`)**: `P1-R8-01` `requiresReconcileBeforeReplay` gate on mismatch/unavailable; `P2-R8-02` typed `pendingBgSyncReasonRef` (`'none' | 'poll' | 'realtime'`) dropping stale pre-queued polls during reconciliation while always honoring buffered realtime invalidations.
- **R9 (`c9573447`, closed in Astra R10)**: `P1-R9-01` 409 conflict reconciliation preserves `requiresReconcileBeforeReplay`; `P1-R9-02` `existingConversationNo` sets gate before `await getBuyerPreSales` plus synchronous pre-POST re-verification on `aiDisclosureActive` replay.

## Astra R10 Findings Addressed (1 P1 + 1 P2 — Round 11 Authorized by Owner)

- **P1-R10-01**: Persist `pendingSend.requiresReconcileBeforeReplay = true` inside `reconcilePendingSend`'s `catch` branch AND `handleSend`'s `rec.outcome === 'failed'` handler (and keep the gate set across subsequent failed replay POSTs until the send actually settles/clears), so a direct `503`/network failure on either `/new` entry reconciliation GET or existing-conversation detail reconciliation GET can never be bypassed by scrolling the AI disclosure banner back into view, while preserving original `K1` on recovery (`PreSalesAndBuyerSync.test.tsx`).
- **P2-R10-02**: Added synchronous `sendingRef` (guarded by `owns()` on async cleanup and cleared on visit reset/evict/unmount), disabled all `presales-quick-prompt-chip` buttons while `sending` is true, and guarded `handleApplyQuickPrompt` (including its `requestAnimationFrame` focus callback) against `sending || sendingRef.current` so clicking a quick-prompt chip during an in-flight create/send request cannot mutate the draft (`PreSalesAndBuyerSync.test.tsx`).

## Verified Checks (R11 Ready — Strict `set -euo pipefail`, Exit 0)

- `openspec validate redesign-presales-entry-and-chat --strict` (`@fission-ai/openspec@2.1.0`): valid (exit 0)
- `npm run build` (`tsc -b && vite build`): exit 0
- `npm run lint`: exit 0 (0 errors, 0 new warnings)
- `npm run test:architecture && npm run check:architecture && npm run check:migrations`: exit 0
- Targeted regression run (`--no-cache --configLoader runner`, 7 files): **7 / 7 files, 99 / 99 tests passed** (exit 0)
- `npm test -- --run`: **314 / 314 test files passed, 2780 / 2780 tests passed** (exit 0)
- `npx playwright test --config=playwright.mobile-island.config.ts e2e/mobile-island-quality.spec.ts`: **17 / 17 passed** (exit 0)
- `npx playwright test e2e/paid-customer-service.spec.ts` (`monexus_test`): **2 / 2 passed** (exit 0)

## 终态记录（已合入并部署）

- **状态**：已完成、已合入 `develop` 并随版本发布部署至生产。
- **合入与发布记录**：PR #505 已合入 `develop`（merge commit `850c2aed`），并随 release PR #508（merge commit `2b977341`）发布上线。
- **后续演进**：真机排查发现的移动端 iOS 键盘顶飞告知条、输入态布局压缩、消息真实发送态与冷打开商品详情页客服入口跳变已另立 OpenSpec 变更 `openspec/changes/fix-presales-mobile-keyboard-and-chat-ux/` 独立跟进。
