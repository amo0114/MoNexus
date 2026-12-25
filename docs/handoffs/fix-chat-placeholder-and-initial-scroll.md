# Handoff: `fix-chat-placeholder-and-initial-scroll`

- **Spec / 契约**：`docs/handoffs/fix-chat-placeholder-and-initial-scroll.contract.md`
- **审查记录**：
  - Astra Round 1 `REQUEST_CHANGES`（基线 `3b645cb5`，0 P0 / 3 P1 / 3 P2 / 1 P3）→ 修复于 `9f291972`；
  - Astra Round 2 `REQUEST_CHANGES`（基线 `a52e3e7a`，0 P0 / 3 P1 / 1 P2 / 0 P3）→ 修复于 `2191374e`；
  - Astra Round 3 `REQUEST_CHANGES`（基线 `cfe8ffee`，0 P0 / 3 P1 / 1 P2 / 0 P3）→ 修复于 `ffe35b75`；
  - Astra Round 4 `REQUEST_CHANGES`（基线 `681331a1`，0 P0 / 2 P1 / 0 P2 / 0 P3：R3-01..R3-04 原始场景全部关闭，新增 R4-01 与 R4-02）→ 修复于 `0cc2e6b2`；按 Owner 2026-12-23 20:36 显式指令（「每 PR 复审到 APPROVE、CI 逐项核对；合入 develop 逐 PR 等 Owner 批准」）进入 Round 5 独立复审
- **写入负责人**：`gemini-4-neon`（2026-12-23）
- **分支 / worktree**：`fix/chat-placeholder-and-initial-scroll` / `/root/projects/worktrees/fix-chat-placeholder-and-initial-scroll`
- **Base**：`origin/develop@71b1291fedb817746dd317900415d8ceb4528418`
- **已验证代码 revision**：`0cc2e6b2f471723c3273d516587d1d9dbd04fb8c`（本交接提交仅更新本文件，工作区干净）
- **隔离资源**：无数据库改动；本地 Chromium E2E 使用独立 Vite 端口 `5431`（运行后已清理）

## 已完成（附证据）

1. **移动端单行 placeholder 防折行裁切 + 全站核查**（`3b645cb5`、`9f291972`）：
   - `PreSalesChatPanel.tsx`：移动端空草稿态采用 `'提问（仅支持纯文本）'`（10 字符，320–390px 单行完整显示且符合 spec 要求），同时对 `<textarea>` 与 `::placeholder` 同步施加 `whitespace-nowrap overflow-hidden text-ellipsis placeholder:whitespace-nowrap placeholder:overflow-hidden placeholder:text-ellipsis`（关闭 R1-04），输入文本立即切回 `overflow-y-auto` 恢复正常折行增高；修复骨架态挂载后 `<textarea>` 高度 `useLayoutEffect` 缺 `isInitialLoading` 依赖的问题。
   - 全站核查：`ReplyComposer`（售后 `SupportTicketPage` / 商家售后 `MerchantSupportPage` / 管理端 `AdminSupportPanel` / 申诉 `BanAppealPage`，`min-h-[96px]`）、`MerchantPreSalesSheet`（`min-h-[84px]`，10 字）、`SupportNewPage`（`min-h-[140px]`）、`AgentPanel`（`min-h-20`，10 字）均为多行高度盒，无单行裁切问题。
2. **全站聊天/工单零闪跳初始滚底 + 内外双层滚动让权 + 短列表/横屏/延迟公告/缩放/旋转稳定性**（`3b645cb5`、`9f291972`、`2191374e`、`ffe35b75`、`0cc2e6b2`）：
   - `src/hooks/useChatBottomAnchor.ts`（复用于 `SupportTicketPage`、`MerchantPreSalesSheet`、`MerchantSupportPage`、`AdminSupportPanel`、`BanAppealPage`，并导出共享工具供 `PreSalesChatPanel` 复用）：
     - 独立追踪内层锚定（`wasAtBottomRef`，`2px` 容差与 `/read` 48px 解耦，关闭 R1-01）与外层滚动意图（`outerAnchoredRef` + `reconcileOuterScrollIntent`），任意外层主动上滑立即让权，仅手动滚回可视区或显式发送 `scrollToBottom()` 重连，滚至下方回复框不向上拉回；
     - 精确化浏览器钳位下界 `getExpectedMinScrollTop(prev, currScrollHeight, currClientHeight)`（关闭 R3-02），并在接管的外层滚动容器（`SideSheet` 主体及文档滚动 `document.documentElement`）挂载期局部设置 `overflow-anchor: none` 并在卸载时恢复原值（关闭 R4-01：避免 `320×568→568×320` 旋转时 Chromium 原生滚动锚定产生假上滑）；
     - 持久化 `ResizeObserver` 仅依赖 `(enabled, scopeKey)`，`.observe()` 前同步 `measureObservedBox` 采集基线并补检内层 `scrollHeight/clientHeight` 漂移（关闭 R2-01 与 R3-04），纳入外层布局流容器（`document.body`/`#root` 及 `SideSheet` 内容容器）捕获延迟公告等上方元素变化（关闭 R3-03）。
   - `src/components/preSales/PreSalesChatPanel.tsx`：
     - 首帧绘制前同步滚底；render 期预提交只读快照 `pendingHandoffSnapshotRef` 保住同帧未派发 `scroll` 的容器切换历史位置（关闭 R1-02，保持 R6-02 / R7-03）；
     - 将外层滚动意图监听（`canTrackOuterScroll = !isViewportLocked`，双指缩放期间仍保持监听，并在挂载期局部设置/清理 `overflow-anchor: none`）与程序对齐权限（`canAlignOuter = !isViewportLocked && !pinchZoomed`，缩放期间暂停自动对齐）分离，仅在 `isViewportLocked` 实际切换时重采外层基线且绝不覆盖 `outerAnchoredRef`（关闭 R3-01 与 R4-02：无论先上滑再缩放还是缩放期间上滑，退出缩放后均保持外层让权）。
