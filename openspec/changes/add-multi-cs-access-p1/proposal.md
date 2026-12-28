# Change: 多客服 P1 — 同店共享全文开关、权限收紧、人工认领/释放与 PG 值班状态

## Why

当前商家客服工作台（`/merchant-support`，覆盖售前咨询 `PreSalesConversation` 与订单售后 `SupportTicket channel='merchant'`）以及站内通知模块（`notifications`）仅校验「是否本店成员（`Merchant` 店主或 `MerchantStaff` 在职客服）」及部分回复接口的 `claimedByUserId` 冲突，存在五类高优先级权限与协作缺口：

1. **同店会话默认全员可见全文（违背最小权限原则）**：普通在职客服默认即可读取同店其他客服正在接待或已关闭的售前/售后会话全文与附件，缺乏「严格模式默认 + 店主显式开启同店共享只读」的隐私边界、不可变审计追溯与关闭即刻线性化撤权。
2. **旧 handler 与站内通知权限遗漏**：售前 `close`、售后 `assign`/`resolve`（含附公开消息绕过接待归属）/`close`/`escalate`、售后内部备注 `messages(internal=true)`、双通道 `read`、售后附件下载，以及站内通知中心前后端（铃铛/列表/归档/未读数/已读/SSE 实时推送与前端通知缓存）均缺失会话级权限隔离与撤权清理。
3. **旁观浏览误触发买家侧「商家已读」与代次竞态**：当前双通道 `POST .../read` 未区分「当前合法处理人」与「旁观者」，也缺少服务端强制校验的接待/分派代次（`claimEpoch` / `assignmentEpoch` / `publicReceiptEpoch`），存在旁观推进或旧请求跨失权/重认领/改派回原人推进公开已读的风险。
4. **缺少 PostgreSQL 层手动接待状态与任职期锚点隔离**：缺少人工「开始接待 / 挂起 / 退出」的持久化值班意图模型，也缺少基于任职记录（`MerchantStaff.id`）的离任复聘全链路历史归属隔离（含业务分派与终态接待双锚点）以及释放/改派失权后的安全回读协议。
5. **前端工作台与通知中心既有缺陷**：`MerchantSupportPage.tsx` 与 `MerchantPreSalesSheet.tsx` 存在错误码错配（监听 `CONVERSATION_CLAIMED_BY_OTHER` 而非后端 `ALREADY_CLAIMED`）、单会话 `403` 误清全工作台、`mergeMessagesById` 对空消息保留旧正文，以及 `mergeNotificationFirstPage` 保留已撤权通知的问题。

## What Changes

本变更落地多客服 **P1** 范围（Owner 2026-12-26 定版批准）：

1. **D1 同店共享全文开关（默认严格模式）**：
   - 在 `MerchantCsConfig` 新增 `staffSharedReadEnabled`（默认 `false` 严格模式）、`staffSharedReadUpdatedAt`、`staffSharedReadUpdatedByUserId`。
   - 新增不可变审计表 `MerchantCsPolicyAudit`（结构化白名单 `reasonCode` 无自由文本、`previousClaimantUserId`/`nextClaimantUserId`、NULL 安全 CHECK 约束及 PG 不可变触发器函数 `public.cs_policy_audit_immutable()`）。
   - 新增店主专属策略接口 `GET /api/merchant-support/settings` 与 `PUT /api/merchant-support/settings/shared-read`（关闭开关对任意具备 `history.read` 的未封禁店主立即可用，开启需正常营业；关闭持 `Slot 3.5 EX` 与所有在途详情/增量/附件/已读/写事务线性化串行，推送 `cs.sync` 与通知未读刷新，不改 `authEpoch`）。
2. **无模块循环依赖的中心化权限策略、双任职期锚点与全量入口收紧**：
   - 纯策略层 `server/src/lib/csAccessPolicy.ts`（零 `modules/*` 依赖，严格满足 `AG-05`）收敛双通道可见性、统一 6 步判定序、动作权限矩阵、通知业务方向分类与无重叠 `canEmitPublicReceipt` / `publicReceiptEpoch`。
   - 新增 `PreSalesConversation.lastHandledByUserId` / `lastHandledStaffId` / `claimEpoch` 与 `SupportTicket.lastHandledByUserId` / `lastHandledStaffId` / `claimEpoch` / `assigneeStaffId` / `assignmentEpoch`（双任职期锚点 `assigneeStaffId` + `lastHandledStaffId` 均绑定 `MerchantStaff.id`，从数据结构层彻底阻断迁移前复聘、并发关闭复聘及混合版本旧版离任导致的历史越权）。
   - 全量收紧 `support/*`、`preSales/*` 与 `notifications/service.ts`：包含 `GET` 详情/`?afterMessageId`/附件锁内线性化（附件释放 DB 锁后读对象存储）、`resolve` 非空公开附言与接待归属解耦、`resolved`/`closed` 禁新认领、按通知业务方向区分商家工作台通知与商家发起的平台工单通知（保留 `support.*_requester` 合法通知）、服务端强制非空且精确匹配 `publicReceiptEpoch`、以及通用判别联合失权响应 `accessState: 'redacted_after_action'`（省略 `messages`）。
