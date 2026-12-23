# Handoff: `fix-chat-placeholder-and-initial-scroll`

- **Spec / 契约**：`docs/handoffs/fix-chat-placeholder-and-initial-scroll.contract.md`
- **审查记录**：Astra Round 1 `REQUEST_CHANGES`（基线 `3b645cb5`，0 P0 / 3 P1 / 3 P2 / 1 P3，全部 7 项已于 `9f291972` 修复）；待 Round 2 复审
- **写入负责人**：`gemini-4-neon`（2026-12-23）
- **分支 / worktree**：`fix/chat-placeholder-and-initial-scroll` / `/root/projects/worktrees/fix-chat-placeholder-and-initial-scroll`
- **Base**：`origin/develop@71b1291fedb817746dd317900415d8ceb4528418`
- **已验证代码 revision**：`9f2919722d2165fad110ba99b9092a04776bca4c`（本交接提交仅更新本文件，工作区干净）
- **隔离资源**：无数据库改动；本地 Chromium E2E 使用独立 Vite 端口 `5419`（运行后已清理）

## 已完成（附证据）

1. **移动端单行 placeholder 防折行裁切 + 全站核查**（`3b645cb5`、`9f291972`）：
   - `PreSalesChatPanel.tsx`：移动端空草稿态采用 `'提问（仅支持纯文本）'`（10 字符，320–390px 单行完整显示且符合 spec 要求），同时对 `<textarea>` 与 `::placeholder` 同步施加 `whitespace-nowrap overflow-hidden text-ellipsis placeholder:whitespace-nowrap placeholder:overflow-hidden placeholder:text-ellipsis`（修复 R1-04 在 Chromium `22px` 大字号下 `text-overflow` 为 `clip` 的问题），输入文本立即切回 `overflow-y-auto` 恢复正常折行增高；修复骨架态挂载后 `<textarea>` 高度 `useLayoutEffect` 缺 `isInitialLoading` 依赖的问题。
   - 全站核查：`ReplyComposer`（售后 `SupportTicketPage` / 商家售后 `MerchantSupportPage` / 管理端 `AdminSupportPanel` / 申诉 `BanAppealPage`，`min-h-[96px]`）、`MerchantPreSalesSheet`（`min-h-[84px]`，10 字）、`SupportNewPage`（`min-h-[140px]`）、`AgentPanel`（`min-h-20`，10 字）均为多行高度盒，无单行裁切问题。
2. **全站聊天/工单零闪跳初始滚底 + 高度变化与键盘保底 + 主动上滑即刻让权**（`3b645cb5`、`9f291972`）：
   - `PreSalesChatPanel.tsx`：首帧绘制前 `useLayoutEffect` 同步滚底；`ResizeObserver` 覆盖滚动容器与消息列表 `<ol>`（加商品卡 `<img>` `onLoad`）；将自动跟随重入容差严格收敛至 `2px` 与 `/read` 的 `48px` 解耦（关闭 R1-01，8/16/36px 主动上滑立即让权且不推进 `/read`）；在 render 阶段预提交前只读捕获旧容器 `pendingHandoffSnapshotRef`（关闭 R1-02，未派发原生异步 `scroll` 时切换键盘容器仍保住历史位置，同时保留 R6-02 / R7-03 延后/分阶段收键盘保底）；按 `maxBrowserClampDrop` 区分横竖屏/容器增高引起的浏览器钳位与用户主动上滑。
   - 新增共享 Hook `src/hooks/useChatBottomAnchor.ts` 接入 `SupportTicketPage`、`MerchantPreSalesSheet`、`MerchantSupportPage`、`AdminSupportPanel`、`BanAppealPage`：内层同步首帧滚底 + 外层滚动容器（`window` 扣固定 `BottomTabBar` 或 `SideSheet` 主体，兼容入场 `translateY` 动画与键盘缩放）最小幅度对齐使最新消息真实落入外视口/抽屉可见区（关闭 R1-03）；移除内层 `overscroll-contain` 恢复向下滚动传递到外层抽屉/回复区（关闭 R1-06）。
3. **测试与契约补齐**（`9f291972`）：
   - 恢复 `R3-02` 浏览器用例的真实前置几何断言（`distFromBottom <= 48`、`sentinel` 位于 `[0, 170]` 且被 sticky 输入区遮挡，关闭 R1-05）；
   - 新增单测 `src/hooks/useChatBottomAnchor.test.tsx`，扩展 `PreSalesAndBuyerSync.test.tsx`、`SupportTicketPage.test.tsx` 及 `e2e/paid-customer-service.spec.ts`（覆盖 `R1-01`–`R1-06`）；
   - 补齐 `docs/handoffs/fix-chat-placeholder-and-initial-scroll.contract.md` 与本交接文件（关闭 R1-07）。

