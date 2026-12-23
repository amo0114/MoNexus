# Handoff: `fix-chat-placeholder-and-initial-scroll`

- **Spec / 契约**：`docs/handoffs/fix-chat-placeholder-and-initial-scroll.contract.md`
- **审查记录**：
  - Astra Round 1 `REQUEST_CHANGES`（基线 `3b645cb5`，0 P0 / 3 P1 / 3 P2 / 1 P3）→ 修复于 `9f291972`；
  - Astra Round 2 `REQUEST_CHANGES`（基线 `a52e3e7a`，0 P0 / 3 P1 / 1 P2 / 0 P3）→ 修复于 `2191374e`；
  - Astra Round 3 `REQUEST_CHANGES`（基线 `cfe8ffee`，0 P0 / 3 P1 / 1 P2 / 0 P3：R2-02 原场景与 R2-04 关闭，新增 R3-01/R3-02/R3-03/R3-04）→ 修复于 `ffe35b75`；按 Owner 2026-12-23 20:36 显式指令（「每 PR 复审到 APPROVE、CI 逐项核对；合入 develop 逐 PR 等 Owner 批准」）进入 Round 4 独立复审
- **写入负责人**：`gemini-4-neon`（2026-12-23）
- **分支 / worktree**：`fix/chat-placeholder-and-initial-scroll` / `/root/projects/worktrees/fix-chat-placeholder-and-initial-scroll`
- **Base**：`origin/develop@71b1291fedb817746dd317900415d8ceb4528418`
- **已验证代码 revision**：`ffe35b75f9f67118e32176ca5a452cb01e6e1908`（本交接提交仅更新本文件，工作区干净）
- **隔离资源**：无数据库改动；本地 Chromium E2E 使用独立 Vite 端口 `5429`（运行后已清理）

## 已完成（附证据）

1. **移动端单行 placeholder 防折行裁切 + 全站核查**（`3b645cb5`、`9f291972`）：
   - `PreSalesChatPanel.tsx`：移动端空草稿态采用 `'提问（仅支持纯文本）'`（10 字符，320–390px 单行完整显示且符合 spec 要求），同时对 `<textarea>` 与 `::placeholder` 同步施加 `whitespace-nowrap overflow-hidden text-ellipsis placeholder:whitespace-nowrap placeholder:overflow-hidden placeholder:text-ellipsis`（关闭 R1-04），输入文本立即切回 `overflow-y-auto` 恢复正常折行增高；修复骨架态挂载后 `<textarea>` 高度 `useLayoutEffect` 缺 `isInitialLoading` 依赖的问题。
   - 全站核查：`ReplyComposer`（售后 `SupportTicketPage` / 商家售后 `MerchantSupportPage` / 管理端 `AdminSupportPanel` / 申诉 `BanAppealPage`，`min-h-[96px]`）、`MerchantPreSalesSheet`（`min-h-[84px]`，10 字）、`SupportNewPage`（`min-h-[140px]`）、`AgentPanel`（`min-h-20`，10 字）均为多行高度盒，无单行裁切问题。
2. **全站聊天/工单零闪跳初始滚底 + 内外双层滚动让权 + 短列表/横屏/延迟公告真实视口对齐**（`3b645cb5`、`9f291972`、`2191374e`、`ffe35b75`）：
   - `src/hooks/useChatBottomAnchor.ts`（复用于 `SupportTicketPage`、`MerchantPreSalesSheet`、`MerchantSupportPage`、`AdminSupportPanel`、`BanAppealPage`，并导出共享工具供 `PreSalesChatPanel` 复用）：
     - 独立追踪内层锚定（`wasAtBottomRef`，`2px` 容差与 `/read` 48px 解耦，关闭 R1-01）与外层滚动意图（`outerAnchoredRef` + `reconcileOuterScrollIntent`），任意外层主动上滑立即让权，仅手动滚回可视区或显式发送 `scrollToBottom()` 重连，滚至下方回复框不向上拉回；
     - 精确化浏览器钳位下界 `getExpectedMinScrollTop(prev, currScrollHeight, currClientHeight) = Math.min(prev.scrollTop, max(0, currScrollHeight - currClientHeight), max(0, prev.scrollHeight - currClientHeight))`（关闭 R3-02：列表下方收缩且原位置未超新上限时零误吞 16px 上滑，同时完整兼容旋转时高度先增后窄行的中间钳位）；
     - 持久化 `ResizeObserver` 仅依赖 `(enabled, scopeKey)`，在 `.observe()` 前同步通过统一 `measureObservedBox` 采集基线盒尺寸并补检内层 `scrollHeight/clientHeight` 漂移（既跳过无变化首次回调关闭 R2-01，又精准捕获首次观察前内容增高关闭 R3-04）；同时纳入外层布局流容器（文档滚动观察 `document.body` 与 `#root`、`SideSheet` 观察 `outerEl` 与 `outerEl.firstElementChild`），确保延迟公告等上方元素挂载后保持末条消息可见（关闭 R3-03）。
   - `src/components/preSales/PreSalesChatPanel.tsx`：
     - 首帧绘制前同步滚底；render 期预提交只读快照 `pendingHandoffSnapshotRef` 保住同帧未派发 `scroll` 的容器切换历史位置（关闭 R1-02，保持 R6-02 / R7-03）；
     - 跨 `canAlignOuter`（视口锁定/横竖屏旋转/双指缩放）切换时仅重置 `lastOuterMetricsRef` 重采几何、不再覆盖 `outerAnchoredRef`（关闭 R3-01）；
     - 非锁定非缩放态接入共享 `alignOuterViewportToLatest`、`reconcileOuterScrollIntent`、`getExpectedMinScrollTop`、`measureObservedBox` 及 `document.body` / `#root` 观察（关闭 R2-03 与 R3-03，零干扰锁屏竖屏、全部软键盘模式及 R3a/R3b/R4 门禁）。
