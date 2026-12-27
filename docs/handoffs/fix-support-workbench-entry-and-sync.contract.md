# Task Contract: fix-support-workbench-entry-and-sync

- **Task ID**: `fix-support-workbench-entry-and-sync`
- **Owner 批准来源与日期**: 2026-12-27 Owner 验收整改指令（基于生产 release #526 / `master@da785fc4`；独立 PR base `develop`，带 `run-e2e` 标签；授权 Astra `gpt-6.3-astra` `reasoningEffort: high` + `serviceTier: priority` 方案/代码复审并迭代修复至 `APPROVE` + CI 逐项全绿后停等 Owner 批准合入 `develop`；不自行合入/发版/部署；撞 limit 只报告停下，不换渠道）。
- **基线**: `origin/develop@704154a2eeb4fda523698a011d6a2de342add776`
- **工作分支 / Worktree**: `fix/support-workbench-entry-and-sync` / `/root/projects/worktrees/fix-support-workbench-entry-and-sync`
- **方案审查修订**: 已完成 R1→R4 全部 10 项 Finding 收口（R2 闭环 P0-01/P1-02/P1-04/P1-06/P2-01；R3 闭环 P1-01/P1-05；R4 闭环 P0-02 `release` 409、P1-03 业务提交序号与回执起始序号分离、P2-02 移动端售前致命错误返回文案）。

## 目标

一单修齐多客服 P1+P2 上线后真机验收暴露的三类问题：

1. **入口误导与全站核查**：
   - 商家（在营店主、停用可读店主）及在职客服在全站导航与卡片（桌面顶栏、移动端抽屉、头像悬浮卡、个人中心商家卡、商家中心导航、付费客服页、商家申请页、邀请加入页）均可一键直达「商家接待台」(`/merchant-support`)，附实时待人工/未读角标；`pending`/`rejected` 且无在职客服身份的申请者、普通买家、管理员与封禁账号均不展示「商家接待台」（同步收口 `MerchantShell` 的 `conversations` 权限门禁）。
   - 买家视角 `/support` 入口、返回链接与无障碍名称全站统一改为「我的咨询」/「返回我的咨询」/「全部我的咨询」/「我的咨询列表」/「我的咨询工作台空状态」/「我的咨询频道」/「搜索我的咨询」（包含 `PreSalesChatPanel.tsx:2683` 移动端致命错误页返回链接，保留 `/support?tab=pre-sales` 与 `forceReplace`；商家接待台返回文案统一为「返回商家接待台」），保留全部既有安全返回目标、URL 参数、历史栈与草稿保护。
   - 抽取共享组件 `src/components/support/SupportEntryLinks.tsx` 承载统一权限判定（`hasMerchantSupportEntry`）、文案、路由、角标与无障碍属性。
2. **商家接待台全屏工作台、默认频道自动定位与跨频道待人工强提醒**：
   - 废除聊天 `SideSheet` 侧边抽屉，改为全屏响应式三栏工作台：左会话列表、中聊天区、右订单/商品上下文栏；`>=1280px` 三栏、`1024–1279px` 二栏 + 可折叠右栏抽屉、`<1024px` 单栏列表/聊天钻取 + 可折叠上下文抽屉；完整覆盖 **7 个视口**（`360×800`、`375×812`、`390×844`、`768×1024`、`1024×768`、`1280×800`、`1440×900`）零横向溢出；4 主题（`light`、`dark`、`soft`、`ink`）WCAG AA `>= 4.5:1`。
   - `/merchant-support` 已核实店主使用 `MerchantShell navPresentation="drawer"`（单导航注册者、无固定 240px 侧栏占宽、`PanelShell` 切为全高列布局），保持灵动岛入口、403 撤权立卸载与跨路由焦点恢复完整闭环。
   - 后端 `GET /api/merchant-support/unread-summary` 在既有线性化事务内向后兼容扩展：`merchantId`、`dutyTenureKey`（由 `buildDutyTenureKey(actor)` 在已验证事务内生成，绑定真实授权主体）、`preSalesWaitingHuman`、`afterSalesWaitingHuman`、`totalWaitingHuman`（全角色统一计入售前逻辑到期，复用与列表一致的 `waiting_human` 谓词）。
   - 商家列表最新消息预览采用**单语句同快照授权 + `LATERAL` 查询**（在单条 SQL 语句 MVCC 快照内同时校验 `canReadFullText` 归属条件与读取最新一条消息），杜绝严格模式下接管/释放/重分派并发越权窗口；`canReadFullText === false`（含 `claimable`）恒返回 `lastMessage: null`。
   - 建立**商家摘要统一请求协调器**（`appStore` 单一入口、基于事件 `dispatchSeq` 区分同事件 Promise 复用与后续事件 trailing、以服务端返回的 `(merchantId, dutyTenureKey)` 标记并校验作用域、维护 `summaryAccessEpoch` 防止旧作用域迟到 403 清除新作用域摘要、工作台 `/self` 更新统一走协调器去重）；保留 `useNavBadgeSync` 中既有 `notifications.cs_access -> refreshNotificationUnread({ force: true })` 职责不变。
   - 建立**父级共享的会话授权与同步控制器**（覆盖列表、详情 GET、操作 POST、个人已读、公开回执与预览覆盖层）：
     - `bulk_release` 同步递增父级 `bulkAuthGenRef` / `bulkAuthGen`，同步作废双频道在途详情与列表请求并立即卸载/清空详情正文、附件 Blob URL、乐观消息与 dwell 计时；
     - 迟到的 `redacted_after_action`、`403 CONVERSATION_CLAIM_REQUIRED`、`404`，以及**仅限双频道 `release` 操作的 `409 STATE_CONFLICT`**（绝不泛化为全局 409 撤权），均按请求发起时的 `(sessionKey, merchantId, dutyTenureKey, targetNo)` 处理：即使用户已切到 B，仍立即清除 A 的列表正文与覆盖层且不误关 B，并对活跃的 A 同步清空详情与重新鉴权；
     - 有效列表响应中若出现 `viewerAccess.canReadFullText === false`，同步清零对应已打开详情的全文/附件/dwell 缓存（不等待下一次详情 GET 成功）。
   - 集中管理 `{channel, thread, view, page}` 原子状态转换：严格单详情互斥；显式 URL 参数优先；裸入口在 `(sessionKey, merchantId, dutyTenureKey)` 作用域内等待该代次摘要落定后按待人工自动定位（仅内存态不写 `?channel=` 到 URL），定位前复核实时 URL 与用户手动操作代次；跨频道存在未认领待人工时常驻角标与强提醒条，支持一键清理旧会话并直达对侧频道 `waiting_human` 第 1 页。
