# Task Contract: feat-unified-panel-shell-nav

- **Task ID**: `feat-unified-panel-shell-nav`
- **Owner 批准日期与来源**: 2026-12-19（Owner 审阅全站导航一致性审计报告后明确拍板采用「方案 A 一次改齐」，基于合入 M1 PR #493 后的最新 `origin/develop@95f2b404` 独立分支/PR 实施）
- **基线与分支**: `origin/develop@95f2b404` → `feat/unified-panel-shell-nav`（worktree `/root/projects/worktrees/unified-panel-shell-nav`）

## 目标

抽取统一可复用的公共面板导航组件 `PanelNav` 与容器组件 `PanelShell`，彻底消除商家侧横滑标签条与移动端 sticky 重叠标题/内容卡的视觉缺陷，统一管理员后台与商家侧的多面板导航体验，并同步修复全站剩余两处同类 sticky 偏移问题。

## 允许修改范围

- 新增公共导航组件：`src/components/navigation/PanelNav.tsx`、`src/components/navigation/PanelShell.tsx` 及配套单测
- 泛化灵动岛面板切换桥接：`src/stores/appStore.ts`、`src/components/Layout.tsx`、`src/components/layout/NavbarActions.tsx`、`src/utils/routeMatch.ts` 及配套单测
- 迁移管理员后台导航：`src/components/admin/AdminNav.tsx`、`src/pages/AdminPage.tsx`（保持全部既有 `data-testid`、ARIA 语义与行为零变化）
- 改造商家侧统一 Shell 与全部商家页面接入：`src/components/merchant/MerchantShell.tsx`、`src/pages/MerchantDashboardPage.tsx`、`src/pages/MerchantSupportPage.tsx`、`src/pages/SupportNewPage.tsx`、`src/App.tsx`、`src/components/ui/RouteFallback.tsx`
- 修复全站剩余同类 sticky 偏移：`src/components/catalog/productDetail/ProductDetailTablet.tsx`、`src/pages/merchant/ProductCreateWizard.tsx`
- 更新受影响的前端单测与移动端 E2E 选择器（`e2e/mobile-island-merchant-final.spec.ts`、`e2e/mobile-regression.spec.ts`）
- 交接记录：`docs/handoffs/feat-unified-panel-shell-nav.contract.md`、`docs/handoffs/feat-unified-panel-shell-nav.md`

## 明确非目标

- 不改动任何后端代码、数据库迁移、API 契约、CI 工作流或 Docker/部署配置
- 不改动买家侧页内筛选条（方案 B 内容，Owner 已明确选择方案 A）
- 不合并 PR、不部署、不操作 `master`

## 验收条件

1. `src/components/navigation/PanelNav.tsx` + `PanelShell.tsx` 统一承载面包屑 + 「切换面板」底部抽屉选择器、桌面端左侧栏、移动端 `<md` 非 sticky 流内触发条 + 灵动岛快捷切换入口、平板 `md..<desktop>` `sticky top-[var(--navbar-current-h)]` 安全区、active 态与权限过滤回调。
2. `AdminPage` / `AdminNav` 零行为变更迁移，全部既有 `AdminNav.test.tsx`、`AdminPage.*.test.tsx`、`NavbarActions.test.tsx` 与 `admin-grouped-nav` 契约全绿。
3. 商家侧全部页面接入 `MerchantShell`（基于 `PanelShell`）：`/merchant`（含 orders/category-applications）、`/merchant/dashboard`、`/merchant/workbench`（独立 `workbench` active 态）、`/merchant/reviews`、`/merchant/promotions`、`/merchant-support`（仅店主套 Shell，纯客服员工保持简洁工作台）、`/support/new?as=merchant`（商家条件套 Shell）；权限过滤（`operations`/`reviews`/`readOnly` 历史标签）保持不变；彻底移除横滑条与 `<lg` 静态 `--navbar-h` sticky 重叠。
4. `ProductDetailTablet.tsx:345` 改用 `var(--navbar-current-h)`，`ProductCreateWizard.tsx:797` 改用 `lg:top-[calc(var(--navbar-current-h)+1rem)]`。
5. 通过全量前端构建、前端单测、架构守卫检查、多断点真机形态（375px / 390px / 768px / 1280px）真实渲染截图自查，以及固定 Astra review 线独立审查至 `APPROVE` + GitHub Actions `CI OK`。

## 授权边界

- Owner 已于 2026-12-19 明确授权：创建独立分支 `feat/unified-panel-shell-nav` 并提交 PR 到 `develop`，经固定 Astra review 线审至 `APPROVE` 后汇总汇报。
- 禁止自行合并 PR、禁止部署、禁止操作 `master`。
