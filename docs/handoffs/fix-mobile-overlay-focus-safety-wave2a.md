# Handoff for mobile overlay focus and gesture safety (Wave 2A)

- [Approved task contract](fix-mobile-overlay-focus-safety-wave2a.contract.md)
- Implementer and sole writer was Codex on 2026-12-02.
- Branch `fix/mobile-overlay-focus-safety-wave2a` in `/root/.t3/worktrees/MoNexus-new/t3-0b1485b5-0fe4a9f11b40cd21`.
- Base `origin/develop@8a945c57249ed75ddd210286ed0b9529e6500768`. Initial implementation `6ed50bb7d9de3e10749c38852be8ea94058b4456`. Round 1 fixes `a9316cfe1bb43323fa632a233c61a849c4e067d6`.
- Browser tests used Vite on ports 5192 for mobile chrome and 5197 for the product gallery. Both suites mocked APIs. Both servers were stopped. No database or external service was used.

## Implementation and regression coverage

- The lightbox uses the shared Radix overlay above standard modals. It traps focus, restores the previously focused element, and handles arrows at the dialog boundary. Tests cover nested modal depth and scroll-lock lifetime, focus wrapping, Escape and button dismissal, and one image change per arrow key.
- Share uses the same Radix modal behavior at both breakpoints. The mobile layout remains a bottom sheet, and the desktop layout keeps its anchor geometry, transparent backdrop, and initial panel focus. Tests cover mobile focus wrapping, Escape, anchor restoration, depth, inline body overflow, and desktop geometry and copying.
- Mobile search handles Escape from focused controls, wraps Tab, and closes when focus leaves. It keeps the existing closing inert state and focus restoration after the animation. Tests cover Escape from a chip, trigger restoration, Tab wrapping, outside focus, and IME Escape.
- A canceled scratch clears drawing state and releases capture without revealing. A canceled toast swipe returns the card to its resting position without dismissing. Tests use a fully scratched coating and an above-threshold swipe to distinguish cancellation from completion.
- The segmented control clears its timers during both travel and landing. Focusing any dock tab reveals the hidden bar. The review dialog locks submissions synchronously. Tests cover both timer phases, dock scroll and focus, and rapid create and edit clicks within one React batch.

## Verification

Node 22.23.1 and npm 10.9.8 were used. The focused tests and mobile chrome suite ran before the implementation commit on the same code. The dependency installation ran on the base with the same lockfile. The remaining checks ran on the clean implementation revision.

| Command | Result |
| --- | --- |
| `npm ci --no-audit --no-fund` | Exit 0, 443 packages installed |
| `npm test` | Exit 0, 2,086 tests passed across 259 files |
| `npm run lint` | Exit 0, 0 errors and 63 warnings outside the changed files |
| `npm run build` | Exit 0, TypeScript and Vite build passed. Vite reported chunk-size and mixed static/dynamic import warnings. |
| `npm run test:architecture && npm run check:architecture` | Both exit 0, 22 tests passed. Compose environment coverage, module boundaries, and OpenAPI references passed. |
| `git diff --check` and `git diff --check 8a945c57249ed75ddd210286ed0b9529e6500768..HEAD` | Both exit 0 |
| `npm run e2e:mobile-island -- e2e/mobile-chrome.spec.ts` | Exit 0, 3 Chromium tests passed |
| `CI=1 E2E_BASE_URL=http://127.0.0.1:5197 npm exec -- playwright test e2e/product-gallery-interactions.spec.ts --retries=0 --workers=1 --reporter=list` | Exit 0, 4 Chromium tests passed. Vite started with `VITE_API_PROXY_TARGET=http://127.0.0.1:1 npm run dev -- --host 127.0.0.1 --port 5197 --strictPort`. |

The focused run exited 0 with 42 tests passing across 9 files.

```sh
npm test -- src/components/ProductImageLightbox.test.tsx src/components/catalog/ProductSharePanel.test.tsx src/components/MobileSearchIsland.test.tsx src/components/StoreSearchPanel.test.tsx src/components/ScratchReveal.test.tsx src/components/Toast.test.tsx src/components/ui/FluidSegmentedControl.test.tsx src/components/BottomTabBar.test.tsx src/components/reviews/ReviewsBuyerFlow.test.tsx
```

## Outstanding verification

- The seeded `e2e/mobile-ui-polish.spec.ts` suite requires the integrated application and a seeded database. This wave used frontend-only verification and the two mocked Chromium suites above.
- The first independent review covered `207ab5824cafddb74ae91adfc4f77482d255a5ae` and returned `REQUEST_CHANGES`. Reviewer re-check of the fixes and GitHub CI are pending.

## Round 1 review fixes

- The lightbox backdrop uses the shared `overlayIn` animation. A unit test checks the overlay class list and a Chromium check measures the final opacity against the production CSS.
- Search restores the trigger when focus falls back to the document after the exit. Tests verify that an outside focus target retains focus through unmount and that Escape, cancel, and backdrop clicks still restore the trigger.
- Toast releases pointer capture on cancellation. The test unmounts before resetting the store and verifies the captured pointer ID was released.
- The dock clears accumulated scroll distance when focus reveals it. The regression test sends a 1 px scroll followed by fresh movement beyond the threshold.
- Review dismissal checks the synchronous submission lock. The create and edit tests send Escape between the click and React's disabled-state update.

### Round 1 verification

All reruns used Node 22.23.1 and npm 10.9.8. The focused run used the command above and the same source as the implementation commit. The remaining checks started from clean revision `a9316cfe1bb43323fa632a233c61a849c4e067d6`.

| Command | Result |
| --- | --- |
| Focused `npm test -- …` command above | Exit 0, 44 passed across 9 files, with no React `act` warnings |
| `npm test` | Exit 0, 2,088 passed across 259 files |
| `npm run lint` | Exit 0, 0 errors and 63 warnings |
| `npm run build` | Exit 0, TypeScript and Vite build passed with bundle warnings |
| `npm run test:architecture && npm run check:architecture` | Both exit 0, 22 tests passed and architecture checks passed |
| `git diff --check` and `git diff --check 207ab5824cafddb74ae91adfc4f77482d255a5ae..HEAD` | Both exit 0 |
| `npm run e2e:mobile-island -- e2e/mobile-chrome.spec.ts` | Exit 0, 3 Chromium tests passed |
| `CI=1 E2E_BASE_URL=http://127.0.0.1:5197 npm exec -- playwright test e2e/product-gallery-interactions.spec.ts --retries=0 --workers=1 --reporter=list` | Exit 0, 4 Chromium tests passed |
| `node --input-type=module < /tmp/monexus-wave2a-r1-backdrop.mjs` | Exit 0, Chromium measured opacity 1 after 400 ms with the fixed classes and 0 with the previous class combination |
