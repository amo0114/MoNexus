# Design

## Context

参见 [proposal.md](./proposal.md) 的生产根因与批准范围。当前移动端售前沉浸式壳（`Layout.tsx` + `PreSalesPage.tsx` + `PreSalesChatPanel.tsx`）采用文档流 `h-[100dvh] min-h-min` 与消息列表 `min-h-[225px]`，在 iOS Safari 软键盘弹出时因 `100dvh` 不随键盘收缩且 `min-h-min` / `225px` 阻断弹性压缩，导致 `AiDisclosureBanner` 被顶出 `visualViewport`，进而触发 R3a 门禁省略 `aiDisclosureVersion`。

同时，全站存在四类同类对话界面：买家售前聊天（`PreSalesChatPanel`）、买家/管理员/商家售后工单流（`TicketThread`）、商家售前接待台（`MerchantPreSalesSheet`）与售前/售后共享告知条（`AiDisclosureBanner`）。本设计严格控制在 **4 项共享抽象** 内完成一次性根治，零后端/迁移变更。

## Goals / Non-Goals

**Goals:**
- 根治 iOS Safari / Android 移动浏览器软键盘弹起时顶飞顶栏与 `AiDisclosureBanner` 的问题，确保键盘态 `AiDisclosureBanner` 真实可见且 R3a 门禁稳定附带 `aiDisclosureVersion`。
- 完整保留 `R1`（跨账号同步清空）、`R3a`（2D 视口/祖先裁剪可见性门禁）、`R3b`（未知结果原 `Idempotency-Key` 保活与严格核对）、`R4`（移动沉浸壳不破坏系统 Banner 与 2D `/read` 门禁）、双指缩放与横屏短屏降级。
- 落地买家逐条真实发送态、紧凑告知条、商品条键盘态自动收起与手动恢复、输入区减重、买家主色气泡与居中 5 分钟/跨日时间分组。
- 同步核查并统一商家接待台与工单流的时间分组与气泡样式，并显式登记售后页告知门禁缺失为独立 P1 后续核查项。

**Non-Goals:**
- 不改后端 API / Prisma / 迁移 / 寒暄防滥用规则 / `aiReplyState`（二期另立）。
- 不修改全局 `formatTime` / `formatDateTime`。
- 不在本变更强改售后页（`SupportTicketPage` / `SupportNewPage`）的 `aiDisclosureVersion` 提交门禁。

## Decisions

### 1. 底层视口测量抽象（`src/hooks/useMobileVisualViewport.ts`）
- **决策**：在既有 `useMobileVisualViewport.ts` 中抽取纯测量函数 `measureMobileVisualViewport` 与底层 Hook `useMobileVisualViewportRaw(enabled)`，返回 `{ supported, height, offsetTop, offsetLeft, scale, pinchZoomed, bottomOffsetPx, keyboardOpen, layoutHeight }`；既有 `useMobileVisualViewport(enabled)` 保持完全向后兼容的返回结构 `{ keyboardOpen, maxHeightPx, bottomOffsetPx }`，供 `Dialog`/`SideSheet`/`PanelNav` 无痛复用并获得双指缩放防误判保护。
- **关键算法（键盘真占位 vs 双指缩放 vs 浏览器工具栏 vs 横竖屏切换）**：
  - `scale = typeof vv.scale === 'number' && vv.scale > 0 ? vv.scale : 1`，`pinchZoomed = scale > 1.01`。
  - 还原未缩放有效高度 `effectiveHeight = vv.height * scale`，规避双指放大（如 2x 缩放时 `vv.height = 422`、`scale = 2` → `effectiveHeight = 844`）被误判为键盘弹起。
  - 同时支持两类浏览器键盘行为：① `resizes-visual`（iOS Safari / 现代 Chrome）：`layoutDelta = layoutHeight - effectiveHeight`；② `resizes-content`（部分 Android WebView）：按同宽度维护基准高度 `baselineHeight`，仅当当前焦点在可编辑元素（`textarea`/`input`/`contenteditable`）时计算 `baselineDelta = baselineHeight - effectiveHeight`。当宽度变化（旋转屏）时立即重置基准高度。
  - `occludedPx = Math.max(0, Math.round(Math.max(layoutDelta, baselineDelta)))`，`keyboardOpen = !pinchZoomed && occludedPx > 80`（与现有测试与移动端工具栏波动保持明确区分）。