3. **PG 层人工接待值班状态与零剥夺认领状态机**：
   - 新增 `MerchantCsDutyState` 表（主键 `(merchantId, userId)`，含任职期锚点 `staffId` 绑定 `MerchantStaff.id`，`dutyStatus IN ('active','paused','offline')`，缺省或旧任职期残留行一律等价 `offline`），采用 `Slot 4.5` 事务 advisory lock 覆盖所有认领与自动认领路径。
   - `PUT /api/merchant-support/duty-status` 明确 `releaseActiveClaims: true` 要求 `canWrite` + `dutyStatus === 'offline'` + 必填 `expectedTenureKey`（绑定店铺与当前任职期 `m:<merchantId>:owner | m:<merchantId>:staff:<staffId>`）与必填 `expectedVersion` 双重 CAS，任何成功状态变更、成功释放（含同状态/0 条/缺行首次 `0 -> 1`）、离任及复聘均按统一公式 `nextVersion = (row?.version ?? 0) + 1` 单调推进，彻底阻断缺行复聘与连续复聘下的旧释放请求误释，并按 4 阶段单调锁序批量释放。
   - 迁移拆分为「纯元数据 DDL（`1a`）→ 回填与 `VALIDATE CONSTRAINT`（`1b`）→ 4 条单语句 `CREATE INDEX CONCURRENTLY`（`2–5`）」，**零剥夺**既有认领与合法回复权限，同时严格不将迁移前已离任复聘的旧关闭工单错误绑定至新任职记录。
4. **前端公共组件抽取、撤权清缓存与双端工作台/通知中心改造（移动 + 桌面）**：
   - 抽取 `merchantCsAccess.ts`、`MerchantCsDutyBar.tsx`、`MerchantCsReceptionBar.tsx`、`MerchantCsSharedReadControl.tsx`。
   - 落地工作台 `purgeConversationSheetCache()` 与通知中心权限变更专用失效通路（`notifications.cs_access`，覆盖 `NotificationsPage`、`AnnouncementCenter` 铃铛与顶栏未读数，丢弃已失权客服通知同时保留普通新通知分页合并）。
   - 修复 `ALREADY_CLAIMED` 错码、单会话 `403`、`setSelfState` 比较字段、只读店主 `canManageTeamPolicy` 入口，以及 `useMerchantReadReceiptDwell` 服务端 `publicReceiptEpoch` 强校验与 `ignored` 止循环机制。

## Out of Scope

- **P2（独立后续 PR）**：Redis 在线状态、多端心跳、心跳 TTL 判活、多端租约、店铺客服状态聚合推送。
- **P3（暂缓，不做）**：自动分流、接待容量上限、定向邀请转接（未来邀请 TTL 设计记录为 30 秒，本轮不实施）、智能改派。
- **完整客服组织管理（不做）**：不新增自定义角色、技能组、排班、主管授权管理后台（`canForceTakeover(member)` P1 仅放行 `owner`）。
- **已读规则与 AI 告知 v1.2 红线（不改）**：不修改单向「商家已读」协议、AI 永不产生已读、真实可见 800ms 门槛、2026-12-23 历史不回填、admin kill-switch、`CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION = '1.2'` 及 `AiDisclosureBanner.tsx` 文案与门禁、以及 `privacy` 法律文档版本。
- **独立 P1（售后工单页发送 `aiDisclosureVersion` 前缺 2D 可视区门禁）**：已与 Astra R1–R3 达成一致不顺带纳入多客服 P1，保持独立登记并另立小 `fix/` PR 同时覆盖 `SupportTicketPage.tsx` 与 `SupportNewPage.tsx`（见 `design.md` §7）。
- **基础设施与工作流（不改）**：不修改 `.github/workflows/*`、`Dockerfile*`、`docker-compose*` 或运行时依赖版本。

