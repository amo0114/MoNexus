# Mobile feedback island shell

The Owner reported a second navbar silhouette behind the mobile review vote error on 2026-12-03. Fix the shared mobile navbar feedback rendering locally. The compact navbar should expand as one surface, keep its document lane stable, and return to navigation after dismissal. Preserve swipe dismissal, reduced motion, and full-size controls. Verify the report using the mocked review vote path.

Scope covers the mobile navbar feedback host, its chrome styles and focused browser regression. Search and modal feedback rendering, desktop layout, and review rules are outside the change.

The Owner also reported a gray rectangle inside a mobile Admin product card with the sticky section switcher visible. Limit the shared admin table hover tint to devices with hover and a fine pointer. The sticky offset remains a separate spec decision because the existing mobile polish contract measures against a fixed 77px header lane.

The Owner authorized releasing the two verified fixes on 2026-12-03 in the task conversation (“可以上线”). Use the normal feature PR, release PR, and protected Compose production deployment.
