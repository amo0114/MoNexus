# Wave 1B — 移动端 UI/UX 动效硬伤与渲染性能快修契约

- Owner 于 2026-12-02 批准按三波移动端优化设计推进（选项 B），本任务为 **Wave 1B**（与 Wave 1A 交易/异步状态安全修复严格文件隔离、并行执行）。
- 基线：`origin/develop@dae5cf4c`，分支：`feat/mobile-ux-wave1-quickfixes`，工作树：`/root/projects/worktrees/monexus-mobile-ux-wave1`。
- 允许修改范围：
  - `src/styles/00-tailwind-layers.css`（补齐缺失的 `@keyframes slideUp`）
  - `src/components/admin/AdminNav.tsx`（底部抽屉改用垂直 `sheet-enter` + 单抓手 + `overscroll-contain`）
  - `src/components/catalog/productDetail/mobile/MobileSkuSheet.tsx` 与 `src/components/catalog/product-detail/mobile-bp-extra.css`（去除重复抓手条与阻断共享动效的 `!important`）
  - `src/components/BackToTop.tsx`、`src/components/BackToTop.test.tsx`、`src/components/catalog/product-detail/mobile-sku.css`（外层合成层 `translate3d` 跟随底栏平滑避让、降至 `z-30`、响应 `prefers-reduced-motion`）
  - `src/pages/StorePage.tsx`（移动端内联搜索 `text-base` 16px 防 iOS 缩放、虚拟列表仅在 `[startRow, endRow]` 变化时提交渲染、移除重复 scroll-restore rAF）
  - `src/components/ui/FluidOrb.tsx`（离屏 / 后台 / `prefers-reduced-motion` 下停止 WebGL rAF 空转）
  - 对应单元测试与本契约/交接文档。
- 非目标：不触碰后端 `server/`、CI/Docker、Wave 1A 负责的结账/路由/个人中心/充值/商家文件；本轮仅限本地提交与验证，禁止 `git push` 或操作 PR/`master`。
- 验收标准：Node 22 / npm 10 下 `npm ci`、`npm run lint`（0 errors）、`npm run build`、全量 `npm test`、`npm run test:architecture`、`npm run check:architecture`、`git diff --check` 全部退出 `0`。