## AGENTS.md Hard Constraints Touched

| 约束域 | 本变更触及点与合规方案 |
|---|---|
| 模块边界（`AG-05` / 路由挂载 / 前端 API） | 纯权限与通知分类下沉至 `server/src/lib/csAccessPolicy.ts`（零 `modules/*` 依赖），供 `support`、`preSales`、`notifications` 共享；严守无循环依赖；前端统一经 `src/api/client.ts`。 |
| 授权与防枚举（404 vs 403） | 跨店、自买、严格模式隐藏的他人活跃/终态会话一律优先返回 **404**；会话级权限拒绝返回独立 403 细分子码，不与店铺级撤权 `FORBIDDEN` 混淆；业务分派与终态接待双锚定 `MerchantStaff.id`。 |
| 并发与全局锁序 | 严格遵守全局单调锁序 `Slot 0 -> 0.5 -> 1 -> 2 -> 3 -> 3.5 -> 4 -> 4.5 (merchant-cs-duty advisory lock) -> 5 (PreSales id ASC -> SupportTicket id ASC) -> 6 -> 7 -> 8 -> 9`；全部建认领/自动认领路径均持 `Slot 4.5 SH`；详情/增量/附件/`/read` 线性化且附件释锁后再读对象存储。 |
| 幂等与重放安全 | 保留售前/售后回复 `requestHash` 兼容算法；同键同摘要重放绝不重复写入；`PUT /duty-status` 释放强制 `expectedVersion` CAS 且每成功释放必推进版本。 |
| 数据库迁移与便携备份安全 | 拆分强锁元数据 DDL（`1a`）与存量回填+`VALIDATE CONSTRAINT`（`1b`）+ 4 条独立单语句 `CREATE INDEX CONCURRENTLY`（`2–5`）；独立 `MULTI_CS_P1_TARGET_ONLY_PREAMBLE` 清理全部 P1 触发器、三枚函数及 6 条反向 FK，验证 pre-M1 / M1 / pre-P1 / 完整 P1 四类归档恢复。 |
| 时间与前端样式红线 | 服务端时间使用 DB `clock_timestamp()` / UTC；前端严禁 Tailwind `var()` 透明度后缀。 |
| 资金与钱包 | **未触及**。 |

## Capabilities

### New Capabilities
- `multi-cs-access-control`: D1 同店共享全文开关（默认严格模式）、不可变结构化审计、线性化撤权、双通道与通知中心前后端权限过滤、服务端强校验回执代次与旁观已读抑制。
- `multi-cs-duty-and-ownership`: PG 层人工开始接待/挂起/退出值班状态（含 `Slot 4.5`、CAS 版本推进与 4 阶段释放）、售前接待归属与售后业务负责人解耦、`MerchantStaff.id` 双任职期锚点隔离、通用失权安全回读协议及迁移零剥夺认领状态机。

### Impact
- **Database**: `MerchantCsConfig` 新增 3 列；`PreSalesConversation` 新增 `lastHandledByUserId` + `lastHandledStaffId` + `claimEpoch`；`SupportTicket` 新增 `lastHandledByUserId` + `lastHandledStaffId` + `claimEpoch` + `assigneeStaffId` + `assignmentEpoch`；新增 `MerchantCsDutyState` 与 `MerchantCsPolicyAudit`（含 NULL 安全 CHECK 与不可变触发器）。
- **Backend**: `server/prisma/schema.prisma`、6 个迁移、`server/src/lib/httpError.ts`、`server/src/lib/csLocks.ts`、`server/src/lib/csAccessPolicy.ts`、`server/src/modules/support/*`、`server/src/modules/preSales/*`、`server/src/modules/notifications/service.ts`、`server/src/modules/merchantCustomerService/readConfig.ts` & `configService.ts`、`server/src/modules/portable-backups/service.ts`。
- **Frontend**: `src/types/support.ts`、`src/api/merchantSupport.ts`、`src/api/preSales.ts`、`src/hooks/useMerchantReadReceiptDwell.ts`、`src/utils/notificationMerge.ts`、`src/components/NotificationRealtimeBridge.tsx`、`src/pages/NotificationsPage.tsx`、`src/components/AnnouncementCenter.tsx`、`src/components/merchant/merchantCsAccess.ts`、`MerchantCsDutyBar.tsx`、`MerchantCsReceptionBar.tsx`、`MerchantCsSharedReadControl.tsx`、`MerchantPreSalesSheet.tsx`、`src/pages/MerchantSupportPage.tsx`。
