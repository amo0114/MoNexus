# Handoff for mobile navbar and island timing (Wave 3A)

- [Approved task contract](feat-mobile-chrome-island-sync-wave3a.contract.md)
- Implementer and sole writer was Codex on 2026-12-02.
- Branch `feat/mobile-chrome-island-sync-wave3a` in `/root/.t3/worktrees/MoNexus-new/t3-8b13936f-761707375dd0b5ca`.
- Base `origin/develop@a4d94d04e3216e46a89ad2cc05616f1c7e270660`. Verified implementation `400e2a1031b27ea47e3d9dd12b546941055f3f68` had a clean worktree before verification. This follow-up commit records the results.
- The mocked Chromium suites used local Vite on port 5192. The server has stopped. Both suites ran without a backend or database.

## Implemented behavior

- Mobile brand and pill now share strict 44px entry and 20px exit thresholds. Desktop brand uses its 36px and 16px thresholds.
- The Store navbar search trigger requires a mobile viewport and compact mode. Search restores focus to the trigger, the inline Store input, or the navbar brand, in that order. Focus on an outside control or modal takes precedence.
- Quiet and favorite expiry begins when their presentation opens. All four islands pause expiry for a hidden tab, search or a modal. Order confirmation timers use the same pause logic, and action and order notices retain pointer and focus pauses.
- The existing queue follows the mounted layout through the points dock's navigation to the Profile sheet. Pathname changes clear brief and order notices. Session changes and layout teardown drop actionable state according to the existing store lifecycle. New feedback created inside a modal can still show as a banner.

## Verification

All npm commands used Node 22.23.1 and npm 10.9.8.

| Command | Result | Revision |
| --- | --- | --- |
| `npm ci --no-audit --no-fund` | Exit 0, 443 packages installed | `a4d94d04`, same lockfile |
| Focused `npm test -- …` command below | Exit 0, 61 tests across 11 files | `400e2a10` |
| `npm test` | Exit 0, 2,127 tests across 265 files | `400e2a10` |
| `npm run lint` | Exit 0, 0 errors and 63 warnings | `400e2a10` |
| `npm run build` | Exit 0, TypeScript and Vite build passed with bundle warnings | `400e2a10` |
| `npm run test:architecture && npm run check:architecture` | Both exit 0, 22 tests passed. Compose environment coverage, architecture and OpenAPI checks passed. | `400e2a10` |
| `git diff --check` and `git diff --check a4d94d04..HEAD` | Both exit 0 | `400e2a10` |
| `npm run e2e:mobile-island -- e2e/mobile-chrome.spec.ts` | Exit 0, 3 Chromium tests passed | `400e2a10` |
| `npm run e2e:mobile-island -- e2e/mobile-island-quality.spec.ts` | Exit 0, 6 Chromium tests passed, including both fake-clock scenarios | `400e2a10` |

```sh
npm test -- \
  src/components/layout/useNavbarScroll.test.ts \
  src/components/layout/NavbarActions.test.tsx \
  src/components/MobileSearchIsland.test.tsx \
  src/hooks/useIslandQueuePause.test.ts \
  src/components/layout/useLayoutIslands.test.ts \
  src/components/OrderSuccessIsland.test.tsx \
  src/components/ActionIslandNotice.test.tsx \
  src/components/QuietIslandNotice.test.tsx \
  src/components/FavoriteIsland.test.tsx \
  src/stores/appStore.test.ts \
  src/stores/islandQueue.test.ts
```

## Round 1 review fixes

Independent review of `1f07f4e21a2f051e03343379a2b7be4e6402581d` returned `REQUEST_CHANGES`. The fixes are in `2b223b0219f46dc241661ac543e6b35990b6a83c`.

- The desktop favorite card renders again and uses the same remaining-time clock as mobile. The desktop layout keeps its regular navbar chrome. A unit test covers expiry across a hidden tab and a modal.
- The Store-only search mount removes the search panel and its backdrop on navigation. A Chromium test reproduces the prior behavior with the exit clock frozen, then verifies that Browser Back removes both elements and leaves destination focus alone.
- A pending quiet notice can activate mobile notice chrome while search is closed. Order confirmation uses 800 ms when its CSS duration is unavailable or invalid.

### Round 1 verification

All commands ran on the clean fix revision `2b223b0219f46dc241661ac543e6b35990b6a83c` using Node 22.23.1 and npm 10.9.8. The mocked Chromium server on port 5192 has stopped.

| Command | Result |
| --- | --- |
| Focused `npm test -- …` command above | Exit 0, 63 tests across 11 files |
| `npm test` | Exit 0, 2,129 tests across 265 files |
| `npm run lint` | Exit 0, 0 errors and 63 warnings |
| `npm run build` | Exit 0, TypeScript and Vite build passed with bundle warnings |
| `npm run test:architecture && npm run check:architecture` | Both exit 0, 22 tests passed. Compose environment coverage, architecture and OpenAPI checks passed. |
| `git diff --check` and `git diff --check a4d94d04..HEAD` | Both exit 0 |
| `npm run e2e:mobile-island -- e2e/mobile-chrome.spec.ts` | Exit 0, 4 Chromium tests passed, including Browser Back with the clock frozen |
| `npm run e2e:mobile-island -- e2e/mobile-island-quality.spec.ts` | Exit 0, 6 Chromium tests passed, including both fake-clock scenarios |

## Outstanding verification

- The edited `e2e/mobile-regression.spec.ts` and `e2e/mobile-ui-polish.spec.ts` require an integrated app and seeded database. This wave ran the two requested mocked Chromium suites.
- Independent re-review and GitHub CI are pending.
