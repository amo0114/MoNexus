# Handoff: feat-unified-panel-shell-nav

- **Task Contract**: [feat-unified-panel-shell-nav.contract.md](./feat-unified-panel-shell-nav.contract.md)
- **Branch**: `feat/unified-panel-shell-nav` (base `origin/develop@95f2b404`)
- **Worktree**: `/root/projects/worktrees/unified-panel-shell-nav`
- **Verified Code Commit**: `02dba187eb67b2a2ffbb0780976d49ae51213186`
- **Status**: Implementation complete & locally verified; pushing PR to `develop` (with `run-e2e`) and submitting to fixed Astra review thread.

## Summary of Changes

1. **Shared Panel Navigation & Workspace Shell (`src/components/navigation/`)**:
   - Added `PanelNav.tsx` and `PanelShell.tsx` unifying:
     - Mobile (`<md`) in-flow breadcrumb trigger (`商家中心 / 当前页` via `breadcrumbRoot` or `<分组> / <当前页>` default) + Radix bottom-sheet drawer with grab handle, swipe-to-dismiss, entrance interrupt, keyboard focus trap, and focus restoration.
     - Tablet (`md..<desktop>`) sticky bar anchored to `var(--navbar-current-h)` (no static `--navbar-h` overlap).
     - Desktop (`≥lg` / `≥xl`) sticky vertical sidebar rail with optional collapsible disclosure groups (`collapsibleGroups`), capability filtering (`isItemAvailable`), and pending badges (`badges`).
   - Generalized Dynamic Island panel switcher bridge in `src/stores/appStore.ts`, `src/utils/routeMatch.ts`, `src/components/Layout.tsx`, and `src/components/layout/NavbarActions.tsx`:
     - Added monotonic `panelNavOwnerId` registration guard (`registerPanelNav` / `unregisterPanelNav`) so overlapping mount/unmount route transitions cannot wipe out an active registration.
     - Bidirectional sync with legacy `adminNav*` state/setters and full reset on auth identity switch/logout.
     - Generalized `Layout.tsx` `inert` focus-recovery to support both `admin-island-nav-trigger` and `merchant-island-nav-trigger`.

2. **Admin Zero-Behavior-Change Migration**:
   - Refactored `src/components/admin/AdminNav.tsx` to wrap `PanelNav` and `src/pages/AdminPage.tsx` to wrap `PanelShell`, preserving all existing exports, `data-testid`s, ARIA semantics, collapsible 5-group desktop rail (`xl`), and Dynamic Island bridge contracts.
   - Updated `src/styles/mobileSheetMotion.test.ts` to inspect shared `PanelNav.tsx` and assert `AdminNav.tsx` delegates to `PanelNav`.

3. **Full Merchant Workspace Unification**:
   - Refactored `src/components/merchant/MerchantShell.tsx` on top of `PanelShell` + `PanelNav` (3 groups: `店铺经营`, `客户与评价`, `结算与设置`; 12 items including dedicated `workbench` = `商家待办`), removing the old `<lg` horizontal scroll strip and static `--navbar-h` sticky overlap while preserving exact permission filtering (`operations` / `workbench` / `dashboard` / `reviews` / `readOnly` historical tabs).
   - Updated `src/App.tsx` (`/merchant/workbench` now passes `active="workbench"`).
   - Migrated `src/pages/MerchantDashboardPage.tsx` to `<MerchantShell active={activeTab} onSelectLocalTab={setActiveTab}>`.
   - Conditionally wrapped `src/pages/MerchantSupportPage.tsx` in `<MerchantShell active="conversations">` for shop owners (`hasMerchantCapability(user, 'history.read') && self?.memberRole !== 'staff'`), while keeping plain customer-service staff on the clean standalone workbench with zero owner-only nav entries.
   - Conditionally wrapped `src/pages/SupportNewPage.tsx` in `<MerchantShell active="support">` only when `!toMerchant && params.get('as') === 'merchant' && hasMerchantCapability(user, 'history.read')`.
   - Aligned `src/components/ui/RouteFallback.tsx` mobile merchant workspace skeleton to the unified trigger bar (`lg:hidden h-11 w-full rounded-xl`).

4. **Remaining Site-Wide Sticky Offset Fixes**:
   - `src/components/catalog/productDetail/ProductDetailTablet.tsx:345`: `top-[calc(var(--navbar-h)+var(--safe-top))]` → `top-[var(--navbar-current-h)]`.
   - `src/pages/merchant/ProductCreateWizard.tsx:797`: `lg:top-20` → `lg:top-[calc(var(--navbar-current-h)+1rem)]`.

5. **Tests & E2E Selectors**:
   - Added `src/components/navigation/PanelNav.test.tsx` and `src/components/merchant/MerchantShell.test.tsx`.
   - Extended `src/components/layout/NavbarActions.test.tsx` and `src/stores/appStore.test.ts` for merchant island routes and `ownerId` transition safety.
   - Updated mobile merchant nav selectors in `e2e/mobile-island-merchant-final.spec.ts`, `e2e/mobile-regression.spec.ts`, and `e2e/mobile-ui-polish.spec.ts`.

## Local Verification (at code commit `02dba187`)

All commands ran under Node `v22.23.1` / npm `10.x`:

| Command | Exit Code | Result |
|---|---:|---|
| `npm run build` (`tsc -b && vite build`) | 0 | Passed (2663 modules transformed) |
| `npm run test:architecture` | 0 | 22/22 passed |
| `npm run check:architecture` | 0 | Passed |
| `npm run check:migrations` | 0 | 2/2 passed |
| `npm test` (full frontend Vitest) | 0 | 305/305 files, 2660/2660 tests passed |
| `npx playwright test --config=playwright.mobile-island.config.ts` | 0 | 50/50 passed (includes `mobile-island-merchant-final.spec.ts` 12/12 across 320/390/1280px) |
| Isolated Playwright multi-breakpoint visual self-check (375×812 / 390×844 / 768×1024 / 1280×800) | 0 | 5/5 scenarios passed + 10 screenshots visually inspected (zero overlap, zero horizontal overflow, zero pageerrors) |
| `git diff --check` | 0 | Clean |

### Not Run Locally
- Full DB-backed Playwright E2E suite (`e2e/mobile-ui-polish.spec.ts`, `e2e/mobile-regression.spec.ts`, `e2e/admin-grouped-nav.spec.ts`, etc.) and backend tests (`server/` untouched): delegated to GitHub Actions CI with `run-e2e` label on PR creation.

## Next Steps
- Push `feat/unified-panel-shell-nav`, open PR against `develop` with `run-e2e` label, wait for `CI OK`, and complete independent review on the fixed Astra review thread until `APPROVE`.
