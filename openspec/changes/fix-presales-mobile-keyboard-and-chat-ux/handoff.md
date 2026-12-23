# Handoff: `fix-presales-mobile-keyboard-and-chat-ux`

- Spec / 契约: `openspec/changes/fix-presales-mobile-keyboard-and-chat-ux/`（`proposal.md`、`design.md`、`specs/presales-mobile-chat-ux/spec.md`、`tasks.md`）
- 审查记录:
  - Round 1（`bc687fcb..db030952`，独立只读 Astra `gpt-6.3-astra` high+priority）：`REQUEST_CHANGES`（0 P0 / 6 P1 / 2 P2 / 1 P3）。
  - Round 2（`bc687fcb..56be958f`，独立只读 Astra `gpt-6.3-astra` high+priority）：`REQUEST_CHANGES`（关闭 4 项，剩余/细化 3 P1 + 4 P2：`R2-01`~`R2-07`）。
  - Round 3（`bc687fcb..059f0f5f`，独立只读 Astra `gpt-6.3-astra` high+priority）：`REQUEST_CHANGES`（关闭 4 项，剩余/新增 2 P1 + 3 P2：`R3-01`~`R3-05`）。
  - Round 4（`bc687fcb..85bd305f`，独立只读 Astra `gpt-6.3-astra` high+priority）：`REQUEST_CHANGES`（Round 3 全部 5 项关闭，新增 Chromium 复现 2 P1：`R4-01`、`R4-02`）。
  - Round 5（`bc687fcb..af56214d`，独立只读 Astra `gpt-6.3-astra` high+priority）：`REQUEST_CHANGES`（Round 4 原始 2 项均关闭，新增 1 P1 + 3 P2：`R5-01`~`R5-04`）。
  - Round 6（`bc687fcb..564fcd0f`，独立只读 Astra `gpt-6.3-astra` high+priority）：`REQUEST_CHANGES`（Round 5 原始 4 项均关闭，新增 1 P1 + 1 P2：`R6-01`、`R6-02`）。
  - Round 7（`bc687fcb..876d1db7`，独立只读 Astra `gpt-6.3-astra` high+priority）：`REQUEST_CHANGES`（Round 6 原始 2 项均关闭，新增 2 P1 + 1 P2：`R7-01`~`R7-03`）。
  - Round 8（`bc687fcb..cc4b3c22`，独立只读 Astra `gpt-6.3-astra` high+priority）：`REQUEST_CHANGES`（Round 7 全部 3 项关闭，0 P0 / 0 P1，仅余 1 P2：`R8-01` 移动售前 E2E 用例冷启动偶发超出默认 30s 超时）。
  - Round 9（`bc687fcb..83f7c439`，独立只读 Astra `gpt-6.3-astra` high+priority）：**`APPROVE`**（0 P0 / 0 P1 / 0 P2；`R8-01` 冷启动默认 CLI 超时零重试 33.5s 实测关闭，零新增 Finding）。
- 写入负责人: Neon 主线程（更新时间 2026-12-23）
- 分支 / worktree: `fix/presales-mobile-keyboard-and-chat-ux` / `/root/projects/worktrees/presales-mobile-keyboard-and-chat-ux`
- Base: `origin/develop@bc687fcbbc66ae375f8654063d6877f15f193180`；Astra `APPROVE` 快照: `83f7c43998c2ee869e548a12be7c985e8a564dbc`（已验证测试/代码 revision `f585c72d`，`src/` 与 `995dc7b2` 完全一致；本文件仅追加 Round 9 `APPROVE` 终态记录，工作区干净）
- 隔离资源: 独立 worktree（未改动主工作区 `/root/projects/MoNexus-new`）；纯前端范围，零后端 API/Prisma/迁移/CI 改动

## 已完成（附证据）