3. **测试与契约补齐**（`9f291972`、`2191374e`、`ffe35b75`、`0cc2e6b2`）：
   - `src/hooks/useChatBottomAnchor.test.tsx` 补齐 R2-01、R2-02、R3-02、R3-04 及 R4-01（挂载禁用 `overflowAnchor: 'none'` 与卸载恢复）单测（6/6）；
   - `e2e/paid-customer-service.spec.ts` 补齐 R4-01（原生 `320×568→568×320` 商家售前抽屉无用户滚动旋转保持末条在屏）、R4-02（`568×320` 先缩放 1.5 再滚轮上滑，退出缩放仍保持 `scrollY=0`），并保留全部 R1–R3 回归。

## Round 4 发现关闭表

| 编号 | 级别 | 结论 | 修复位置与验证 |
|---|---|---|---|
| R4-01 | P1 | 已修复 | `useChatBottomAnchor.ts` + `PreSalesChatPanel.tsx`（接管外层局部 `overflow-anchor: none` 并在卸载/退出时恢复）；单测（挂载与卸载恢复）+ Chromium 原生 `320×568→568×320` 商家售前抽屉旋转回归通过 |
| R4-02 | P1 | 已修复 | `PreSalesChatPanel.tsx`（`canTrackOuterScroll = !isViewportLocked` 与 `canAlignOuter` 分离，缩放期间保持外层滚动意图监听且不清空基线）；Chromium `568×320` 先缩放 1.5 再上滑后退出缩放回归通过 |

## 待完成

- 完成 Astra Round 5 独立审查直至 `APPROVE`。
- 推送分支、开 `fix/chat-placeholder-and-initial-scroll` → `develop` PR（创建时带 `run-e2e` 标签）、逐项核对 GitHub Actions CI 后停下等 Owner 批准合入 `develop`。

## 已批准的设计决策

- 移动端 placeholder 缩短为 `'提问（仅支持纯文本）'` 并保留空态单行截断兜底，桌面维持原完整提示；售后/商家/管理端/申诉均为多行盒不改文案 — `docs/handoffs/fix-chat-placeholder-and-initial-scroll.contract.md`。
- 所有聊天/工单线程首帧同步滚底，外层最小幅度对齐使最新消息真实可见，内外任意主动上滑（含旋转/缩放前后与缩放期间）即刻让权 — `docs/handoffs/fix-chat-placeholder-and-initial-scroll.contract.md`。

## 验证记录（代码 revision `0cc2e6b2f471723c3273d516587d1d9dbd04fb8c`）

| 命令 | 结果（exit code） | revision |
|---|---:|---|
| `git diff --check` | 0 | `0cc2e6b2` |
| `npm test -- --run`（全量 318 个前端测试文件，含 `useChatBottomAnchor.test.tsx` 6/6、`PreSalesAndBuyerSync.test.tsx` 69/69、`SupportTicketPage.test.tsx` 9/9） | 0 | `0cc2e6b2` |
| `npm run build`（`tsc -b && vite build`） | 0 | `0cc2e6b2` |
| `npx eslint --max-warnings 0` 覆盖全部 10 个变动的 `src/` 文件（0 errors / 0 warnings） | 0 | `0cc2e6b2` |
| `npm run test:architecture`（23/23）、`npm run check:architecture`、`npm run check:migrations` | 0 | `0cc2e6b2` |
| `CI=1 E2E_BASE_URL=http://127.0.0.1:5431 npx playwright test e2e/paid-customer-service.spec.ts -g "mobile full-screen pre-sales chat\|mobile chat composer single-line placeholder" --retries=0 --reporter=list`（2/2，35.7s + 13.6s） | 0 | `0cc2e6b2` |
| 同命令单跑第二条用例 `--repeat-each=3 --retries=0`（3/3，13.6s / 13.6s / 14.4s） | 0 | `0cc2e6b2` |

## 未运行 / 无法验证

- 物理 iOS Safari / Android WebView 原生软键盘与弹性回弹 — 本地无真机，需合入发版后由 Owner 真机验收（浏览器侧通过原生与模拟 `visualViewport` 验证）。
- 后端测试与全栈数据库 E2E（本次仅改动前端与 route-mocked E2E）、GitHub Actions `CI OK` 与 CodeQL — 待开 PR（带 `run-e2e` 标签）后由 CI 独立执行与核验。

## 下一步

- 发起 Astra Round 5 独立只读审查（对比范围 `71b1291f..HEAD`，增量 `681331a1..HEAD`）。
