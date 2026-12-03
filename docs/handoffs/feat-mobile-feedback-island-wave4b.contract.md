# Task Contract — Wave 4B (`feat/mobile-feedback-island-wave4b`)

- **Base**: `origin/develop` (`dbba4d71`)
- **Owner**: Antigravity (UI/UX, visual hierarchy, material discipline, motion & touch gestures)
- **Allowed Files (strictly disjoint from Wave 4A)**:
  - `src/components/FeedbackIslandNotice.tsx`
  - `src/components/FeedbackIslandNotice.css`
  - `src/components/FeedbackIslandNotice.test.tsx`
  - `docs/handoffs/feat-mobile-feedback-island-wave4b.contract.md`
  - `docs/handoffs/feat-mobile-feedback-island-wave4b.md`
- **Frozen Props Contract**:
  - `notice: { id: number; tone: 'success' | 'info' | 'warning' | 'error'; message: string } | null`
  - `suppressed: boolean`
  - `placement: 'navbar' | 'search'`
  - `announcement: string`
  - `onVisibleChange: (visible: boolean) => void`
  - `onPresented?: (id: number) => void`
  - `onDismiss: (id: number) => void`
  - `onInteractingChange?: (interacting: boolean) => void`
- **Acceptance Criteria**:
  1. Anchors cleanly inside `navbar-shell` (`placement="navbar"`) with zero document lane shift and measures `--feedback-island-bottom` via border-box `ResizeObserver`; renders in-flow without grabber inside `MobileSearchIsland` (`placement="search"`).
  2. Uses `FEEDBACK_TONES` with `color-mix` tinting (zero Tailwind `var()/opacity` violations), full multi-line text wrapping (`overflow-wrap: anywhere`) with bounded scrollable body, and a `>= 44×44px` close button (`aria-label="关闭提示"`).
  3. Routes error announcements to `role="alert" aria-live="assertive"` and non-error tones to `role="status" aria-live="polite"`; invokes `onPresented(id)` at most once per ID.
  4. Supports upward swipe-to-dismiss (`36px` threshold or fast upward flick `<= -0.45px/ms` within `80ms`), smooth exit from drag offset (`--feedback-drag-y`), `pointercancel` / primary-`pointerId` `lostpointercapture` snap-back, and yields to vertical text scrolling when the text body overflows while keeping the grabber handle swipeable.
  5. Pauses/resumes expiry via `onInteractingChange` across mouse hover, focus, and touch press, and respects `prefers-reduced-motion: reduce`.
