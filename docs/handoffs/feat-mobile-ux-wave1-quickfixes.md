# Handoff: feat-mobile-ux-wave1-quickfixes

- 契约：[feat-mobile-ux-wave1-quickfixes.contract.md](feat-mobile-ux-wave1-quickfixes.contract.md)
- 审查记录：待独立异构审查（Codex `gpt-6.2-sol`）
- 写入负责人：Antigravity（2026-12-02）
- 分支 / worktree：`feat/mobile-ux-wave1-quickfixes` / `/root/projects/worktrees/monexus-mobile-ux-wave1`
- Base：`origin/develop@dae5cf4c`；已验证实现提交：`255b0ac5d635c03fbb03804ee73c497fee52588f`（工作区干净）
- 审查记录：Round 1（`dae5cf4c..753730bc`）由 Codex `gpt-6.2-sol` 检出 1 P1 + 2 P2；全部已于 `255b0ac5` 修复并待 Round 2 复核。
- 隔离资源：纯前端变更，无测试库/容器依赖

## 已完成（附证据）
- 补齐 `src/styles/00-tailwind-layers.css` 缺失的 `@keyframes slideUp`（`translate3d(0, 100%, 0) -> translate3d(0, 0, 0)`，`280ms var(--ease-smooth-out)`），修复全站移动端 `.sheet-enter` 0ms 闪现 — `4be38ac8`
- 修复 `src/components/admin/AdminNav.tsx` 底部抽屉误用横向 `drawer-enter` 问题，改为垂直 `sheet-enter` + 统一顶部抓手条 + `overscroll-contain` — `4be38ac8`
- 移除 `src/components/catalog/productDetail/mobile/MobileSkuSheet.tsx` 重复抓手条，清理 `src/components/catalog/product-detail/mobile-bp-extra.css` 中阻断共享规则的 `!important` 与重复关键帧 — `4be38ac8`
- 重构 `src/components/BackToTop.tsx`：外层固定包装器使用纯合成层 `max-md:-translate-y-[var(--tabbar-h,80px)]` 同步 `BottomTabBar` 300ms 平滑避让、层级降至 `z-30` 低于模态遮罩、支持 `prefers-reduced-motion`，清理 `mobile-sku.css` 无效 `!important` 覆盖并更新 `BackToTop.test.tsx` — `4be38ac8`
- 优化 `src/pages/StorePage.tsx`：移动端页内搜索框升至 `text-base`（16px）防 iOS Safari 聚焦放大；虚拟列表滚屏仅在 `[startRow, endRow]` 变化时触发重渲染；移除 `restore()` 重复调度的冗余 rAF — `4be38ac8`
- 优化 `src/components/ui/FluidOrb.tsx`：首帧绘制静态流体球后，在 `prefers-reduced-motion`、页面切后台（`visibilitychange`）或离屏（`IntersectionObserver`）时停止 WebGL rAF 循环 — `4be38ac8`
- 新增单测：`src/components/ui/FluidOrb.test.tsx`、`src/styles/mobileSheetMotion.test.ts` — `4be38ac8`

## 验证记录
运行环境：Node `v22.23.1` / npm `10.9.8`，全部针对实现提交 `4be38ac8` 执行：

| 命令 | 退出码与结果 | revision |
|---|---|---|
| `npm ci --no-audit --no-fund` | `0`（443 packages） | `4be38ac8` |
| `npm run lint` | `0`（0 errors） | `4be38ac8` |
| `npm run build` | `0`（TS + Vite 构建通过） | `4be38ac8` |
| `npm test` | `0`（255 文件 / 2,049 项通过） | `4be38ac8` |
| `npm run test:architecture` | `0`（22/22 通过） | `4be38ac8` |
| `npm run check:architecture` | `0` | `4be38ac8` |
| `git diff --check` | `0` | `4be38ac8` |

## Round 1 审查修复（`255b0ac5`）
- [P1] 保护 `>=768px` 桌面/平板表现：`AdminNav` 改为 `max-md:sheet-enter md:[animation:slideInRight_0.3s_cubic-bezier(0.16,1,0.3,1)_forwards]` 且抓手仅 `md:hidden`；`BackToTop` 改为全视口统一的合成层 `-translate-y-[var(--tabbar-h,80px)]` 避让，保持 `>=768px` 与 `<768px` 原始坐标（100px / 20px）完全不变。
- [P2] `.sheet-enter` 恢复规格 R1 的 `0.34s var(--ease-standard, cubic-bezier(0.32, 0.72, 0, 1)) both`，仅补齐缺失的 `@keyframes slideUp`。
- [P2] `FluidOrb` 改为读取批量 `IntersectionObserver` 回调的最后一条记录 `entries[entries.length - 1]`，并补充 `[true, false]` 批量离屏单测。
- 验证（`255b0ac5`）：`npm run lint`（0 errors）、`npm run build`、8 个定向测试文件（40/40）、`test:architecture`（22/22）、`check:architecture`、`git diff --check` 全部退出 `0`。

## 未运行 / 无法验证
- 后端集成测试、Playwright 浏览器 E2E、真实 iOS Safari 手感验证及 GitHub Actions `CI OK`（留待 PR 合并门禁与后续 Wave 验证）。

## 下一步
- 由独立异构审查会话（Codex `gpt-6.2-sol`）对固定快照执行只读审查。