- **OpenSpec 建档与初版实现（`db030952`）**：
  - 严格按 OpenSpec 2.1.0 建档并通过 `openspec validate fix-presales-mobile-keyboard-and-chat-ux --strict --no-interactive`（4/4 artifacts complete）。
  - 四项共享抽象：`useMobileVisualViewport.ts`（`measureMobileVisualViewport` / `useMobileVisualViewportRaw`，区分双指缩放与 Android `resizes-content`）、`AiDisclosureBanner.tsx`（全变体 `《隐私政策》v1.2` `whitespace-nowrap`、删重复「转人工」、紧凑 2–3 行变体）、`chatTimeline.ts`（`Asia/Shanghai` 业务日历 5 分钟合并与跨日强制分隔，不改全局 `formatTime`）、`chatStyles.ts`（共享气泡与分隔样式，零 `var()` 透明度修饰）。
  - 移动端售前键盘顶飞修复、布局压缩与逐条真实发送态（`Layout.tsx`、`20-base.css`、`PreSalesPage.tsx`、`PreSalesChatPanel.tsx`）：仅移动沉浸 `/pre-sales/*` 锁可视区与可恢复 `.presales-immersive-lock`；键盘态压缩顶栏保留接待状态、告知条与「···」菜单；商品条首次完整、键盘真占位自动收起并支持手动收起/恢复且绝不自动切换；纯前端真实发送态（`发送中…` / `已发送` / `待确认·重试核对` / `发送失败`）；输入区减重。
  - 全站同类对话统一（`TicketThread.tsx`、`MerchantPreSalesSheet.tsx`）与全站客服入口稳定渲染（`usePreSalesEntry.ts`、`ProductDetailPage.tsx`、`MobilePurchaseBar.tsx`、`DesktopPurchasePanel.tsx`、`ProductDetailTablet.tsx`、`MerchantSupportModal.tsx`、`PreSalesEntryTrigger.tsx`、`ShopPage.tsx`）；核查 `OrderDetailModal`、`NavbarActions`、`MobileNavDrawer` 均无跳变。
  - 交接欠账回写：`redesign-presales-entry-and-chat/handoff.md` 与 `add-paid-customer-service-v1/handoff.md` 已补齐终态段（不含试点账号/额度等运营事实）。
- **Astra Round 1 全部 9 项审查发现修复（`b7478c24`）**：
  - **`P1-01`（被动同步先于 POST / 核对中重复气泡）**：`LocalOutgoingMessage` 完整记录发送前 `priorMaxMessageId`、`contextProductIdSnapshot` 与 `attemptedDisclosureVersions`，`showLocalOutgoing` 在 `sending` 与 `uncertain` 态统一执行严格渲染去重（保留原 `K1` 与显式 R3b 核对契约）；补齐先同步后返回回归单测。
  - **`P1-02`（旧气泡重试覆盖新草稿）**：`handleSend(overrideBody)` 彻底分离旧消息重试载荷与当前编辑草稿（通过 `draftRef` 仅在草稿仍匹配本次发送正文时清空），确定性 4xx 编辑后显示「重试原文」，未知结果继续复用原 `K1`；补齐两种分支单测。
  - **`P1-03`（会话关闭后迟到失败响应恢复重试）**：在 `commitDetailSnapshot`、`handleSend` 入口、异步结果写回与 `showLocalOutgoing` 渲染层统一检查权威 `closed` 终态，关闭后彻底禁止恢复可重试气泡或再发 POST；补齐关闭与超时交错单测。
  - **`P1-04`（同商品失败后重试泄漏旧 `error` 引发跳变）**：`usePreSalesEntry` 在停用时清理旧态并在重新启用时同步递增 `probeEpoch`（另支持可选 `retryKey`，PDP 接入 `retryNonce`、`ShopPage` 排除 `error` 态），保证重试期间同步回到 `loading` 中性骨架并保留正常水合单次请求去重；补齐单测。
  - **`P1-05`（从页面中部打开售后弹窗未锁定底栏已落定入口）**：`MobilePurchaseBar` 在 `supportModalOpen` 由 `false → true` 时同步冻结先前已落定模式（`support`/`presales`），同时保持首次 `loading` 骨架独立不被冻结；补齐中部触发单测。
  - **`P1-06`（`667×375` 横屏极短键盘 `170–200px` 裁剪输入区）**：新增 `< 280px` 超紧凑横屏键盘态（`isUltraCompactKeyboard`），外层仍贴合 `visualViewport` 防顶飞，面板内启用可恢复滚动并使超紧凑 2 行 `AiDisclosureBanner` 顶部粘性、输入区底部粘性（同步收紧 JS textarea `34–56px` 高度上限）；补充 `667×375` 下 `190px` 与 `170px` 展开商品卡 + 三行输入的浏览器几何与 `aiDisclosureVersion: "1.2"` 上报 E2E。
  - **`P2-01`（桌面/平板入口骨架与正式按钮宽不一致）**：统一 `DesktopPurchasePanel`（`116px × 48px`）、`ProductDetailTablet`（`112px × 44px`）、平板滚动底栏（`96px × 44px`）与 `PreSalesEntryTrigger`（`108px × 40px`）骨架与正式按钮外层槽位尺寸；补充桌面/平板 `getBoundingClientRect()` 零位移（`<= 1px`）E2E。
  - **`P2-02`（主色气泡与小字号操作对比度不足）**：在 `10-tokens.css` / `80-themes.css` 为四套主题定义语义令牌 `--color-chat-mine-bg` / `--color-chat-mine-text` / `--color-chat-action`（实测 light `6.29:1`/`6.01:1`、dark `5.98:1`/`6.12:1`、soft `6.33:1`/`5.19:1`、ink `8.16:1`/`7.12:1`，全部 `>= 4.5:1` AA），移除发送中气泡 `opacity-90`，新增解析真实 CSS 色值的四主题 WCAG AA 对比度单测。
  - **`P3-01`（交接记录绑定精确验证 SHA）**：本文件与下方验证表已绑定实际受测提交，清晰区分部分 E2E、全量前端单测与待 CI 执行项。
