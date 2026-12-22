# Handoff: `redesign-presales-entry-and-chat`

- **Branch**: `feat/cs-buyer-entry-and-chat-redesign` (branched from `origin/develop` `e34efb45`)
- **Worktree**: `/root/projects/worktrees/cs-buyer-entry-and-chat-redesign`
- **Status**: Implementation & local verification complete; entering independent Astra code review.

## Key Implementation Decisions (Owner Approved 2026-12-22)

1. **Product Detail Persistent Customer Service Entry**:
   - Single shared probe hook `src/hooks/usePreSalesEntry.ts` scoped by `(currentSessionKey, merchantId, productId)`.
   - All viewports navigate directly to full-page Option B (`/pre-sales/:conversationNo` or `/pre-sales/new`); `PreSalesChatDrawer.tsx` deleted.
   - Mobile bottom bar Slot-1 upgrades `售后指引` -> `客服` (with static non-live `AI` badge when `aiEnabled`) inside fixed `48px` width, deferring swap while focused/pointer-pressed or while `MerchantSupportModal` is open; middle「服务保障」retains `ProductSupportButton` (`data-pdp-support=""`) for after-sales accessibility and modal focus restore.
   - Tablet exposes `客服` in both first-screen `inflow-buy-card` and scrolled bottom bar.
   - Desktop upgrades `.pd-purchase-footer` `.pd-actions` to 3 persistent actions (`[客服] [收藏] [立即兑换]`).
2. **Desktop Option B Full Page & Mobile Immersive Chat (per GPT/Astra approved design spec)**:
   - Desktop (`≥1024px`): `max-w-[1040px]` centered 2-column full-height workspace (`732 + 20 + 288`), zero Footer, zero outer scroll at `1440×900` (`docScrollHeight === 900`, `listHeight === 450px`, `disclosureHeight === 65px`, `railWidth === 288px`).
   - Mobile (`<768px`, strictly `/pre-sales/new` & `/pre-sales/:conversationNo`): hides site Navbar/Footer/BottomTabBar, disables Dynamic Island hosting (`setIslandNoticeAvailable(false)`) so `EmailVerificationBanner` and fallback toasts remain visible, restores `--navbar-current-h` on exit; measured at `390×844` with `34px` safe-area: `docScrollHeight === 844`, `appbarHeight === 72px`, `listHeight === 493px`, `composerBottom === 778px <= 810px`.
   - 4 static fill-only quick-prompt chips on `/pre-sales/new`, mobile `···` overflow menu housing「结束咨询」+ confirm dialog, dual badges on desktop/tablet vs single prioritized badge on mobile, DOM-visibility check before submitting `aiDisclosureVersion`.

## Verified Checks (Pre-Review)

- `npm run build` (`tsc -b && vite build`): exit 0
- `npm run lint`: exit 0 (0 errors, 0 new warnings)
- `npm run test:architecture && npm run check:architecture && npm run check:migrations`: exit 0
- `npm test -- --run`: 313/313 files, 2712/2712 tests passed (exit 0)
- `npx playwright test --config=playwright.mobile-island.config.ts e2e/mobile-island-quality.spec.ts`: 17/17 passed (exit 0)
- `npx playwright test e2e/paid-customer-service.spec.ts` (against migrated+seeded `monexus_test`): 2/2 passed (exit 0)
- 6 live 2× screenshots captured & visually inspected against approved design spec.