- **备选方案与取舍**：不改 `<meta name="viewport">` 加 `maximum-scale=1`（违反无障碍与「不禁用双指缩放」硬要求）；不使用 `transform: translateY(offsetTop)` 移动 `Layout` 根节点（会创建 `fixed` 包含块破坏内部弹窗/悬浮条定位），改用 `position: fixed; left: 0; right: 0; top: ${offsetTop}px; height: ${height}px`。

### 2. 移动沉浸壳视口锁定与收缩链（`Layout.tsx` + `20-base.css` + `PreSalesPage.tsx` + `PreSalesChatPanel.tsx`）
- **决策**：仅当 `isMobilePreSalesImmersive && !pinchZoomed && (keyboardOpen || !isShortViewport)`（`isShortViewport` 定义为 `!keyboardOpen && effectiveHeight < 500`，使 `667×375` 横屏非键盘态走短屏降级，而 `320×568` 及以上竖屏和全部键盘态走视口锁定）：
  - `Layout` 根节点启用 `fixed inset-x-0 overflow-hidden`，若 `visualViewport` 可用则内联 `top: ${offsetTop}px; height: ${height}px`，不可用时退回 `inset-0 h-[100dvh]`。
  - 通过 `useLayoutEffect` 仅在锁定态向 `html` 与 `body` 挂接 `.presales-immersive-lock`（`overflow: hidden; overscroll-behavior: none`），路由离开、切换至桌面、进入双指缩放、进入短屏或组件卸载时立即移除（零全站永久锁滚，不与 Radix Dialog 内联 `overflow` 冲突）。
  - 全链路弹性收缩：`Layout` `<main>`、`PreSalesPage` 各层包裹与 `PreSalesChatPanel` 根节点在锁定态统一切换 `min-h-min` → `min-h-0`；消息列表在锁定态解除 `min-h-[225px]`（改 `min-h-0` 且仅锁屏态挂 `overscroll-contain`），短屏降级态与双指缩放态继续保留 `min-h-[225px]` 与外滚链（保证横屏 `667×375` 可读性、`P2-R2-01` 外滚 `/read` 门禁与 `P2-R3-01` 2x 缩放平移）；键盘态输入区移除 `var(--safe-bottom)`（键盘位于安全区上方）。
  - 极短横屏键盘可视区（`keyboardOpen && height < 280`，如 `667×375` 横屏弹出软键盘后 `170–200px`）：`Layout` 仍固定贴合 `visualViewport` 防顶飞，`PreSalesChatPanel` 切为可恢复内部滚动（`overflow-y-auto`），`AiDisclosureBanner`（超紧凑 2 行）顶部粘性固定、输入区（收紧最小/最大高）底部粘性固定，确保展开商品卡与多行输入下告知条与输入区均不离屏或被裁剪且 R3a/R4 门禁完整有效。
- **备选方案与取舍**：若无条件在所有高度锁定 `fixed + overflow-hidden`，会导致 `667×375` 非键盘横屏消息区被压到 `<140px` 破坏短屏可读性；引入 `500px` 短屏阈值（仅在非键盘态生效）同时兼顾竖屏防顶飞、键盘态强贴合与横屏短屏降级。

### 3. 共享合规告知条紧凑变体（`AiDisclosureBanner.tsx`）
- **决策**：全站统一为 `《隐私政策》v1.2` 链接添加 `whitespace-nowrap`；精简告知文案删除与顶栏/按钮重复的「可随时转人工客服」句段；`compact` 变体以 `px-2.5 py-1.5 text-[11px] leading-[16px] space-y-0.5` 将总高度压缩至 2–3 行（约 48–64px），完整保留第三方 AI 披露、隐私链接与琥珀色防敏警示，且永不折叠/关闭/移入消息流/键盘态隐藏。

### 4. 移动端顶栏压缩与商品条收起/恢复状态机（`PreSalesChatPanel.tsx`）
- **决策**：
  - AppBar 常态压缩至 `min-h-[52px]`；键盘态进一步压缩为单行 `min-h-[44px]`，隐藏营业时间副标题（仍可通过「···」→「店铺服务说明」查看），保持返回、店名、**接待状态徽章**、必要「转人工」与「···」菜单可见。
  - 商品条/切换商品条使用双标志状态机：`manualCollapsed`（静息态用户手动收起偏好，默认 `false`，切会话/切账号/换候选商品时重置为 `false` 确保首次必完整展示「发送此商品」）与 `expandedInKeyboard`（键盘每次从关到开重置为 `false` 实现自动收起，支持键盘态点击恢复入口手动展开，键盘关闭后恢复 `manualCollapsed`）。收起态展示单行精简恢复条（`data-testid="presales-product-bar-restore"`），绝不自动调用切换商品接口。

