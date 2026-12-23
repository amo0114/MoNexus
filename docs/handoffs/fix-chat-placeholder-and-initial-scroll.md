# Handoff: `fix-chat-placeholder-and-initial-scroll`

- **Spec / 契约**：`docs/handoffs/fix-chat-placeholder-and-initial-scroll.contract.md`
- **审查记录**：
  - Astra Round 1 `REQUEST_CHANGES`（基线 `3b645cb5`，0 P0 / 3 P1 / 3 P2 / 1 P3）→ 修复于 `9f291972`；
  - Astra Round 2 `REQUEST_CHANGES`（基线 `a52e3e7a`，0 P0 / 3 P1 / 1 P2 / 0 P3：R1-02/R1-04/R1-05/R1-07 及 R1-01/R1-06 实现侧关闭，新增 R2-01/R2-02/R2-03/R2-04）→ 修复于 `2191374e`；待 Round 3 复审
- **写入负责人**：`gemini-4-neon`（2026-12-23）
- **分支 / worktree**：`fix/chat-placeholder-and-initial-scroll` / `/root/projects/worktrees/fix-chat-placeholder-and-initial-scroll`
- **Base**：`origin/develop@71b1291fedb817746dd317900415d8ceb4528418`
- **已验证代码 revision**：`2191374efb0b39097626326cbfc6658195837cc6`（本交接提交仅更新本文件，工作区干净）
- **隔离资源**：无数据库改动；本地 Chromium E2E 使用独立 Vite 端口 `5427`（运行后已清理）

## 已完成（附证据）

1. **移动端单行 placeholder 防折行裁切 + 全站核查**（`3b645cb5`、`9f291972`）：
   - `PreSalesChatPanel.tsx`：移动端空草稿态采用 `'提问（仅支持纯文本）'`（10 字符，320–390px 单行完整显示且符合 spec 要求），同时对 `<textarea>` 与 `::placeholder` 同步施加 `whitespace-nowrap overflow-hidden text-ellipsis placeholder:whitespace-nowrap placeholder:overflow-hidden placeholder:text-ellipsis`（关闭 R1-04），输入文本立即切回 `overflow-y-auto` 恢复正常折行增高；修复骨架态挂载后 `<textarea>` 高度 `useLayoutEffect` 缺 `isInitialLoading` 依赖的问题。
   - 全站核查：`ReplyComposer`（售后 `SupportTicketPage` / 商家售后 `MerchantSupportPage` / 管理端 `AdminSupportPanel` / 申诉 `BanAppealPage`，`min-h-[96px]`）、`MerchantPreSalesSheet`（`min-h-[84px]`，10 字）、`SupportNewPage`（`min-h-[140px]`）、`AgentPanel`（`min-h-20`，10 字）均为多行高度盒，无单行裁切问题。
2. **全站聊天/工单零闪跳初始滚底 + 内外双层滚动让权 + 短列表/横屏真实视口对齐**（`3b645cb5`、`9f291972`、`2191374e`）：
   - `src/hooks/useChatBottomAnchor.ts`（复用于 `SupportTicketPage`、`MerchantPreSalesSheet`、`MerchantSupportPage`、`AdminSupportPanel`、`BanAppealPage`，并导出共享外层对齐与意图识别工具函数供 `PreSalesChatPanel` 复用）：
     - 拆分内层锚定（`wasAtBottomRef`，`2px` 容差与 `/read` 48px 解耦，关闭 R1-01）与外层滚动意图（`outerAnchoredRef` + `reconcileOuterScrollIntent`）：监听外层滚动容器（`window` 或 `SideSheet` 主体）滚动并同步预检，区分程序对齐、`maxBrowserClampDrop` 浏览器钳位与用户主动滚动；任意外层主动上滑立即解除 `outerAnchoredRef`（关闭 R2-01），仅在用户手动滚回使末条消息完全可见或显式调用 `scrollToBottom()` 发送时才重连，滚过消息流到达下方回复框时绝不向上拉回；
     - 将事件监听与 `ResizeObserver` 拆分到仅依赖 `(enabled, scopeKey)` 的持久 `useLayoutEffect`，并用 `WeakMap` 跳过 `.observe()` 首次无尺寸变化回调（关闭 R2-01 观察器重建误对齐）；
     - 保持锚定时，新消息到达与短列表自然增高均重新校验末条消息与外层可视区（扣减固定 `BottomTabBar`、吸顶 `<nav>`、`SideSheet` 裁剪区与 `visualViewport`）的交集，确保 1→2 短工单增高后末条消息完整位于可视区内（关闭 R2-02 及 R1-03 剩余缺口）；
     - 5 处有界内层消息容器已移除 `overscroll-contain`，确保内层触底可顺畅向下传递滚动到外层抽屉/回复框（关闭 R1-06）。
   - `src/components/preSales/PreSalesChatPanel.tsx`：
     - 首帧绘制前 `useLayoutEffect` 同步滚底；render 期只读预提交快照 `pendingHandoffSnapshotRef` 保住同帧未派发 `scroll` 的容器切换历史位置（关闭 R1-02，保持 R6-02 / R7-03）；
     - 在非视口锁定且未双指缩放态（`<500px` 横屏短屏降级如 `568×320` / `667×350` 及 `≥768px` 平板/桌面如 `844×390`）接入共享 `alignOuterViewportToLatest` 与 `reconcileOuterScrollIntent`（关闭 R2-03，同时保留外层主动上滑让权 R2-01，零干扰锁屏竖屏与全部软键盘模式及 R3a/R3b/R4 门禁）；同样拆分持久 `ResizeObserver` 并过滤 `.observe()` 初始回调。