- **Astra Round 2 全部 7 项审查发现修复（`9385def1`）**：
  - **`R2-01`（`/pre-sales/new` 首次建单后丢失未发送新草稿）**：`PreSalesChatPanel` 建单成功/核对确认提交时仅当存在未匹配草稿才作为第二参数透传给 `onConversationCreated(created, preservedDraft)`（零参数变化兼容既有单参调用）；`PreSalesPage` 在同 `entrySessionKey` + `preservedDraftConversationNo` 严格校验下通过路由状态携带并在 remount 后恢复 `initialDraft`，跨账号与切会话仍遵守 `P0-15` 立即清空；补页面级 `PreSalesPage.test.tsx` 回归。
  - **`R2-02`（确定性 429 拒绝污染 `localOutgoing` 渲染去重）**：`markLocalUncertain` 直接用权威 `nextPending.attemptedDisclosureVersions` / `matchingPending.attemptedDisclosureVersions` 替换（绝不与 `sending` 阶段被确定性拒绝的版本合并）；在既有 `P1-R4-01` 用例追加气泡与 `presales-local-send-retry` 可见性断言。
  - **`R2-03`（极短键盘切换滚动容器后 `/read` 仍读原 `scrollRef` 且消息列表可收缩溢出）**：超紧凑键盘态消息列表改 `grow shrink-0 basis-auto` 杜绝溢出重叠，`getActiveScrollContainer()` 将 `/read` 滚动判定与监听统一到实际滚动节点 `panelRef`；补 jsdom 170px 外层滚动 `/read` 单测与 `e2e/paid-customer-service.spec.ts` 170px 6 条长消息滚底推进 `/read` 浏览器断言。
  - **`R2-04`（关闭终态守卫吞掉迟到 404/403/401 致命错误）**：`handleSend` `catch` 中优先执行 `evictFatal`，再对非致命异常应用关闭终态守卫；补 404 回归单测。
  - **`R2-05`（已落定 `presales` 在弹窗打开期间进入 `loading` 仍切换为骨架）**：`MobilePurchaseBar` 冻结 `frozenPresalesMeta`，弹窗打开期间遇临时 `loading` 保持 `presales` 外观并禁用点击（绝不调用失效 controller），仅在确定失格（`support`）时释放；补 `MobilePurchaseBar.test.tsx` 回归。
  - **`R2-06`（店铺页「继续售前咨询」按钮宽于骨架）**：`PreSalesEntryTrigger` 按钮与骨架统一为固定 `w-[132px]`（`whitespace-nowrap`），容纳最长 6 字文案零位移；`e2e/mobile-island-quality.spec.ts` 补 `/shops/88` 已有会话 `<= 1px` 宽度断言。
  - **`R2-07`（小字号聊天操作/链接/徽章 AA 对比度补全）**：`PreSalesChatPanel` 失败态「取消」改 `text-[var(--color-text)]`，商品条与商品卡「查看商品」、`前往验证`、快捷提问 hover 与售前/工单/商家 AI 徽章全部接入 `text-[var(--color-chat-action)]`；补组件样式断言。
