# Mobile feedback island shell handoff

- Contract: [Mobile feedback island shell](fix-mobile-feedback-island-shell.contract.md)
- Branch: `fix/mobile-feedback-island-shell` from `develop@3bd3fe5d`.
- Owner report: an error from voting on a review leaves the resting navbar capsule visible underneath the feedback panel.
- Root cause: Layout removes the navbar controls from view but leaves the compact shell skin painted under the separately painted feedback panel.
- Admin follow-up: the admin table hover rule colors each cell even on touch devices. The shared rule now requires hover and a fine pointer. The Admin sticky switcher uses a 77px offset plus safe area against the current 65px navbar lane plus safe area. The old offset and its acceptance check are documented in mobile UI polish R2-P1.
- Sole writer: Codex, 2026-12-03.

The feedback layout now measures the notice and expands the navbar shell around it. The shell paints the only background and follows swipe drag. The notice contents appear after the resize. The regression clicks the review vote at a scrolled offset and verifies that the shell matches the notice dimensions and returns to its resting size at the same page offset.

Local verification used Node 22.23.1 on `3bd3fe5d` with the implementation in the working tree. `npm run build`, `npm run test:mobile-island` (200 tests), focused feedback tests (20 tests), and `npm run e2e:mobile-island` (24 Chromium tests) exited 0. A forced-hover check against the built CSS reproduced the former tint on a touch viewport and verified the current touch and desktop styles. WebKit could not start because the host lacks runtime libraries. Production and GitHub CI were not exercised.