3. **测试与契约补齐**（`9f291972`、`2191374e`）：
   - `src/hooks/useChatBottomAnchor.test.tsx` 新增 R2-01（外层上滑让权、首次 `ResizeObserver` 回调忽略、滚至下方回复框不拉回、显式发送重连）与 R2-02（短文档滚动列表 1→2 增高外层自动跟底）单测；
   - `e2e/paid-customer-service.spec.ts` 新增 R2-03 原生 Chromium `568×320` 与 `844×390` 横屏含切品卡首屏真实几何验收、显式构造外层上滑离屏的 `P2-R2-01` + `R2-01` 独立门禁回归、R2-02 `320×568` 短工单 1→2 增高回归、R2-01 全五端（买家售后、商家售前、商家售后、管理端工单、封禁申诉）真实 `mouse.wheel` 外层让权回归，以及 R2-04 精确触底 + 外层可滚校验 + `expect.poll` 滚轮传递稳定化（连续 5/5 零重试通过）。

## Round 2 发现关闭表

| 编号 | 级别 | 结论 | 修复位置与验证 |
|---|---|---|---|
| R2-01 | P1 | 已修复 | `useChatBottomAnchor.ts` + `PreSalesChatPanel.tsx`（独立追踪 `outerAnchoredRef` 与 `reconcileOuterScrollIntent`，持久 `ResizeObserver` 跳过首次观察回调）；单测 + Chromium 全五端（买家售后、商家售前、商家售后、管理端工单、封禁申诉）及买家售前真实滚轮让权回归通过 |
| R2-02 | P1 | 已修复 | `useChatBottomAnchor.ts`（`pinIfAnchored('anchored')` 在内外均保持锚定时对短列表新增与增高重新校验并对齐外层可视区）；单测 + Chromium `320×568` 1→2 短工单回归通过 |
| R2-03 | P1 | 已修复 | `PreSalesChatPanel.tsx`（非锁定非缩放态接入共享外层可视区最小对齐与让权）；Chromium 原生 `visualViewport` 下 `568×320` 与 `844×390` 含切品卡通过，`P2-R2-01` 改为显式外层上滑构造离屏独立验证 R4 `/read` 门禁通过 |
| R2-04 | P2 | 已修复 | `e2e/paid-customer-service.spec.ts`（校验外层可滚空间、精确内层触底 `dist === 0`、`mouse.wheel` + `expect.poll`）；Chromium 单跑 1/1 + `--repeat-each=4 --retries=0` 4/4 全绿 |

## 待完成

- 完成 Astra Round 3 独立审查直至 `APPROVE`。
- 推送分支、开 `fix/chat-placeholder-and-initial-scroll` → `develop` PR（创建时带 `run-e2e` 标签）、逐项核对 GitHub Actions CI 后停下等 Owner 批准合入 `develop`。

## 已批准的设计决策

- 移动端 placeholder 缩短为 `'提问（仅支持纯文本）'` 并保留空态单行截断兜底，桌面维持原完整提示；售后/商家/管理端/申诉均为多行盒不改文案 — `docs/handoffs/fix-chat-placeholder-and-initial-scroll.contract.md`。
- 所有聊天/工单线程首帧同步滚底，外层最小幅度对齐使最新消息真实可见，内外任意主动上滑即刻让权 — `docs/handoffs/fix-chat-placeholder-and-initial-scroll.contract.md`。

## 验证记录（代码 revision `2191374efb0b39097626326cbfc6658195837cc6`）

| 命令 | 结果（exit code） | revision |
|---|---:|---|
| `git diff --check` | 0 | `2191374e` |
| `npm test -- --run`（全量 318 个前端测试文件，含 `useChatBottomAnchor.test.tsx` 4/4、`PreSalesAndBuyerSync.test.tsx` 69/69、`SupportTicketPage.test.tsx` 9/9） | 0 | `2191374e` |
| `npm run build`（`tsc -b && vite build`） | 0 | `2191374e` |
| `npx eslint --max-warnings 0` 覆盖全部 10 个变动的 `src/` 文件（0 errors / 0 warnings） | 0 | `2191374e` |
| `npm run test:architecture`（23/23）、`npm run check:architecture`、`npm run check:migrations` | 0 | `2191374e` |
| `CI=1 E2E_BASE_URL=http://127.0.0.1:5427 npx playwright test e2e/paid-customer-service.spec.ts -g "mobile full-screen pre-sales chat\|mobile chat composer single-line placeholder" --retries=0 --reporter=list`（2/2，39.8s + 14.1s） | 0 | `2191374e` |
| 同命令单跑第二条用例 `--repeat-each=4 --retries=0`（4/4，17.2s / 13.1s / 15.0s / 13.3s） | 0 | `2191374e` |

## 未运行 / 无法验证

- 物理 iOS Safari / Android WebView 原生软键盘与弹性回弹 — 本地无真机，需合入发版后由 Owner 真机验收（浏览器侧通过原生与模拟 `visualViewport` 验证）。
- 后端测试与全栈数据库 E2E（本次仅改动前端与 route-mocked E2E）、GitHub Actions `CI OK` 与 CodeQL — 待开 PR（带 `run-e2e` 标签）后由 CI 独立执行与核验。

## 下一步

- 发起 Astra Round 3 独立只读审查（对比范围 `71b1291f..HEAD`，增量 `a52e3e7a..HEAD`）。