- **Astra Round 3 全部 5 项审查发现修复（`84b97f9a`）**：
  - **`R3-01`（StrictMode 重放挂载 effect 清空建单后恢复草稿）**：`PreSalesChatPanel` 的会话作用域 effect 改为比较 `mountedDraftScopeRef.current === draftScopeKey`，同一 `(session, conversation)` 作用域下的 StrictMode 挂载重放保留初始草稿，仅在账号或会话确实变化时清零草稿；`PreSalesPage.test.tsx` 对应回归包裹 `<StrictMode>` 验证。
  - **`R3-02`（极短键盘态 sticky 输入区/告知条遮挡底部哨兵时仍提前推进 `/read`）**：为极短键盘态顶部粘性告知条/宽限提示容器（`disclosureWrapRef`）与底部粘性输入区容器（`composerShellRef`）绑定测量 ref，`isThreadBottomActuallyVisible` 在超紧凑模式下从可视区裁除顶部与底部粘性覆盖区域后再判定哨兵交集；`PreSalesAndBuyerSync.test.tsx` 补「哨兵被 sticky 输入区遮挡（距底 40px、`y=156–157` 落于 `y=123–170` 后方）不触发 `/read`，露出至 `y=110–111` 后触发 `/read`」回归。
  - **`R3-03`（已发送草稿通过浏览器后退再次回填）**：`PreSalesPage` 挂载消费 `preservedDraft` 后立即通过 `navigate(pathname + search + hash, { replace: true, state: restState })` 剥离一次性 `preservedDraft` 与 `preservedDraftConversationNo`，保留 `entrySessionKey`/`returnTo`/`returnLabel`；`PreSalesPage.test.tsx` 补发送草稿 B → 离开会话 → 浏览器后退返回输入框仍为空的回归。
  - **`R3-04`（弹窗冻结遗漏首次落定后再探测与同帧开弹窗+探测两条转换）**：`MobilePurchaseBar` 用 `lastRenderedSettled` + `lockedSnapshot` 精确记录上一帧已落定快照（含 `aiEnabled`/`resolvedConvNo`），同时支持：① 初始骨架打开弹窗后首次落定即建立锁、后续临时 `loading` 保持禁用态不退回骨架；② 已落定 `presales AI` 在同一次渲染中同时开弹窗与切入 `loading` 时保留 `AI` 徽章并禁用；③ 空闲已显示骨架后开弹窗保持骨架不回退旧快照；④ 弹窗内确定失去资格降级为 `support` 后推进锁至 `support` 不复活旧 `presales`；`MobilePurchaseBar.test.tsx` 覆盖全部路径。
  - **`R3-05`（`AiDisclosureBanner` 隐私政策链接 `hover:opacity-80` 四主题均低于 AA）**：移除 `hover:opacity-80` 改为 `decoration-1 hover:decoration-2` 保持完整色值；`chatTimeline.test.ts` 新增解析 `rgba(...)` `--color-primary-tint` 并合成到 `--color-surface`/`--color-background` 的四主题对比度单测，`TicketThread.test.tsx` 断言链接不含 `hover:opacity-`。
- **Astra Round 4 全部 2 项审查发现修复（`e7a6ab32`）**：
  - **`R4-01`（极短键盘态滚底后整个顶栏离屏）**：在 `PreSalesChatPanel.tsx` 将移动端紧凑 AppBar 与 AI 告知条/宽限提示合并为统一顶部粘性区域 `presales-sticky-top`（`sticky top-0 z-30`），并将其整体纳入 `isThreadBottomActuallyVisible` 顶部遮挡裁除；同步微调 `ultraCompact` 顶栏/告知条与输入区纵向预算（`min-h-[32px]`、`max-h-[44px]`），确保 `667×375` `170px/190px` 滚底后返回、接待状态、更多菜单、AI 告知条与输入区全部在屏且保留未遮挡消息窗口；`PreSalesAndBuyerSync.test.tsx` 与 `e2e/paid-customer-service.spec.ts` 补齐真实几何与 `/read` 遮挡回归。
  - **`R4-02`（`280px` 及 `300px + safe-top` 键盘高度下 `1500` 字计数被裁剪）**：在 `PreSalesChatPanel.tsx` 通过 `useLayoutEffect` + `ResizeObserver` 实测标准锁定键盘态的面板裁剪（`panel.scrollHeight > panel.clientHeight + 1`）与消息区挤占（`< 28px`），无振荡动态切入可恢复滚动紧凑键盘布局（粘性顶栏+粘性输入区+可滚商品条），仅在键盘关闭或纵向预算明确改善（视口增高 ≥48px、商品条收起、计数行消失或草稿清空）时单调释放；`PreSalesAndBuyerSync.test.tsx` 补动态切换与释放单测，`e2e/paid-customer-service.spec.ts` 补 `320×568`（`279/280/320px`）与 `375×667`（`300px + --safe-top: 20px`）下 `1499/1500` 字零裁剪真实浏览器几何矩阵。