### 5. 买家逐条真实发送态与 R3b 状态机融合（`PreSalesChatPanel.tsx`）
- **决策**：引入组件内受账号/会话作用域隔离的 `localOutgoing: LocalOutgoingMessage | null`（`status: 'sending' | 'uncertain' | 'failed'`），严格对齐既有 `pendingUnknownSendRef` 与 `Idempotency-Key`：
  - 发送或核对开始 → `status: 'sending'`（气泡显示 `发送中…`），同时将消息区滚至底部。
  - POST 成功或核对确认 `committed` → 清空 `localOutgoing` 与 `draft`，服务端消息在列表中显示真实 `已发送`（同步将核对 Toast 文案统一为「已发送」，绝不出现「已送达」/「已读」）。
  - 未知结果（网络错误/超时/5xx）或已有 `pendingUnknownSend` 遇到 429/409/核对失败/暂不可用/横幅离屏阻断 → `status: 'uncertain'`（气泡显示 `待确认·重试核对` + 点击触发 `handleSend()` 走原 `K1` 核对链）。若被动 `cs.sync` 已先同步回匹配的服务端消息，渲染层自动抑制重复 `localOutgoing` 气泡（不破坏 `P2-R3-01` 既有显式核对契约）。
  - 确定性非致命 4xx（`nextPending === null`）→ `status: 'failed'`（气泡显示 `发送失败` + 重试与取消入口，保留草稿）。
  - 切账号/切会话/`evictFatal`/会话关闭 → 同步清空 `localOutgoing`（`P0-15`）。
- **状态转移与恢复边界**：不改变任何已有 `R3a`/`R3b` 网络请求顺序、幂等键保活条件或 409 冲突处理路径。

### 6. 聊天时间分组与气泡样式抽象 + 全站核查清单（`chatTimeline.ts` + `chatStyles.ts`）
- **决策**：
  - 新增 `src/components/support/chatTimeline.ts`：基于 `BUSINESS_TIME_ZONE = 'Asia/Shanghai'` 实现 `formatChatDividerTime` 与 `computeChatTimeDividers`（相对上一个已显示分隔条满 5 分钟即分隔，跨越 `Asia/Shanghai` 自然日无论间隔多短强制分隔；同日 `HH:mm`、昨日 `昨天 HH:mm`、同年 `M月D日 HH:mm`、跨年 `YYYY年M月D日 HH:mm`；绝不修改全局 `formatTime`）。
  - 新增 `src/components/support/chatStyles.ts`：定义 `CHAT_BUBBLE_MINE_CLASS`（`bg-[var(--color-chat-mine-bg)] text-[var(--color-chat-mine-text)] border-transparent shadow-xs`）与 `CHAT_ACTION_LINK_CLASS`（`text-[var(--color-chat-action)]`），在 `10-tokens.css`/`80-themes.css` 为 light/dark/soft/ink 四套主题定义品牌主色族语义令牌（实测普通字号对比度均 `>= 4.9:1` AA，发送中态不叠半透明），并定义 `CHAT_BUBBLE_THEIRS_CLASS`、内部备注色阶、居中时间分隔与事件行样式（零 `bg-[var(--x)]/N` 写法）。
  - **全站同类核查与同批落地清单**：

| 页面 / 组件 | 现状问题 | 本批处理 |
|---|---|---|
| `PreSalesChatPanel.tsx`（买家售前） | 买家气泡浅 tint 辨识度弱、每条重复「我 · 完整时间」、无居中时间分组 | 同批接入 `chatTimeline` + `chatStyles`，去视觉「我 ·」留 `sr-only` |
| `TicketThread.tsx`（覆盖 `SupportTicketPage`、`BanAppealPage`、`MerchantSupportPage` 售后抽屉、`AdminSupportPanel`） | 买家/本人气泡浅 tint、买家侧重复「我 · 完整时间」、全部消息重复展示完整时间无分组 | 同批接入 `chatTimeline` + `chatStyles`；买家 `requesterThread` 去视觉「我 ·」留 `sr-only`，商家/管理端多协作场景保留发信人/AI/内部备注标签并移除逐条冗余时间 |
| `MerchantPreSalesSheet.tsx`（商家售前接待台） | 平铺全宽卡片、无左右气泡区分、每条展示完整时间戳无分组 | 同批接入 `chatTimeline` + `chatStyles`（商家人工回复右侧主色、AI 回复浅主色带徽章与引用、买家左侧白卡，保留全部协作发信人与引用元数据） |
| `AiDisclosureBanner.tsx`（售前 + `SupportNewPage` + `SupportTicketPage`） | `《隐私政策》v1.2` 无 `whitespace-nowrap` 易断行、重复「转人工」说明 | 同批全站统一加 `whitespace-nowrap` 并扩展紧凑 2–3 行变体 |
| `SupportTicketPage.tsx` & `SupportNewPage.tsx`（售后 AI 告知门禁） | 提交回复/发起时未执行 `isDisclosureBannerActuallyVisible` 2D 视口可见性门禁 | **另立 P1 后续核查项**，不在本 PR 硬套，记录于 `handoff.md` |

