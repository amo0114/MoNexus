# Handoff — Phase 2 · PR 6: Desktop Multi-Column Workspace

- **Change**: `openspec/changes/add-cs-read-receipts-and-im-inbox`
- **Branch**: `feat/cs-desktop-workspace`
- **Base (`origin/develop`)**: `3ddc57163f237cf690aa9dca6baaaa10547fe9a4` (includes merged PR #512, #514, #515, #516, and #518)
- **Round 1 Handoff SHA**: `e2ae0741bc04dee6270479ac5e1751d5c2db74d7` (Astra R1: `REQUEST_CHANGES` — `0 P0 / 4 P1 / 3 P2 / 1 P3`)
- **Round 2 Handoff SHA**: `d7e2473dbff3dd558fc112084dafcfcb69ba2a8a` (Astra R2: `REQUEST_CHANGES` — `0 P0 / 3 P1 / 0 P2 / 0 P3`; 7/8 R1 items + `94bf0c5a` closed)
- **Round 3 Handoff SHA**: `80f833b729e7513abc0e8451125208672129ce18` (Astra R3: `REQUEST_CHANGES` — `0 P0 / 1 P1 / 1 P2 / 0 P3`; `P1-R2-03` closed, `R3-01` & `R3-02` identified)
- **Verified Round 4 Code Commit SHA**: `e2c73b93d098e0a0890270934321d0d22c38a12a`
- **Status**: Ready for Round 4 independent review (`Astra`, authorized under Owner standing directive to iterate until `APPROVE` before PR creation)

## Prior Milestone Terminal Records (PR 1–5 of 6)

- **PR #512 (`feat/cs-read-receipts-foundation`)**: Squash-merged to `develop` at `19615daebb78c4b23ef6fe2dfbe58fd595ead298` (Astra R3 APPROVE, CI 21/21 green).
- **PR #514 (`feat/cs-im-list-backend`)**: Squash-merged to `develop` at `ee06f674990bbae8df7461d789541b4` (Astra R3 APPROVE on PG 14 & PG 16, CI 22/22 green).
- **PR #515 (`feat/cs-read-receipts-and-im-list-ui`)**: Squash-merged to `develop` at `4090a860621a000b6ab14462e1001ddf8dc4de87` (Astra R7 APPROVE, CI 16/16 settled).
- **PR #516 (`feat/cs-unified-inbox-backend`)**: Squash-merged to `develop` at `ec7d059d5c491b21f94cd8a322c40ea2420a1289` (Astra R3 APPROVE on PG 16, CI 22/22 settled).
- **PR #518 (`feat/cs-unified-inbox-ui`)**: Squash-merged to `develop` at `3ddc57163f237cf690aa9dca6baaaa10547fe9a4` (Astra R25 APPROVE, CI 16/16 settled including all 4 Playwright E2E jobs & `CI OK`).

## Scope Summary (PR 6 of 6)

Implements `tasks.md` items `6.1`–`6.2` and `specs/cs-im-inbox/spec.md` (`Desktop Multi-Column Workspace Without Auto-Read`) — pure frontend + E2E with zero `server/`, migration, `supportLabels.ts`, `datetime.ts`, CI workflow, or AI disclosure v1.2 changes:

1. **Shared Responsive Workspace Shell & Route Isolation (`tasks.md` 6.1)**:
   - `src/hooks/useMediaQuery.ts`: adds `useIsWideDesktopViewport()` (`(min-width: 1280px)`).
   - `src/utils/routeMatch.ts` & `src/utils/routeMatch.test.ts`: adds `SUPPORT_WORKSPACE_ROUTE_PATTERNS` and `isSupportWorkspaceRoute(pathname)` covering `/support`, `/support/:ticketNo`, and `/pre-sales/:conversationNo` while explicitly excluding `/support/new` and `/pre-sales/new`.
   - `src/components/support/SupportWorkspaceContext.tsx`: provides `{ inDesktopWorkspace, isWideDesktop, activeRoutePath, workspaceRevocation, notifyThreadMutated, notifyThreadAccessRevoked }` (defaulting to standalone `false`/`null` so all existing standalone page unit tests remain 100% compatible).
   - `src/components/support/SupportWorkspaceEmptyState.tsx`: pure presentational neutral placeholder (`data-testid="support-workspace-empty"`) for bare desktop `/support` — zero auto-selection, zero detail fetches, zero `/read` requests.
   - `src/components/support/SupportWorkspaceLayout.tsx`: mounts a persistent desktop left inbox rail (`>=1024px`) alongside `<Outlet />` wrapped in an inner `<RouteErrorBoundary>` + `<Suspense>` (preventing lazy thread chunk loads from hiding the left rail), coordinates cross-pane access revocation (`401`/`403`/`404`) between left rail and active thread panes, and collapses to `display: contents` on `<1024px` without changing `<Outlet />`'s reconciliation slot so viewport resizes across `1024px` never unmount active threads or drop unsent drafts.
   - `src/components/Layout.tsx` & `src/App.tsx`: wraps `/support`, `/support/:ticketNo`, and `/pre-sales/:conversationNo` in `<SupportWorkspaceLayout />` (leaving `/support/new` and `/pre-sales/new` directly under `<RequireAuth />`), locks desktop workspace shell & `<main>` to `h-[100dvh] overflow-clip` at `max-w-[1440px]` with `py-2 xl:py-3`, and omits `<LayoutFooter />` on `isDesktopSupportWorkspace`.

2. **Persistent Container-Scrolled Left Inbox Rail & Active Selection**:
   - `src/components/support/SupportInboxPanel.tsx`: extracts PR 5's unified inbox into a reusable component supporting `mode="page"` (`window` scroll, `<1024px` & standalone) and `mode="rail"` (`railScrollRef` container scroll, `>=1024px` desktop left rail) while preserving all PR 5 concurrency, scroll-anchoring, temporary bottom-spacer compensation, and sticky `"有新消息"` pill invariants inside both scroll containers.
   - URL query param isolation: `SupportInboxPanel` reads/writes URL query params ONLY when `mode === 'page'` or on bare `/support` — never mutating thread URLs (e.g. `/pre-sales/:conversationNo?productId=202`) while keeping rail search/channel/scroll intact across thread switches, and resyncing cleanly when explicitly navigating back to `/support?...`.
   - `src/components/support/ImConversationRow.tsx`: adds `active` highlighting (`aria-current="page"`, `data-active="true"`, `color-mix` tint complying with `tailwindVarOpacity.test.ts`), and suppresses redundant navigation on unmodified left-click when already active.
   - `src/pages/SupportPage.tsx`: delegates to `<SupportWorkspaceEmptyState />` inside desktop workspace and `<SupportInboxPanel mode="page" />` otherwise.

3. **3-Column (`>=1280px`) & 2-Column + Collapsible Context Drawer (`1024–1279px`) Thread Panes**:
   - `src/components/support/SupportTicketContextRail.tsx` & `src/pages/SupportTicketPage.tsx`: adds fixed 3rd-column `SupportTicketContextRail` at `>=1280px` and `SideSheet`-backed `SupportTicketContextDrawer` (`data-testid="workspace-context-drawer"`) at `1024–1279px` keyed by `${sessionKey}:${ticketNo}` (`P0-15` synchronous unmount; closes drawer cleanly before opening `ConfirmDialog` on withdraw), keeps `<AiDisclosureBanner />` sticky & visible in the main chat column across all breakpoints and short-screen scroll states, keeps `<TicketThread />` & `<ReplyComposer />` in a unified reconciliation tree across resizes, and notifies the mounted left rail after `/read`, reply, ticket actions, and access revocation.
   - `src/components/preSales/PreSalesContextRail.tsx`, `src/components/preSales/PreSalesChatPanel.tsx`, & `src/pages/PreSalesPage.tsx`: adds `PreSalesContextDrawer` (`SideSheet` with `DrawerContentPresenceTracker`), adds minimal `fillWorkspaceHeight`, `onThreadActivity`, `onThreadAccessRevoked`, and `externalAccessRevocation` props to `PreSalesChatPanel` (mobile keyboard logic untouched), deduplicates inline vs drawer switch-product cards across open/exit-animation/closed states, stabilizes the `1024–1279px` top bar while loading, resets drawer state whenever leaving `1024–1279px`, and keys the drawer by `${sessionKey}:${conversationNo}` for synchronous `P0-15` teardown.

## Round 1 Review Findings Closure (`e2ae0741..94bf0c5a`)

| Finding | Severity | Root Cause & Fix | Regression Evidence |
|---|---|---|---|
| **P1-01** Short-screen desktop clips latest message / unreachable Send button | P1 | Tightened desktop workspace chrome (`Layout.tsx` `py-2 xl:py-3`, `ReplyComposer.tsx` `compact` mode, single-line `truncate` on compact `AiDisclosureBanner` service hours, `line-clamp-2` + compact header on `SupportTicketPage` & `PreSalesChatPanel`), enabled `overflow-y-auto overscroll-contain` fallback on workspace center cards with guaranteed `min-h-[160px]` message scrollers, and kept `AiDisclosureBanner` `sticky top-0 z-10` on both `SupportTicketPage` and `PreSalesChatPanel` so Send stays reachable & visibly accompanied by AI v1.2 disclosure even under important `AnnouncementBanner` + 80-char subject + long hours + product-switch card + 3-line draft (`1280×600`, `1024×640`, `1024×600`). | `e2e/paid-customer-service.spec.ts` (`Phase 2 PR 6 R2` step 1, real `/api/announcements` important banner + 2D clipped intersection + Send hit-test & `aiDisclosureVersion: "1.2"` + disclosure in-viewport checks). |
| **P1-02** Multi-pane access revocation desync (`401`/`403`/`404`) | P1 | Added workspace revocation bus (`workspaceRevocation` / `notifyThreadAccessRevoked`) in `SupportWorkspaceContext` & `SupportWorkspaceLayout`, session-scoped `revokedRoutePathsRef` in `SupportInboxPanel` (prevents stale/static inbox responses from resurrecting revoked rows), unified eviction across `SupportTicketPage` (`load`, `reply`, `act`, `markTicketRead`, `workspaceRevocation`) and `PreSalesChatPanel` (`loadDetail`, `handleSend`, `markBuyerPreSalesRead`, `handleHandoff`, `handleClose`, `handleSwitchProduct`, `externalAccessRevocation`), while strictly preserving `EMAIL_VERIFICATION_REQUIRED` 403 and target-product-only 404 (toast + live detail re-verify). | `src/pages/SupportWorkspace.test.tsx` (3 dedicated P1-02 suites) + `e2e/paid-customer-service.spec.ts` (`Phase 2 PR 6 R2` step 4a–4d). |
| **P1-03** Context drawer occluding chat still advances `/read` | P1 | Blocked `/read` in both `PreSalesChatPanel` (`isThreadBottomActuallyVisible`: `modalDepth > 0`, `[aria-hidden="true"]`/`[inert]`, and `elementsFromPoint` hitting `.modal-overlay`/`[role="dialog"]`/`[role="alertdialog"]`) and `SupportTicketPage` (`advanceReadCursor`: `modalDepth > 0`), and re-evaluated read visibility when `modalOpen` transitions `true -> false`. | `src/pages/SupportWorkspace.test.tsx` (`P1-03`) + `e2e/paid-customer-service.spec.ts` (`Phase 2 PR 6 R2` step 3). |
| **P1-04** Unread badges wrap left-rail channel bar (+32px shift) | P1 | Locked desktop rail channel bar to fixed single-row `grid grid-cols-4 gap-1` with `h-8 min-w-0 gap-0.5 !px-1 !py-0 !text-xs whitespace-nowrap` (0px height change and 0 clipped labels even with 4 simultaneous `99+`/`12`/`99+`/`3` badges at `1100px` & `1280px`) and measured rail scroll anchors in viewport Y (`rect.top`). | `e2e/paid-customer-service.spec.ts` (`Phase 2 PR 6 R2` step 2 at both `1100px` and `1280px`). |
| **P2-01** Drawer resurrects after resizing downward `1100 -> 900 -> 390 -> 900 -> 1100` | P2 | Reset `contextDrawerState` whenever `!isTwoColumnWorkspace` (`!inDesktopWorkspace || isWideDesktop`) in both `SupportTicketPage` and `PreSalesPage`. | `src/pages/SupportWorkspace.test.tsx` (`P2-01 & P2-02`) + `e2e/paid-customer-service.spec.ts` (`Phase 2 PR 6 R2` step 3). |
| **P2-02** Re-clicking active left-rail pre-sales row drops `?productId` & draft | P2 | `ImConversationRow` prevents default navigation on unmodified left-click when `active === true` (leaving modifier clicks & keyboard focus unaffected). | `src/pages/SupportWorkspace.test.tsx` (`P2-01 & P2-02`) + `e2e/paid-customer-service.spec.ts` (`Phase 2 PR 6 R2` step 3). |
| **P2-03** Duplicate switch-product button during 190ms drawer exit | P2 | Added `DrawerContentPresenceTracker` (`onContentPresenceChange`) inside `PreSalesContextDrawer` (`SideSheet` child) and gated `hideInlineProductContext` on `isWideDesktop || contextDrawerOpen || contextDrawerMounted` so simultaneous `presales-switch-product-confirm` count never exceeds 1 across open, 190ms exit animation, and closed states. | `e2e/paid-customer-service.spec.ts` (`Phase 2 PR 6 R2` step 3 live `MutationObserver` asserting `maxSwitchBtns === 1`). |
| **P3-01** Stale JSDoc layout comment in `PreSalesPage.tsx` | P3 | Updated `PreSalesPage.tsx` JSDoc to describe the desktop 3-column / 2-column+drawer workspace and standalone `/pre-sales/new` layouts accurately. | Verified in diff. |
| **Additional catch (`94bf0c5a`)** `.sr-only` message timestamps escaping into `<main overflow-hidden>` | P1 (pre-emptive) | Added `relative` to `presales-message-list`, `support-message-list`, `support-workspace-rail-scroll`, and desktop pre-sales card container, and switched desktop workspace shell & `<main>` from `overflow-hidden` to `overflow-clip` so `.sr-only` never inflates `<main>.scrollHeight` and `<main>` can never be programmatically scrolled on composer focus. | `e2e/paid-customer-service.spec.ts` (`Phase 2 PR 6` asserting `main.scrollTop === 0` and `main.scrollHeight - main.clientHeight <= 2` on cold Vite start). |

## Round 2 Review Findings Closure (`d7e2473d..b7b4fb52`)

| Finding | Severity | Root Cause & Fix | Regression Evidence |
|---|---|---|---|
| **P1-R2-01** Sticky workspace inbox revocation bypassed by subsequent sync (`visibilitychange` / `cs.buyer`) | P1 | Added synchronous session-scoped `workspaceRevocationRef` + `isWorkspaceRevokedForSession` and explicit `inboxRecoverySeq` + `retryWorkspaceInbox` in `SupportWorkspaceContext` / `SupportWorkspaceLayout`, passed workspace revocation props unconditionally for existing conversations in `PreSalesPage` (surviving `<1024px` resizes), and gated `load` / `loadDetail` / realtime invalidation / degraded polling / mutation `owns()` / `/read` advancement in both `SupportTicketPage` and `PreSalesChatPanel` until the workspace inbox explicitly recovers in the same session. | `src/pages/SupportWorkspace.test.tsx` (`P1-R2-01`) + `e2e/paid-customer-service.spec.ts` (`Phase 2 PR 6 R3` steps 1 & 2, ticket & pre-sales). |
| **P1-R2-02** Revoked thread row resurrects after `1280 -> 900 -> 1280` breakpoint round-trip | P1 | Lifted session-scoped `revokedRoutePathsRef` (with unified `matchesWorkspaceRoutePath` matcher) from `SupportInboxPanel` up to `SupportWorkspaceLayout` (which stays mounted across `<1024px` <-> `>=1024px` resizes), wired `SupportInboxPanel` (`mode="rail"` & `mode="page"`) to filter via `isRoutePathRevoked` (including before scroll-anchor / new-activity diffing), wired `PreSalesPage` `onThreadAccessRevoked` across all viewports, and cleared a path ONLY on session change or explicit detail 200 via `notifyThreadAuthorized`. | `src/pages/SupportWorkspace.test.tsx` (`P1-R2-02`, both `1280->900->1280` and `900->1280`) + `e2e/paid-customer-service.spec.ts` (`Phase 2 PR 6 R3` step 3 with 500ms delayed static inbox). |
| **P1-R2-03** Pre-sales pending-send reconciliation GET 404 retains stale conversation & uncertain bubble | P1 | Handled `401`, permission `403` (excluding `EMAIL_VERIFICATION_REQUIRED`), and `404` inside `PreSalesChatPanel.reconcilePendingSend` `catch` for existing conversations (`pendingSend.op === 'message' && pendingSend.conversationNo`), routing through `evictFatal` + `{ outcome: 'revoked' }` for both direct retry and `409 IDEMPOTENCY_KEY_REUSED` reconciliation paths while preserving idempotent retry protection for network / `5xx` / `EMAIL_VERIFICATION_REQUIRED`. | `src/pages/SupportWorkspace.test.tsx` (`P1-R2-03`) + `e2e/paid-customer-service.spec.ts` (`Phase 2 PR 6 R3` step 4, Path A + Path B + 503 control). |

## Round 3 Review Findings Closure (`80f833b7..e2c73b93`)

| Finding | Severity | Root Cause & Fix | Regression Evidence |
|---|---|---|---|
| **R3-01** Detail 404 arriving before delayed inbox 404 swallows workspace revocation | P1 | Removed `backgroundSeqRef.current += 1` / `backgroundInFlightRef = false` / `trailingBackgroundRefreshRef = false` from `SupportInboxPanel.revokeThreadRow`: in-flight inbox requests for the same session & query now stay valid to surface delayed `401`/`403`/`404` workspace revocation via `evictOnAccessError`, while any `200` inbox response still excludes the revoked thread row through `filterOutRevokedItems`. | `src/pages/SupportWorkspace.test.tsx` (`R3-01`, ticket & pre-sales) + `e2e/paid-customer-service.spec.ts` (`Phase 2 PR 6 R3` step 5a–5b, detail 404 before 500ms-delayed inbox 404). |
| **R3-02** Continuously mounted desktop left rail still filters out re-authorized row after detail 200 | P2 | Removed duplicate local `revokedRoutePathsRef` from `SupportInboxPanel.tsx` so `SupportWorkspaceLayout.revokedRoutePathsRef` is the single source of truth; once `notifyThreadAuthorized` clears the path on detail `200`, the still-mounted left rail immediately restores the row on refresh without requiring rail unmount. | `src/pages/SupportWorkspace.test.tsx` (`R3-02`, ticket & pre-sales) + `e2e/paid-customer-service.spec.ts` (`Phase 2 PR 6 R3` step 6a–6b, continuous mounted rail + desktop `/support` return). |

## Verification Evidence

### Bound to Round 4 Code SHA `e2c73b93d098e0a0890270934321d0d22c38a12a`

| Check / Command | Exit Code | Result |
|---|---|---|
| `git diff --check origin/develop..e2c73b93` | 0 | Clean |
| Forbidden-path diff check (`server/`, `src/components/support/supportLabels.ts`, `src/utils/datetime.ts`, `.github/`, `Dockerfile*`, `docker-compose*`) | 0 | Zero diff |
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `npm run check:migrations` | 0 | 2/2 passed |
| `npm run test:architecture` | 0 | 23/23 passed (`FE-01..FE-03`, static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `./node_modules/.bin/eslint --max-warnings 0` on all 19 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b && vite build` passed |
| `npm test -- --run --maxWorkers=3` (full frontend Vitest suite) | 0 | **323/323 test files, 2,926/2,926 tests passed** (incl. `SupportWorkspace.test.tsx` 17/17) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 6" --repeat-each=3 --retries=0` | 0 | **9/9 passed** (3 specs × 3 runs, 1.3m, zero retries) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "mobile full-screen\|mobile chat composer\|Phase 1 PR 3\|Phase 2 PR 5" --retries=0` | 0 | **26/26 passed** (2.4m, zero retries) |

### Not Run Locally (Deferred to GitHub Actions CI)
- Backend integration test shards (zero `server/` changes in PR 6).
- Live-backend cross-end happy-path E2E test (`paid customer service cross-end happy path`) and unrelated E2E specs, CodeQL, and GitHub Actions `CI OK` (PR 6 will carry the `run-e2e` label).