3. **消息即时性与同步（买家侧 + 商家侧全栈闭环）**：
   - **共享降级轮询时钟**：`useCsDegradedPolling` 改为模块级前景共享时钟（末位退订即释放、hidden 即停、visible 恢复仅重启周期定时器不与 `all.visible` 叠发），消除列表与详情相位漂移及发送重启漂移。
   - **补齐实时通知事件矩阵**：在 `EVENT_INVALIDATION_MATRIX` 按接收者角色补齐全部 15 个 `support.*` 与 7 个 `presales.*` 静默失效映射（`toast: { level: null }`），商家发起的平台工单映射至 `cs.buyer`，与 `cs.sync` 收敛于同一失效总线。
   - **仅用于展示的列表预览覆盖层 + 三域独立新鲜度 + 受控列表→详情触发**：
     - **列表 → 详情**：列表仅发布经权限与代次校验的服务端快照；撤权/降权信号优先级高于普通差异同步；详情仅对新差异（`lastMessageId` 增大、活动时间更新或状态/接待变更）触发一次同步，不对持续 `unreadCount > 0` 重复触发。
     - **详情 → 列表（三域独立新鲜度）**：纯展示覆盖层绝不重排 `inboxState.items`、绝不插入缺失行、绝不改动分页游标/未读基线/R1–R25 对账状态；
       1. **消息层 (`messageLayer`)**：按消息 ID 合并，乐观消息优先展示且强制 `readByCounterparty = null`；
       2. **业务状态层 (`businessMetaLayer`：`status` / `receptionStatus` / `claimedBy` / `assignee`)**：普通详情 GET 记 `requestStartSeq`，**被详情合并器权威接受的成功 mutation（如认领/释放/回复/分派/解决/关闭/转人工）在提交确认时分配新 `commitSeq = ++syncSeqRef.current`**，使提交确认前启动的列表 GET（即便 `requestStartSeq` 晚于 mutation 启动但早于 mutation 提交）绝不能覆盖已成功的认领等业务状态；
       3. **回执配置层 (`receiptMetaLayer`：`readByCounterparty`)**：严格使用 `requestStartSeq` 独立裁决（绝不因迟到 mutation 的 `commitSeq` 重新开启已关闭的回执），同消息 ID 下较新的明确 `peerReadReceipt: null` 必压倒旧列表 `true`；
       - 覆盖层仅在全部生效域均被更新的服务端列表快照追平后才过期（且权限降级/撤权无条件立即清空）。
   - **同作用域背景增量请求单飞 + trailing 合并**：为 `SupportTicketPage`、`MerchantAfterSalesPane`、`MerchantPreSalesPane` 引入独立于挂起初始前台 GET 的背景单飞与 trailing 合并（保留 `R5-P2` 行为），不再丢弃在途有效增量响应。
   - **发送本地乐观更新与三路径确认契约**：抽 `src/components/support/optimisticOutgoing.ts` 并明确三条路径：
     1. **被动同步（SSE / 轮询 / 普通详情 GET）**：仅允许在 `status === 'sending'` 期间执行临时视觉折叠防双气泡，绝不确认提交、绝不重置 `Idempotency-Key`、绝不清除待核对意图或吞掉错误；
     2. **本请求 POST 2xx**：权威确认提交、清除乐观条目、重置 `IntentKey`；
     3. **既有主动核对（`PreSalesChatPanel` 的 `reconcilePendingSend`）**：保留其独立确认权（完整遵守 `priorMaxMessageId`、`body`、`contextProductIdSnapshot`、`attemptedDisclosureVersions` 与原幂等键 `K1`；已有 `uncertain` 未知结果的重试再遭 429 时保留 `uncertain` 与 `K1`，绝不按首次明确 4xx 处理）。