### 7. 商品详情页与全站客服入口稳定渲染（零「售后指引 → 客服 AI」跳变）
- **决策**：
  - 扩展 `usePreSalesEntry` 接受可选 `productId?: number` 并暴露同步派生的 `status: 'idle' | 'loading' | 'ready' | 'error'` 与 `loading: boolean`（`enabled && (merchantId || resolvedProductId)` 且当前 `scope` 未命中结果即为 `loading: true`，切账号/切商品同步回到 `loading`，`enabled: false` 时同步收口为 `idle`/`loading: false`）。
  - `ProductDetailPage` 在 `routeProductId != null` 时即以 `{ productId: routeProductId, product: preSalesProduct, enabled: routeProductId != null && (product == null || product.merchant?.id != null) }` 与 `getPublicProductDetail` **并行**发起唯一一次 `GET /api/pre-sales/entry?productId=<id>`（`targetKey` 在 `product` 到达后保持不变，零重复请求；后端 `preSales/service.ts:170-180` 对不存在/未公开/自营商品统一返回 `{ available: false, reason: 'product_unavailable' }`，完全满足 SEC-05 防枚举要求；平台自营商品在 `product` 返回且 `merchant == null` 后同步置 `enabled: false` 立即渲染「售后指引」）。
  - `MobilePurchaseBar` 区分 `loading` / `presales` / `support` 三态：`loading` 时渲染固定 `48×44px`（`pm-bottom-slot-fixed`）中性骨架（`data-testid="presales-entry-skeleton"`），探活落定后**同步**直出目标按钮（消除原 `useState + useEffect` 引起的 1 帧「售后指引」闪烁），同时完整保留已落定态聚焦/按压/弹窗打开期间的防误触锁定。
  - 桌面端 `DesktopPurchasePanel`、平板端 `ProductDetailTablet` / 滚动底栏、`MerchantSupportModal` 与 `ShopPage`（`ShopListing` 顶层与 `useShopProducts` 并行探活并透传 `controller` 给 `PreSalesEntryTrigger`）同步在 `loading` 态展示等高骨架占位，避免探测落定后突兀顶开布局。
  - 全站其余入口核查结论：`OrderDetailModal`（「联系商家 / 联系平台」由订单数据同步决定）、`NavbarActions` / `MobileNavDrawer`（「客服消息」文案静态固定）均无先错后对跳变，无需改动。

## Risks / Trade-offs

- [iOS Safari 聚焦 `<textarea>` 时可能延迟数帧更新 `visualViewport.offsetTop`] → 同时监听 `visualViewport.resize`、`visualViewport.scroll`、`window.scroll` 与 `orientationchange`，并在 `focusin`/`focusout` 时触发测量调度，通过 rAF 合批保证平滑且无抖动。
- [更紧凑的移动端顶部 Chrome 使短消息场景下内容整体上移，可能影响依赖特定像素高度的既有 E2E 夹具（如 `667×375` `P2-R2-01` 外滚哨兵夹具）] → 实测 Playwright `paid-customer-service.spec.ts` 与 `mobile-island-quality.spec.ts`，若紧凑化令原 2 条短消息完全落入首屏，仅调整该 E2E 测试夹具消息条数以继续验证 `innerOverflow <= 48 && sentinelTop > 375` 的真实外滚门禁，绝不放松门禁断言。
- [键盘态隐藏底部辅助行后，纯人工模式防敏提示在输入瞬间暂隐] → 静息态持续在输入区底部可见（不只放 `placeholder`），AI 模式则由顶部常驻 `AiDisclosureBanner` 在静息态与键盘态全程可见；键盘关闭立即恢复底部短提示。