- **Astra Round 5 全部 4 项审查发现修复（`11500422`）**：
  - **`R5-01`（平台公告占用高度后粘性顶栏遮挡发送按钮与菜单截断）**：`Layout.tsx` 在移动售前锁定键盘态将外层固定壳改为 `overflow-y-auto overscroll-contain`、赋予 `<main>` 完整 `h-full` 视口高度并在键盘弹起或系统 Banner 高度增长时同步对齐 `shell.scrollTop = main.offsetTop`（公告保留在顶部、上滑或收起键盘即达）；`PreSalesChatPanel.tsx` 同步增加双粘性区碰撞防线（`stickyCollides` 在 `topH + bottomH > panel.clientHeight - 8` 时自动卸除 `sticky` 杜绝点击拦截）与「···」更多菜单紧凑限高滚动；补 `PreSalesAndBuyerSync.test.tsx` 碰撞单测与 `e2e/paid-customer-service.spec.ts` 真实未读 `important` 平台公告 + `170/190px`（3 行与 1500 字）命中测试、真实点击发送（带 `aiDisclosureVersion: "1.2"`）及更多菜单点击「结束咨询」回归。
  - **`R5-02`（发送成功释放动态紧凑布局后滚错旧容器）**：`PreSalesChatPanel.tsx` 退出超紧凑模式时在 `useLayoutEffect` 同步复位 `panelRef.scrollTop = 0` 并对齐 `scrollRef`，`scrollThreadToBottom` 改为通过实时 `getActiveScrollContainer()` + 双帧同步滚底，确保清空 1,500 字草稿释放布局后新消息与底部哨兵停留在屏；补单元测试与 `280px` / `300px+safe-top` 真实浏览器发送后位置断言。
  - **`R5-03`（R4-02 浏览器矩阵 rAF 竞态跳过展开商品卡）**：`e2e/paid-customer-service.spec.ts` 改为显式等待 `data-keyboard-open="true"` 与 `presales-product-bar-restore` 可见后无条件点击展开，并在 `1499` 与 `1500` 字两处均断言 `presales-switch-product-card` 保持可见。
  - **`R5-04`（跨场景共用 `/read` 收集数组致迟到请求污染）**：`e2e/paid-customer-service.spec.ts` 的 `installFixtureRoutes` 改为按页面创建完全隔离的路由夹具与收集器，并在同页切换场景前经 `about:blank` 卸载旧树清空在途请求后再重置 `/read` 数组；两轮零重试（`--repeat-each=2 --retries=0`）全过。
- **Astra Round 6 全部 2 项审查发现修复（`e4a5faf0`）**：
  - **`R6-01`（极短键盘 1500 字碰撞降级致 AI 告知离屏、发送遗漏 `aiDisclosureVersion`）**：超紧凑键盘态将 `1500 / 2000` 计数内联进输入行（0 额外行高），并压缩超紧凑顶栏/告知条/输入区（合计 `~106px`，加 `20px` 安全区 `~126px`），同时建立三档分级粘性预算 `ultraStickyMode`（`'full'` → `'disclosure-only'` 通过 `contents` 仅卸除 AppBar 粘性而保持 AI 告知条与发送区同屏防 `R3a` 遗漏 → `'none'` <~78px 极端物理兜底）；补 `PreSalesAndBuyerSync.test.tsx` 三档单测与 `e2e/paid-customer-service.spec.ts` `667×375 170px+safe-top:20px`、`667×375 150px`、`568×320 145px` 1500 字滚底真实点击发送携 `aiDisclosureVersion: "1.2"` 回归。
  - **`R6-02`（发送完成超过两帧后收起键盘消息列表跳回顶部）**：`PreSalesChatPanel.tsx` 在滚动与发送时实时追踪 `wasAtBottomRef` 与 `savedScrollRatioRef`，退出/进入超紧凑模式切换滚动容器时同步交接底部位置（同时在用户主动上翻历史时保留历史阅读位置，不误跳底）；补单测与 `320×568 279px` 发送后等待 350ms 收起键盘保底及上翻保顶回归。
