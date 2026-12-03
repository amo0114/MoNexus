# Mobile overlay focus and gesture safety (Wave 2A)

The Owner approved this wave of the MoNexus Mobile Frontend Optimization Plan on 2026-12-02, as relayed by the coordinating implementation task. Use branch `fix/mobile-overlay-focus-safety-wave2a` from `origin/develop@8a945c57249ed75ddd210286ed0b9529e6500768`. The authorization covers implementation, isolated local verification, and local commits.

| Scope | Acceptance |
| --- | --- |
| `ProductImageLightbox.tsx` | Use the shared Radix overlay and modal depth. Trap and restore focus, close with Escape, move one image per arrow key, and preserve full-viewport gallery controls and backdrop above standard modals. Let Radix manage scroll locking. |
| `catalog/ProductSharePanel.tsx` | Use the shared Radix dialog for the mobile bottom sheet with modal depth, focus management, Escape, and Radix scroll locking. Preserve desktop anchor positioning, popover presentation, copy behavior, and existing test IDs. |
| `MobileSearchIsland.tsx`, `StoreSearchPanel.tsx` | Close on Escape from any search control, restore focus when the closing surface leaves, and contain keyboard interaction. Preserve IME confirmation, committed Enter, closing inert state, and navbar geometry. |
| `ScratchReveal.tsx`, `Toast.tsx` | Cancel scratch drawing and release capture without revealing. Cancel toast drag and spring back without dismissing. |
| `ui/FluidSegmentedControl.tsx`, `BottomTabBar.tsx`, `ReviewDialog.tsx` | Clear both animation timers on unmount, reveal the hidden dock on child focus, and synchronously guard pending review submissions. |
| Corresponding frontend tests and handoff | Cover each regression. Verify using Node 22 and npm 10 with a clean install, full frontend test suite, lint, build, architecture tests and checks, and Git diff checks. |

All component paths are relative to `src/components/`. Wave 2B owns `Dialog.tsx`, `SideSheet.tsx`, `MobileNavDrawer.tsx`, `AdminNav.tsx`, `MobileSkuSheet.tsx`, `ProductDetailMobile.tsx`, `00-tailwind-layers.css`, `10-tokens.css`, `50-island-reveal.css`, and `60-motion-system.css`. Server, CI, Docker, deployment, push, PR operations, and `master` are outside this authorization.
