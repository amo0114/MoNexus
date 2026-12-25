# Handoff — Phase 2 · PR 6: Desktop Multi-Column Workspace

- **Change**: `openspec/changes/add-cs-read-receipts-and-im-inbox`
- **Branch**: `feat/cs-desktop-workspace`
- **Base (`origin/develop`)**: `3ddc57163f237cf690aa9dca6baaaa10547fe9a4` (includes merged PR #512, #514, #515, #516, and #518)
- **Verified Round 1 Code Commit SHA**: `5260b5e92d7cdcd653bb0747d22ed392074f7790`
- **Status**: Ready for Round 1 independent review (`Astra`)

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
   - `src/components/support/SupportWorkspaceContext.tsx`: provides `{ inDesktopWorkspace, isWideDesktop, activeRoutePath, notifyThreadMutated }` (defaulting to standalone `false`/`null` so all existing standalone page unit tests remain 100% compatible).
   - `src/components/support/SupportWorkspaceEmptyState.tsx`: pure presentational neutral placeholder (`data-testid="support-workspace-empty"`) for bare desktop `/support` — zero auto-selection, zero detail fetches, zero `/read` requests.
   - `src/components/support/SupportWorkspaceLayout.tsx`: mounts a persistent desktop left inbox rail (`>=1024px`) alongside `<Outlet />` wrapped in an inner `<RouteErrorBoundary>` + `<Suspense>` (preventing lazy thread chunk loads from hiding the left rail), and collapses to `display: contents` on `<1024px` without changing `<Outlet />`'s reconciliation slot so viewport resizes across `1024px` never unmount active threads or drop unsent drafts.
   - `src/components/Layout.tsx` & `src/App.tsx`: wraps `/support`, `/support/:ticketNo`, and `/pre-sales/:conversationNo` in `<SupportWorkspaceLayout />` (leaving `/support/new` and `/pre-sales/new` directly under `<RequireAuth />`), locks desktop workspace shell to `h-[100dvh] overflow-hidden` at `max-w-[1440px]`, and omits `<LayoutFooter />` on `isDesktopSupportWorkspace`.

2. **Persistent Container-Scrolled Left Inbox Rail & Active Selection**:
   - `src/components/support/SupportInboxPanel.tsx`: extracts PR 5's unified inbox into a reusable component supporting `mode="page"` (`window` scroll, `<1024px` & standalone) and `mode="rail"` (`railScrollRef` container scroll, `>=1024px` desktop left rail) while preserving all PR 5 concurrency, scroll-anchoring, temporary bottom-spacer compensation, and sticky `"有新消息"` pill invariants inside both scroll containers.
   - URL query param isolation: `SupportInboxPanel` reads/writes URL query params ONLY when `mode === 'page'` or on bare `/support` — never mutating thread URLs (e.g. `/pre-sales/:conversationNo?productId=202`) while keeping rail search/channel/scroll intact across thread switches, and resyncing cleanly when explicitly navigating back to `/support?...`.
   - `src/components/support/ImConversationRow.tsx`: adds `active` highlighting (`aria-current="page"`, `data-active="true"`, `color-mix` tint complying with `tailwindVarOpacity.test.ts`).
   - `src/pages/SupportPage.tsx`: delegates to `<SupportWorkspaceEmptyState />` inside desktop workspace and `<SupportInboxPanel mode="page" />` otherwise.

3. **3-Column (`>=1280px`) & 2-Column + Collapsible Context Drawer (`1024–1279px`) Thread Panes**:
   - `src/components/support/SupportTicketContextRail.tsx` & `src/pages/SupportTicketPage.tsx`: adds fixed 3rd-column `SupportTicketContextRail` at `>=1280px` and `SideSheet`-backed `SupportTicketContextDrawer` (`data-testid="workspace-context-drawer"`) at `1024–1279px` keyed by `${sessionKey}:${ticketNo}` (`P0-15` synchronous unmount; closes drawer cleanly before opening `ConfirmDialog` on withdraw), keeps `<AiDisclosureBanner />` always visible in the main chat column across all breakpoints, keeps `<TicketThread />` & `<ReplyComposer />` in a unified reconciliation tree across resizes, and notifies the mounted left rail after `/read`, reply, and ticket actions.
   - `src/components/preSales/PreSalesContextRail.tsx`, `src/components/preSales/PreSalesChatPanel.tsx`, & `src/pages/PreSalesPage.tsx`: adds `PreSalesContextDrawer` (`SideSheet`), adds minimal `fillWorkspaceHeight` & `onThreadActivity` props to `PreSalesChatPanel` (mobile keyboard logic untouched), deduplicates inline vs drawer switch-product cards (`hideInlineProductContext = inDesktopWorkspace ? (isWideDesktop || contextDrawerOpen) : isDesktopViewport`), stabilizes the `1024–1279px` top bar while loading to avoid vertical CLS, auto-closes the drawer when resizing up to `>=1280px`, and keys the drawer by `${sessionKey}:${conversationNo}` for synchronous `P0-15` teardown.

4. **Tests & Verification (`tasks.md` 6.2)**:
   - `src/pages/SupportWorkspace.test.tsx`: 7 unit/integration tests covering bare `/support` zero auto-read (`1280px` & `1100px`), 3-column ticket/pre-sales switching & active highlighting, `1024–1279px` collapsible drawer toggle & URL `?productId` isolation, draft survival across `1280 <-> 1100 <-> 900` resizes, `<1024px` single-column fallback, `P0-15` synchronous cross-account drawer unmount, and `/support?...` URL resync.
   - `e2e/paid-customer-service.spec.ts`: adds `Phase 2 PR 6` Chromium Playwright E2E covering `1280×800` 3-column blank zero auto-read, rail scroll anchoring (`<=1.5px`) + `"有新消息"` pill, 3-column non-overlapping geometry + initial bottom scroll + AI `1.2` reply sends, `1100×800` 2-column + drawer + `?productId=202` + Esc + resize draft survival, `P0-15` cross-tab zero-leak teardown, and `390×844` mobile single-column + full-screen immersive fallback. Updates the 8 single-column `window.scrollTo` PR 5 tests (`R1/R2/R4/R5/R7/R8/R9/R10`) from `1024×640` to `900×640` (single-column page mode) while leaving PR 5 `R11–R21` running at `1024×640` (desktop rail mode) and `R22–R25` at `390×844`.

## Verification Evidence

### Bound to Round 1 Code SHA `5260b5e92d7cdcd653bb0747d22ed392074f7790`

| Check / Command | Exit Code | Result |
|---|---|---|
| `git diff --check origin/develop..5260b5e9` | 0 | Clean |
| Forbidden-path diff check (`server/`, `supportLabels.ts`, `datetime.ts`, `.github/`, `Dockerfile*`, `docker-compose*`) | 0 | Zero diff |
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `npm run check:migrations` | 0 | 2/2 passed |
| `npm run test:architecture` | 0 | 23/23 passed (`FE-01..FE-03`, static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `npx eslint --max-warnings 0` on all 17 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b && vite build` passed |
| `npm test -- --run --maxWorkers=3` (full frontend Vitest suite) | 0 | **323/323 test files, 2,916/2,916 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 6" --repeat-each=3 --retries=0` | 0 | **3/3 passed** (11.4s, 7.8s, 8.8s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "mobile full-screen\|mobile chat composer\|Phase 1 PR 3\|Phase 2 PR 5\|Phase 2 PR 6" --retries=0` (pre-commit identical tree) | 0 | **27/27 passed** (3.3m) |

### Not Run Locally (Deferred to GitHub Actions CI)
- Backend integration test shards (zero `server/` changes in PR 6).
- Live-backend cross-end happy-path E2E test (`paid customer service cross-end happy path`) and unrelated E2E specs, CodeQL, and GitHub Actions `CI OK` (PR 6 will carry the `run-e2e` label).