## 范围

### 允许修改的路径
- `src/`（导航与入口、共享组件、商家接待台全屏工作台与面板、买家工作台同步、状态 store、实时总线、对比度与单元测试）
- `server/src/modules/support/`、`server/src/modules/preSales/`、`server/src/lib/conversationListSummaries.ts`、`server/src/__tests__/`
- `e2e/`（更新受文案/布局变更影响的既有选择器，新增本簇关键回归 E2E）
- `docs/handoffs/fix-support-workbench-entry-and-sync.contract.md`、`docs/handoffs/fix-support-workbench-entry-and-sync.md`

### 禁止修改（非目标与红线）
- **已读规则**：单向商家已读、AI 永不产生、800ms 2D 真实可见 dwell 门禁（叠加 `modalDepth > 0` 与所有抽屉/确认窗遮挡暂停并在关闭后重计完整 800ms）、`publicReceiptEpoch`、kill-switch 与历史截点。
- **告知条常驻**：`CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION = '1.2'`、告知条文案、2D 可视区门禁与常驻展示。
- **严格模式 / 同店共享只读开关与认领归属**：`claimable` 绝不漏正文（含并发接管与撤权/批量释放/`release` 409 后列表和详情缓存）、`shared_readonly` 旁观不发公开已读、`strictPolicyConfirmGen` / 父级共享授权代次同步清缓存、`redacted_after_action` 跨会话清空、认领/接管/释放/值班双 CAS（`expectedVersion` + `expectedTenureKey`）。
- 不修改数据库迁移与 `prisma/schema.prisma`、不修改 CI workflow / Dockerfile / `docker-compose*.yml`、不升级依赖。

## 验收条件

1. 在营店主、停用可读店主、在职客服在全站导航与相关卡片均可见「商家接待台」(`/merchant-support`) 与一致待处理角标；买家入口、返回文案与无障碍名称（含移动端售前致命错误页）统一为「我的咨询」(`/support`)；无客服任职的 `pending`/`rejected` 申请者、普通买家、管理员、封禁账号均不展示「商家接待台」（含 `MerchantShell`）。
2. `/merchant-support` 在 `>=1280px` 三栏、`1024–1279px` 二栏 + 可折叠右栏抽屉、`<1024px` 单栏列表/聊天 + 抽屉；全部 7 视口零横向溢出、发送框可达、长店名/双角标/抽屉遮挡正常；4 主题 WCAG AA `>= 4.5:1` 通过自动化校验。
3. 默认频道在裸打开时按待人工自动定位（售前有待人工且售后无待人工自动落售前），不覆盖显式 URL 或手动切换，换店/再任职干净重判；跨频道未认领待人工常驻角标与强提醒支持一键跳转。
4. 买家侧与商家侧：共享降级时钟 + 完整通知矩阵 + 单飞 trailing 增量拉取 + 列表→详情即时驱动 + 三域独立新鲜度的展示层预览覆盖 + 乐观发送三路径确认契约；不破坏 R1–R25 买家分页对账、不产生并发越权或撤权残影。
5. 前后端构建、单测、对比度测试、后端集成测试（含并发接管/释放/重分派预览隔离与带 `merchantId`/`dutyTenureKey` 的逻辑到期 `waitingHuman`）、架构检查、关键 E2E、Astra 方案与代码复审 `APPROVE`、GitHub Actions（带 `run-e2e`）全绿 `CI OK`。

## 授权边界

- 已获本次授权：推送功能分支、创建 base=`develop` 且带 `run-e2e` 标签的独立 PR、与 Astra 开展方案/代码复审并迭代修复至 `APPROVE`、跟踪 CI 至逐项全绿。
- 未获授权（严禁执行）：合并 PR 至 `develop`、操作 `master`、发版或部署生产、在撞 limit 时切换模型/渠道。