3. **测试与契约补齐**（`9f291972`、`2191374e`、`ffe35b75`）：
   - `src/hooks/useChatBottomAnchor.test.tsx` 补齐 R2-01、R2-02、R3-02（下方收缩后 16px 上滑让权）与 R3-04（首次 RO 回调前 +64px 增高即时跟底）单测（共 6/6）；
   - `e2e/paid-customer-service.spec.ts` 补齐 R3-01（`568×320↔320×568`、`844×390↔390×844` 旋转及 `568×320` 1→1.5→1 缩放外层让权）、R3-02（回复框收缩 100px + 真实 `wheel(-16)` + `568→530`）、R3-03（延迟 `/api/announcements` 渲染真实 `AnnouncementBanner` 覆盖 `568×320`/`667×375`/`844×390`）、R3-04（首次提交后即刻文本注入增高）、R2-01 全五端、R2-02 1→2 短工单与 R2-04 确定性滚轮传递回归。

## Round 3 发现关闭表

| 编号 | 级别 | 结论 | 修复位置与验证 |
|---|---|---|---|
| R3-01 | P1 | 已修复 | `PreSalesChatPanel.tsx`（`canAlignOuter` 切换仅重置 `lastOuterMetricsRef`，保留 `outerAnchoredRef`）；Chromium `568×320↔320×568`、`844×390↔390×844` 及 `1→1.5→1` 缩放回归全通过 |
| R3-02 | P1 | 已修复 | `useChatBottomAnchor.ts` + `PreSalesChatPanel.tsx`（精确钳位下界 `getExpectedMinScrollTop` 统一应用于内外层）；单测 + Chromium 回复框收缩 100px 后 `wheel(-16)` 与 `568→530` 回归通过 |
| R3-03 | P1 | 已修复 | `PreSalesChatPanel.tsx` + `useChatBottomAnchor.ts`（外层布局流 `document.body`/`#root` 与 `SideSheet` 内容容器纳入持久 `ResizeObserver`）；Chromium 延迟 `/api/announcements` 在 `568×320`/`667×375`/`844×390` 全通过 |
| R3-04 | P2 | 已修复 | `useChatBottomAnchor.ts` + `PreSalesChatPanel.tsx`（`.observe()` 前同步 `measureObservedBox` 基线采集 + `scrollHeight/clientHeight` 漂移补检）；单测 + Chromium 首次提交后即刻增高回归通过 |

## 待完成

- 完成 Astra Round 4 独立审查直至 `APPROVE`。
- 推送分支、开 `fix/chat-placeholder-and-initial-scroll` → `develop` PR（创建时带 `run-e2e` 标签）、逐项核对 GitHub Actions CI 后停下等 Owner 批准合入 `develop`。

## 已批准的设计决策

- 移动端 placeholder 缩短为 `'提问（仅支持纯文本）'` 并保留空态单行截断兜底，桌面维持原完整提示；售后/商家/管理端/申诉均为多行盒不改文案 — `docs/handoffs/fix-chat-placeholder-and-initial-scroll.contract.md`。
- 所有聊天/工单线程首帧同步滚底，外层最小幅度对齐使最新消息真实可见，内外任意主动上滑即刻让权且跨锁定/缩放保持 — `docs/handoffs/fix-chat-placeholder-and-initial-scroll.contract.md`。

## 验证记录（代码 revision `ffe35b75f9f67118e32176ca5a452cb01e6e1908`）

| 命令 | 结果（exit code） | revision |
|---|---:|---|
| `git diff --check` | 0 | `ffe35b75` |
| `npm test -- --run`（全量 318 个前端测试文件，含 `useChatBottomAnchor.test.tsx` 6/6、`PreSalesAndBuyerSync.test.tsx` 69/69、`SupportTicketPage.test.tsx` 9/9） | 0 | `ffe35b75` |
| `npm run build`（`tsc -b && vite build`） | 0 | `ffe35b75` |
| `npx eslint --max-warnings 0` 覆盖全部 10 个变动的 `src/` 文件（0 errors / 0 warnings） | 0 | `ffe35b75` |
| `npm run test:architecture`（23/23）、`npm run check:architecture`、`npm run check:migrations` | 0 | `ffe35b75` |
| `CI=1 E2E_BASE_URL=http://127.0.0.1:5429 npx playwright test e2e/paid-customer-service.spec.ts -g "mobile full-screen pre-sales chat\|mobile chat composer single-line placeholder" --retries=0 --reporter=list`（2/2，35.0s + 12.5s） | 0 | `ffe35b75` |
| 同命令单跑第二条用例 `--repeat-each=3 --retries=0`（3/3，12.4s / 12.4s / 13.4s） | 0 | `ffe35b75` |

## 未运行 / 无法验证

- 物理 iOS Safari / Android WebView 原生软键盘与弹性回弹 — 本地无真机，需合入发版后由 Owner 真机验收（浏览器侧通过原生与模拟 `visualViewport` 验证）。
- 后端测试与全栈数据库 E2E（本次仅改动前端与 route-mocked E2E）、GitHub Actions `CI OK` 与 CodeQL — 待开 PR（带 `run-e2e` 标签）后由 CI 独立执行与核验。

## 下一步

- 发起 Astra Round 4 独立只读审查（对比范围 `71b1291f..HEAD`，增量 `cfe8ffee..HEAD`）。
