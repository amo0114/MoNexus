# Capability: multi-cs-access-control

## ADDED Requirements

### Requirement: Same-Shop Shared Read Switch Defaults to Strict Mode with Owner Control and Immutable Audit
系统 MUST 为每个店铺提供同店共享只读开关（`MerchantCsConfig.staffSharedReadEnabled`），默认关闭（严格模式）。仅店主可读写设置；开启需正常营业，关闭对任意具备 `history.read` 的未封禁店主可用（含停用与纯只读店主）。每次真实变更 MUST 在 `Slot 3.5 EX` 下写入不可变审计（`MerchantCsPolicyAudit`，结构化 `reasonCode` 无自由文本，由 `cs_policy_audit_immutable()` 拒改删），推送 `cs.sync` 且不改 `authEpoch`。

#### Scenario: Owner toggles shared read mode with immutable audit and read-only owner can still disable
- **GIVEN** 店铺开启同店共享只读后，店主账号变为仅具 `history.read`（无 `orders.existing.write`）的未封禁状态
- **WHEN** 店主调用 `PUT /api/merchant-support/settings/shared-read` 关闭共享开关，且普通客服尝试改开关或直接执行审计表 `UPDATE`/`DELETE`
- **THEN** 开启与关闭均 MUST 写入结构化 `MerchantCsPolicyAudit` 记录并推送 `cs.sync`；普通客服改开关 MUST 返回 `403`；审计表 `UPDATE`/`DELETE` MUST 被数据库拒绝

### Requirement: Linearizable Revocation Across Detail, Incremental Detail, Attachments, and Frontend Cache Purge
双通道 `GET` 详情、增量详情（`?afterMessageId`）与附件鉴权 MUST 在 `Slot 3 SH -> 3.5 SH -> 4 SH -> 5 SH -> 6 SH` 事务内线性化执行（附件先提交释放 DB 锁再读对象存储）。前端收到失权响应、`404` 或确认共享关闭时，MUST 同步递增访问代次、清空正文缓存并卸载附件释放 Blob URL，禁止对失权响应执行消息并集合并。

#### Scenario: Disabling shared read linearizes with in-flight reads and purges cached bystander messages
- **GIVEN** 共享只读开启，旁观客服 B 已打开同事 A 的会话并加载图片附件
- **WHEN** 店主关闭同店共享开关，同时客服 B 发起并发增量详情、附件请求，或稍后收到迟到的旧详情响应
- **THEN** 关闭事务后的详情、增量详情与附件请求 MUST 立即返回 `404`；前端 MUST 清除已缓存消息并调用 `URL.revokeObjectURL`，迟到响应 MUST NOT 恢复已撤销正文

### Requirement: Unified Strict-Mode Anti-Enumeration Precedence and Read-Only Bystander Enforcement
所有售前与售后接口 MUST 执行统一优先级：跨店、自买及严格模式隐藏的他人活跃或终态会话一律优先返回 `404`（优先于状态、`takeover:true`、`dutyStatus` 与幂等摘要冲突）；同键同摘要精确重放绝不重复写入，失权时返 `404`。共享只读旁观者仅可查看全文与附件，MUST NOT 回复、备注、接管、释放、分派、解决、关闭或升级。平台 `internal` 备注与订单交付卡密独立权限不变。

#### Scenario: Strict-mode hidden conversation returns 404 across all actions without existence oracle
- **GIVEN** 店铺处于严格模式，客服 A 正在接待售前会话 C1，售后工单 T1 已由 A 解决并关闭
- **WHEN** 同店普通客服 B 对 C1 或 T1 调用详情、附件、认领、带 `takeover:true` 的回复、或同键不同摘要的幂等回复
- **THEN** 上述全部请求 MUST 统一返回 `404`，不得通过 `403`/`409` 差异暴露会话存在性或认领状态

### Requirement: Bystander Suppression and Mandatory Server-Verified Public Receipt Epochs
公开已读回执 MUST 保持单向、AI 永不产生、800ms 真实可见、2026-12-23 截断与 kill-switch 不变。推进 `ConversationReceiptState` MUST 同时满足 `canEmitPublicReceipt`、请求体携带非空 `publicReceiptEpoch`（含 `claimEpoch`；负责人路径另含独立 `assignmentEpoch`）且与 `Slot 5 SH` 锁内当前代次精确相等；缺失或过期代次仅推个人游标、返 `publicReceiptMessageId = null` 且买家 0 条同步。前端收到 `ignored` 须停当前代次循环。

#### Scenario: Missing epoch or stale epoch after re-claim or X-to-Z-to-X reassignment never advances receipt
- **GIVEN** 客服 A 在旧标签页发出缺 `publicReceiptEpoch` 的 `/read`；另未认领售后工单由负责人 X 发出旧 `assignmentEpoch` 的 `/read` 期间被改派为 X→Z→X
- **WHEN** 上述两笔滞留 `/read` 请求到达服务端并取得 `Slot 5 SH`
- **THEN** 两笔请求均 MUST 仅更新个人游标、返回 `publicReceiptMessageId = null` 且买家 0 条同步；合法处理人携带最新代次完成连续 800ms 可见性后才可推进公开回执

### Requirement: Strict-Mode Unclaimed Queue Gate, Direction-Aware Notification Filtering, and Frontend Cache Reset
严格模式下可发现但无全文权的普通客服（非店主且非售后有效业务负责人）可在队列看摘要，未认领前请求详情、已读或直接写操作（`/claim` 除外，`/release` 返 `409`）MUST 返 `403 CONVERSATION_CLAIM_REQUIRED`，附件返 `404`。通知中心（列表、归档、未读数、已读、SSE）MUST 仅对商家工作台通知（`*_merchant`）做会话级过滤，保留商家发起的平台工单（`*_requester`）与额度告警；前端收到权限变更须清除失权通知缓存。

#### Scenario: Colleague claim purges bystander notifications while merchant platform ticket notifications remain visible
- **GIVEN** 严格模式下未认领售后工单 T2 生成了发送给客服 B 的 `support.conversation_created_merchant` 通知并已缓存于前端；另店主发起的平台工单 P1 收到 `support.replied_requester` 通知
- **WHEN** 客服 A 认领 T2 后，客服 B 刷新通知页与铃铛，且店主查看 P1 通知
- **THEN** T2 通知 MUST 从客服 B 的后端列表、归档、未读数、SSE 及前端已缓存列表中立即清除（单条已读返 `404`）；店主对 P1 的平台工单通知 MUST 保持完整可见