- **Astra Round 7 全部 3 项审查发现修复（`995dc7b2`）**：
  - **`R7-01`（三档粘性预算 75–77px 临界高度无限振荡崩溃）**：`PreSalesChatPanel.tsx` 三档超紧凑模式统一告知条测量盒尺寸（固定 `px-2.5 py-0.5 border-b`、`stickyTopRef` 仅在无告知/宽限时带底边），移除 `ultraStickyMode` 的 effect 自依赖并用 `ultraStickyModeStateRef` 守卫杜绝冗余 `setState`；补 `PreSalesAndBuyerSync.test.tsx` 全三档（`70/95/145px`）断言与 `e2e/paid-customer-service.spec.ts` `95→79→78→77→76→75→76→77→78→95px` 双向零 `pageerror` 回归。
  - **`R7-02`（`disclosure-only` 在历史顶部 `scrollTop=0` 时告知条覆盖发送按钮致触摸无效）**：`disclosure-only` 档位通过 flex `order-1/2/3/4` 将粘性告知条置顶于 `y=0`、AppBar 置于正常流 `order-2`（无 z-index）、商品条/消息区 `order-3`、输入区 `order-4 sticky bottom-0 z-20`，消除顶部/中间/底部全部滚动位置的覆盖冲突；`e2e/paid-customer-service.spec.ts` 补 `667×375 vv=95px --safe-top:20px` 顶/中/底三位置中心命中测试与真实 `touchscreen.tap` 发送携 `aiDisclosureVersion: "1.2"` 回归。
  - **`R7-03`（分阶段收起键盘经 `<500px` 短屏降级后留 20px 裁剪差）**：在 `PreSalesChatPanel.tsx` 新增 `useLayoutEffect` 监听 `keyboardOpen` / `isViewportLocked` / `isUltraCompactKeyboard` / `mobileViewport.height`，为原先位于底部的买家（`wasAtBottomRef.current === true`）重新精准贴底并保留主动上翻历史的位置；`e2e/paid-customer-service.spec.ts` 补 `279→330→440→480→490→568`（每档 130ms）分阶段收起键盘精准贴底断言。
- **Astra Round 8 唯一 P2 发现修复（`f585c72d`）**：
  - **`R8-01`（移动售前 E2E 用例在冷启动默认 30s 超时边缘偶发超时）**：在 `e2e/paid-customer-service.spec.ts` 第 2 条用例内设置 `test.setTimeout(90_000)`（与同文件第 1 条用例一致，不改全局 Playwright 配置或 CI）；冷启动默认 CLI 超时零重试实跑通过（21.2s）。

## 待完成

- 推送分支并创建回 `develop` 的 PR（创建时携带 `run-e2e` 标签），逐项核对 GitHub Actions CI（含 CodeQL、全部后端 shard 与全量 E2E、以及任何 skipped 项说明）全绿后停下汇报 Owner 决定合入（不自行合并、不部署）。

## 已批准的设计决策

- Owner 批准三项体验与合规方案全部按 Astra 推荐实施（2026-12-23），并纳入 2026-12-23 13:58 补充缺陷（PDP 冷打开客服入口跳变 + 全站入口同类核查）。
- 明确不做项：告知移入消息流/可关闭/默认折叠/键盘态隐藏、本地缓存绕过 R3a、伪造思考/在线/已读、全站永久锁滚、修改全局 `formatTime`、移除寒暄防滥用规则、后端 `aiReplyState`（二期另立）。

## 风险与阻断（及独立登记的 P1 后续项）

- **另立 P1 后续核查（本 PR 不硬套）**：核查 `src/pages/SupportTicketPage.tsx` 与 `src/pages/SupportNewPage.tsx` 发现售后工单建单/追问在发送 `aiDisclosureVersion` 前尚未实施与售前对等的 2D 可视区可见性门禁（仅靠 `AiDisclosureBanner` 渲染条件提交）；已按范围约束记录为独立 P1 后续核查任务，待另立专项处理。