## Round 1 发现关闭表

| 编号 | 级别 | 结论 | 修复位置与验证 |
|---|---|---|---|
| R1-01 | P1 | 已修复 | `PreSalesChatPanel.tsx` + `useChatBottomAnchor.ts`（`2px` 自动跟随容差与 `/read` 48px 解耦）；单测 + Chromium `mouse.wheel(-36)` 与抽屉 `16px` 上滑回归通过 |
| R1-02 | P1 | 已修复 | `PreSalesChatPanel.tsx`（render 期预提交快照 `pendingHandoffSnapshotRef` + `reconcileLiveScrollState`）；Chromium 同帧未派发 `scroll` 切 `190px` 回归与 `R6-02`/`R7-03` 均通过 |
| R1-03 | P1 | 已修复 | `useChatBottomAnchor.ts`（外层容器最小对齐 + `outerEl` `ResizeObserver` + `BottomTabBar`/`visualViewport` 裁剪）；Chromium 售后 `390×844`/`320×568`/`667×375` 与商家抽屉 `667×375`/`390kb` 通过 |
| R1-04 | P2 | 已修复 | `PreSalesChatPanel.tsx` 空态 `<textarea>` 增加 `text-ellipsis`；Chromium `320px` + `22px` 大字号计算值 `textOverflow === 'ellipsis'` 通过 |
| R1-05 | P2 | 已修复 | `e2e/paid-customer-service.spec.ts` 在 `#8` 渲染后构造距底 `40px` 并显式断言三项前置条件再验 `/read` 拦截，通过 |
| R1-06 | P2 | 已修复 | 5 处内层有界消息容器移除 `overscroll-contain`；Chromium 抽屉 `390kb` 下内层滚底继续 `mouse.wheel(0, 400)` 外层 `scrollTop` 正常增长 |
| R1-07 | P3 | 已修复 | 补齐 `docs/handoffs/fix-chat-placeholder-and-initial-scroll.contract.md` 与本文件 |

## 待完成

- 完成 Astra Round 2 独立审查直至 `APPROVE`。
- 推送分支、开 `fix/chat-placeholder-and-initial-scroll` → `develop` PR（创建时带 `run-e2e` 标签）、逐项核对 GitHub Actions CI 后停下等 Owner 批准合入 `develop`。

## 已批准的设计决策

- 移动端 placeholder 缩短为 `'提问（仅支持纯文本）'` 并保留空态单行截断兜底，桌面维持原完整提示；售后/商家/管理端/申诉均为多行盒不改文案 — `docs/handoffs/fix-chat-placeholder-and-initial-scroll.contract.md`。
- 所有聊天/工单线程首帧同步滚底，外层最小幅度对齐使最新消息真实可见，任意主动上滑即刻让权 — `docs/handoffs/fix-chat-placeholder-and-initial-scroll.contract.md`。

## 验证记录（代码 revision `9f2919722d2165fad110ba99b9092a04776bca4c`）

| 命令 | 结果（exit code） | revision |
|---|---:|---|
| `git diff --check` | 0 | `9f291972` |
| `npm test -- --run`（全量 318 个前端测试文件） | 0 | `9f291972` |
| `npm run build`（`tsc -b && vite build`） | 0 | `9f291972` |
| `npm run lint`（0 errors）及变动 8 文件定向 `npx eslint`（0 errors / 0 warnings） | 0 | `9f291972` |
| `npm run test:architecture`（23/23）、`npm run check:architecture`、`npm run check:migrations` | 0 | `9f291972` |
| `CI=1 E2E_BASE_URL=http://127.0.0.1:5419 npx playwright test e2e/paid-customer-service.spec.ts -g "mobile full-screen pre-sales chat\|mobile chat composer single-line placeholder" --retries=0 --reporter=list`（2/2，39.1s + 8.0s） | 0 | `9f291972` |

## 未运行 / 无法验证

- 物理 iOS Safari / Android WebView 原生软键盘与弹性回弹 — 本地无真机，需合入发版后由 Owner 真机验收（浏览器侧通过模拟 `visualViewport` 验证）。
- 后端测试与全栈数据库 E2E（本次仅改动前端与 route-mocked E2E）、GitHub Actions `CI OK` 与 CodeQL — 待开 PR（带 `run-e2e` 标签）后由 CI 独立执行与核验。

## 下一步

- 发起 Astra Round 2 独立只读审查（对比范围 `71b1291f..HEAD`，增量 `3b645cb5..HEAD`）。
