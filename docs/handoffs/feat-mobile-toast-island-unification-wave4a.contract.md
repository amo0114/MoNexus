# Wave 4A mobile notification routing contract

The coordinating T3 implementation task relayed Owner approval of the Wave 4 decisions on 2026-12-03. The branch is based on Wave 4B at `a508a253a3470c130e612aec0a77ab5a7a995cf6`.

- Below 768px, the mounted Layout shows short success and info feedback as the compact pill. Long success and info, warnings, and errors use the expanded island. Their visible durations are 2.4s, 3s, 4s, and 4.5s respectively.
- Errors and warnings interrupt order, action, favorite, and quiet feedback. Preserve order phase, action callbacks, remaining visible time, and the action queue clock. Keep one urgent notice and up to three pending, deduplicate by tone and message, and evict the oldest from the lowest pending priority on overflow. Search hosts urgent feedback while it is open and holds ordinary feedback through exit.
- Modals host Toast cards inside the topmost live Radix Content, above the scrollable body. The overlay retains its layer through exit. Standalone pages and desktop without a modal use the app-level Toast.
- Each feedback ID is announced once. Pause visible expiry during interactions, obscuration, or backgrounding. Restore focus after dismissal only when the departing notice held focus. Preserve desktop favorite and checkout behavior and MerchantSupportModal copy, FAQ navigation, centered presentation, and dismissal.
- Scope covers feedback state, hosts, the shared dialog coordinator, the ten direct Radix Content consumers, MerchantSupportModal, targeted tests and these handoff documents. Wave 4B files, server, package manifests and lockfile, CI, and Docker configuration are outside scope.
- Local verification uses Node 22.23.1 and npm 10.9.8, with focused and full Vitest, lint, build, architecture checks, and the three mocked Chromium specs. Authorization covers an isolated worktree and local commits.