## 验证记录

以下本地检查均严格以 `set -euo pipefail` 实跑通过（`f585c72d` 相对 `995dc7b2` 仅在 `e2e/paid-customer-service.spec.ts` 增加 1 行 `test.setTimeout(90_000)`，零 `src/` 改动）：

| 命令 | 结果（exit code） | revision |
|---|---|---|
| `OPENSPEC_TELEMETRY=0 openspec validate fix-presales-mobile-keyboard-and-chat-ux --strict --no-interactive` | PASS（exit 0，valid） | `f585c72d` |
| `npm run lint` (`eslint src --max-warnings 65`) | PASS（exit 0，0 errors） | `f585c72d` |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | PASS（exit 0） | `f585c72d` |
| `CI=1 E2E_BASE_URL=http://127.0.0.1:5190 npx playwright test e2e/paid-customer-service.spec.ts -g "mobile full-screen pre-sales chat" --retries=0 --reporter=list`（冷启动默认 CLI 超时） | PASS（exit 0，1/1，21.2s） | `f585c72d` |
| `git diff --check` | PASS（exit 0） | `f585c72d` |
| `npm run build` (`tsc -b && vite build`) | PASS（exit 0，2685 modules；`src/` 零变动） | `995dc7b2` |
| `npm test -- --run`（全量前端 Vitest，含 `tailwindVarOpacity.test.ts`、四主题真实色值+`primary-tint` 合成 AA 对比度及 `R4`~`R7` 单测） | PASS（exit 0，317/317 文件，2,812/2,812 用例；`src/` 零变动） | `995dc7b2` |
| `npx playwright test --config=playwright.mobile-island.config.ts e2e/mobile-island-quality.spec.ts` | PASS（exit 0，19/19 用例；`src/` 零变动） | `995dc7b2` |
| `CI=1 E2E_BASE_URL=http://127.0.0.1:5189 npx playwright test e2e/product-gallery-interactions.spec.ts` | PASS（exit 0，12/12 用例；`src/` 零变动） | `995dc7b2` |

## 未运行 / 无法验证

- `e2e/paid-customer-service.spec.ts` 第 1 条全栈数据库用例（依赖后端与 `monexus_test` 数据库）、其余全栈 E2E 套件及后端 6 个 shard：本 PR 为纯前端变更，零后端/Prisma/迁移改动；创建 PR 时将附带 `run-e2e` 标签交由 GitHub Actions 完整执行并核对 `CI OK`（含 CodeQL）。
- 真实物理 iOS Safari / Android WebView 软键盘实测：已通过 Chromium `visualViewport` 模拟覆盖 460px/80px 与 190px/170px 极短横屏场景，真机回归待发版后验证。

## 终态记录（Astra APPROVE，待 PR CI 全绿后提交 Owner 决裁合入）

- **审查终态**：历经 Astra Round 1–9 独立只读复审，全部发现（含生产真机根因 iOS 键盘顶飞告知条、三档无振荡粘性预算、系统公告共存与命中测试、发送/延迟/分阶段收键盘滚动交接、逐条真实发送态与 R3b 幂等保活、四主题 AA 对比度、PDP 与店铺页冷打开入口零跳变及冷启动 E2E 超时）已全部根因修复并获 **Astra Round 9 `APPROVE`**（0 P0 / 0 P1 / 0 P2，快照 `83f7c439`）。
- **关联欠账回写**：`openspec/changes/redesign-presales-entry-and-chat/handoff.md` 与 `openspec/changes/add-paid-customer-service-v1/handoff.md` 均已同 PR 补齐已合入部署终态段（未包含任何试点账号/额度等运营事实）。
- **独立后续项**：售后工单页（`SupportTicketPage` / `SupportNewPage`）缺少与售前对等的 2D 可视区 AI 告知门禁，按范围约束单列为独立 P1 后续核查任务，本 PR 不硬套。
- **下一步**：推送 `fix/presales-mobile-keyboard-and-chat-ux` 并创建带 `run-e2e` 标签的 PR 至 `develop`，盯守全部 GitHub Actions CI（含 CodeQL 与全量 E2E）通过后汇报 Owner 等待合入决定（不自行合并、不发版、不部署）。
