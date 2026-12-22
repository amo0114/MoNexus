# Spec Delta

## Purpose

定义独立于售后订单工单的买家 ↔ 商家售前咨询渠道，涵盖登录与无条件强制验证邮箱准入、三态生产开放开关、服务端定店铺与归档商品校验、按连续服务段隔离与所有权 404、先认领再补位接待状态、服务期到期 7 天人工收尾与防绕过、以及店铺停用与店主封禁治理。

## ADDED Requirements

### Requirement: 售前入口可见性与买家准入（登录 + 无条件强制验邮）

系统 SHALL 仅在三态开放开关 `csPreSalesMode` 覆盖该店铺（`all` 或 `pilot` 且 `Merchant.customerServiceAiPilot=true`）、店铺 `status='active'`、店主未封禁、存在逻辑未到期的 `active` 服务期且 `preSalesEnabled=true` 时，于 `/shops/:merchantId` 与可见非归档商品 `/product/:id` 展示「售前咨询」入口（自营与归档商品不展示）。买家建会话与发消息 MUST 免费且满足：① 已登录并过 `requireActiveUser`；② **无条件已完成邮箱验证**（`user.emailVerified != null`，不受 `emailVerificationRequiredForValue=0` 放宽，未验返 `403 EMAIL_VERIFICATION_REQUIRED`，封禁优先）；③ 非管理员、非本店店主且非本店在职客服。

#### Scenario: 全局验邮开关关闭时拦截未验邮买家
- **WHEN** 全局 `emailVerificationRequiredForValue = 0`，已登录但 `emailVerified = null` 的买家调用创建售前或发送售前消息接口
- **THEN** 系统返回 `403 EMAIL_VERIFICATION_REQUIRED`，不创建会话或消息，不触发 AI。

#### Scenario: 未开通、未开放或已逻辑到期店铺禁止新建售前
- **WHEN** 买家向未覆盖开放开关、未开通服务或服务期已自然到期（即便 cron 尚未回填）的店铺发起新建售前请求
- **THEN** 系统返回 `409`，不创建会话。

### Requirement: 服务端定店铺、归档商品校验与独立资源隔离

售前会话 MUST 使用独立模型（`PreSalesConversation`、`PreSalesMessage`），与 `SupportTicket` 彻底隔离：不占平台工单或售后会话上限、不关联订单、无平台介入入口。从商品页发起时，服务端 MUST 复用登录用户商品可见性规则实时校验 `productId` 存在、`status='active'`、`archivedAt=null`、`merchantId != null` 并由服务端派生 `merchantId`；若客户端传了不匹配的 `merchantId` MUST 拒绝。从店铺页发起时实时校验店铺 `active` 未封禁。

#### Scenario: 篡改 productId/merchantId 或对已归档商品发起售前
- **WHEN** 买家提交不匹配的 `merchantId` 与 `productId`，或对 `status='active'` 但 `archivedAt != null` 的已归档商品发起售前
- **THEN** 服务端拒绝创建售前会话（返回 `400` / `404`），防止跨店或对不可售归档商品路由。

#### Scenario: 售前不占用售后或平台工单名额
- **WHEN** 买家已持有 10 个未关闭售后订单会话与 5 个未关闭平台工单
- **THEN** 买家仍可向已开通售前服务的店铺发起售前会话，不受工单上限阻塞。

### Requirement: 所有权 404 隔离、身份变化排除与角色可见性

买家仅可访问 `buyerUserId = req.user.userId` 的售前会话，访问他人会话 MUST 返回 `404`。商家侧经 `resolveMerchantMember` 鉴权，非本店成员返回 `404`；且商家成员列表/详情/写查询 MUST 统一排除 `buyerUserId = member.userId`（即买家咨询后成为本店客服，仍不得以客服身份处理自己发起的售前会话）。买家端人工回复显示「店铺名 · 客服」，AI 回复明确显示「店铺名 · AI 客服」（绝不假装真人）；商家侧可见买家脱敏邮箱与昵称以及实际成员身份。

#### Scenario: 跨用户访问或买家后续成为本店客服
- **WHEN** 非本人/非本店成员访问售前会话，或曾向本店发起售前咨询的用户后来成为本店客服并打开工作台
- **THEN** 非本人/非本店一律返回 `404`；新客服在工作台看不到且无法以商家成员身份操作自己发起的售前会话。

### Requirement: 按连续服务段唯一会话、并发上限串行与幂等频控

售前会话状态显式区分 `open`、`grace`（7 天人工收尾，永久禁 AI）与 `closed`（终态），并绑定连续服务段 `servicePeriodGroupId`。同一买家对同一店铺在同一连续服务段内 MUST 最多 1 个 `open` 会话（`UNIQUE(buyerUserId, merchantId, servicePeriodGroupId) WHERE status='open'`），并发仅留 1 个、其余返 `409` 附已有 `conversationNo`。新建售前 MUST 先按买家 advisory lock 串行化校验全站逻辑有效 `open` 会话上限（排除已逻辑进入 `grace` 的旧服务段会话，上限如 10 个）。创建与发言强制 `Idempotency-Key` + payload hash 校验，V1 售前固定仅支持纯文本渲染与防刷频控，不开放图片或文件附件上传（私有图片留待 V1.5 且永不进模型）。

#### Scenario: 同一买家跨店并发建会话不突破全站上限
- **WHEN** 买家已有 9 个逻辑有效 `open` 售前会话，同时向两家不同已开通店铺并发发起新建售前请求
- **THEN** 按买家 advisory lock 串行校验，最多成功 1 个、另 1 个返回 `409`，全站逻辑 `open` 售前数不超过上限。

#### Scenario: 断线重放售前发言请求
- **WHEN** 买家发送售前消息超时后携带相同 `Idempotency-Key` 与相同正文重放
- **THEN** 系统返回首次结果，不产生重复消息，不触发第二次 AI 任务。

### Requirement: 售前先认领再补位、明确计时转移与失联释放

售前会话状态（`open | grace | closed`）与接待状态（`receptionStatus`: `unclaimed | ai_replied | waiting_human | human_active`）MUST 严格分离。仅逻辑有效 `open` 且 `receptionStatus IN ('unclaimed', 'ai_replied')` 允许 AI 补位（入队检查点 ① 同步核验 Key 可用性与共享 `lib/ai/csCircuitBreaker.ts` 熔断态，闭合 `S4`）。真人点击「认领接待」或发真人公开回复即切 `human_active` 并立使旧 AI 任务失效；真人已公开回复后 MUST 清空 `claimExpiresAt = null`，仅当 `human_active` 下存在尚未回应的买家新消息时才开始/维持 `claimExpiresAt` 倒计时。超失联时限或认领人被移除/退出时 MUST 释放回 `waiting_human` 并通知其他成员，且 MUST NOT 自动交回 AI。

#### Scenario: 真人已回复清空失联倒计时，有未回应新消息超时才释放
- **WHEN** 客服认领并回复买家后超过失联时长且买家未再发问；随后买家发来新消息且客服超时未回应
- **THEN** 买家未再发问期间会话保持 `human_active` 不误报失联；买家新消息未获回应并超时后自动释放回 `waiting_human` 且不触发 AI。

#### Scenario: 真人抢先认领阻止 AI 补位
- **WHEN** 售前消息进入 AI 补位等待或生成阶段，客服点击「认领接待」或发送真人回复
- **THEN** 会话切入 `human_active`，旧 AI 任务立即失效并在返回时丢弃，零 AI 消息、零额度扣减。

### Requirement: 售前多客服认领、公开回复接管守卫与 M1 兼容幂等

严格基于既有 `owner | staff` 保护 `/api/merchant-support/pre-sales/:conversationNo/{claim,messages,release}`：未认领时首次胜出，本人重调 `/claim` 幂等 `200`；他人已认领（`human_active`）时，`staff` 普通调用返 `409 ALREADY_CLAIMED`、传 `takeover:true` 返 `403`，`owner` 默认返 `409`、仅显式 `takeover:true` 原子接管并写系统事件；`/release` 仅限认领人或 `owner`（其余 `staff` 返 `403`）。公开 `/messages` 幂等摘要 MUST 采用 `{ ...legacyPayload, ...(takeover === true ? { takeover: true } : {}) }` 保留售前原规范化排序算法，已成功回复同键重放 MUST NOT 重新接管或覆盖后续认领人。

#### Scenario: 售前多客服认领/回复防静默覆盖、店主显式接管与 M1 兼容重放
- **WHEN** 员工 S1 已认领售前会话（`human_active`）：① 另一员工 S2 调用 `/claim` 或公开 `/messages`（不传 `takeover` 或传 `takeover: true`）或调用 `/release`；② 店主先不传 `takeover` 调用 `/claim`/公开 `/messages`，再传 `takeover: true` 接管；③ M1 已提交普通回复以原 `Idempotency-Key`（缺省或显式 `false`）在他人后续接管后重放，或改传 `takeover: true` 同键重试
- **THEN** ① S2 普通调用返 `409 ALREADY_CLAIMED`、传 `takeover: true` 返 `403 FORBIDDEN`、越权 `/release` 返 `403 FORBIDDEN`；② 店主默认返 `409`、显式 `takeover: true` 成功接管并写入系统事件；③ M1 历史记录与缺省/`false` 同键重放返 `200` 且绝不重新接管或覆盖后续认领人，切换 `takeover: true` 返 `409 IDEMPOTENCY_KEY_REUSED`。

### Requirement: 到期 7 天人工收尾、逻辑实时生效与续费开新会话

无衔接 `scheduled` 的服务期结束时，所属连续服务段 `CustomerServicePeriodGroup` 置 `grace` 并锚定不可延长的 `graceCloseAt = serviceEndedAt + 7 days`（自然到期 `serviceEndedAt = 原 endsAt`；试用归零/吊销取事务 `dbNow`）。在 cron 尚未回填会话行前，所有准入、全站上限、写校验与 AI 判定 MUST 联合服务段与权益实时按逻辑有效状态执行，旧段会话瞬间永久禁 AI。任何买家追问、商家回复或续费均 MUST NOT 延长旧段 `graceCloseAt`；超期写接口实时返 `409` 拦截并由 cron 关闭（`service_grace_ended`）。续费在全新服务段生效，同买家可立即另开新 `open` 会话；已关闭会话不可重开。

#### Scenario: 收尾第 6 天续费后同买家开启新会话，旧会话第 7 天准时关闭
- **WHEN** 店铺自然到期进入 7 天收尾第 6 天时店主续费，已有旧 `grace` 会话的买家再次发起售前；且第 7 天一到（cron 尚未跑完）有人向旧会话发言
- **THEN** 买家成功在新服务段创建全新 `open` 会话不与旧会话冲突；旧会话过 `endsAt + 7d` 后写接口实时返 `409` 拦截并由 cron 关闭。

### Requirement: 店铺停用、解停与店主封禁对售前会话的影响

每次售前建单（事务内按 `20261008 → 20260727` 对买家与店主 uid 去重升序取共享锁后重读双方封禁态）、发言请求及 AI 三检查点 MUST 实时核验店铺与店主治理态，且停用/封禁期间服务期 `endsAt` **不自动顺延**：
1. **店铺停用（`suspended`）**：立即禁开新售前、立停 AI；存量未关闭售前在适用截止时间（当前服务期 `endsAt` 或已进入收尾时的 `effectiveGraceCloseAt`；若停用期间自然到期则按原 `endsAt` 进入 7 天收尾）前允许成员人工回复。解停（`restore`）且未到期时店主可手动重开。
2. **店主封禁（`isAccountBanned`）**：全部成员读写返 `403`、立停 AI、买家禁向被封禁店铺售前继续发言（返 `409`，历史只读）。误封解封由管理裁量补偿或退款。

#### Scenario: 店铺停用与解停期间的售前边界
- **WHEN** 付费期中的店铺被管理员置为 `suspended`（未到期），随后又被 `restore`
- **THEN** 停用期间禁开新售前且 AI 暂停，成员可人工回复存量售前至适用截止时间；解停后服务期未顺延但未到期时店主可恢复开启服务。

#### Scenario: 店主被封禁后的售前全面阻断
- **WHEN** 店主账号被封禁
- **THEN** 全部商家成员访问售前返 `403`，在途 AI 任务丢弃不扣额度，买家无法继续发新消息。

### Requirement: 同店多商品售前上下文切换卡片

同买家在已有开放售前会话的店铺内从另一上架非归档商品咨询时，前端 MUST 展示「发送此商品」切换卡，调 `POST /api/pre-sales/:conversationNo/context-product`（`Idempotency-Key` 与普通售前发言共用槽位 `0.5` `(buyerUserId, requestKey)` 排他锁防跨表并发竞争）。建单冻结 `initialProductId` 且逐消息存 `contextProductIdSnapshot`；获锁先查 `PreSalesContextSwitchReceipt` 与 `PreSalesMessage` 重放/冲突（含 `unchanged` 回执，异参/跨操作返 `409`），再验逻辑 `open` 并经 `visibility.ts` 验 `status='active' AND archivedAt IS NULL` 且属本店（跨店 `404`、下架或归档 `409`），实际切换更新 `sourceProductId`、递增代次、写 `product_card` 并作废旧品 AI 任务。

#### Scenario: 同店商品切换、无操作并发跨表互斥与下架商品拦截
- **WHEN** 买家由商品 A 建开放售前后切至 B；另先 `K→B(unchanged)` 再切 `K2→C` 后重放 `K→B`；另跨不同售前会话并发以同键 `K` 一边提交 `unchanged` 切换、一边提交普通发言；或尝试切换至未归档已下架商品
- **THEN** 历史保留 A 快照且作废旧 A 任务；乱序重放不覆盖 C；跨表并发同键严格仅一方成功、另一方返 `409 IDEMPOTENCY_KEY_REUSED`；已下架商品返 `409` 拒绝。

### Requirement: 售前买家一键转人工（禁止自动恢复 AI）

AI 启用中的售前对话窗顶部与 AI 回复气泡下方 MUST 提供「转人工客服」按钮，调用 `POST /api/pre-sales/:conversationNo/handoff`。服务端校验买家所有权（`404`）、无条件验邮、店主未封禁（`409`）与会话未逻辑关闭（已关 `409`）：若已为 `human_active` 严禁踢掉真人、直接幂等返回；若已 `waiting_human` 幂等无重复事件与通知；若为 `unclaimed`/`ai_replied` 则同事务置 `waiting_human`、立使在途 AI 任务 `superseded`（零消息零扣额度）、写 `buyer_requested_human` 系统事件并通知商家。进入 `waiting_human` 后后续追问 MUST NOT 自动恢复 AI。

#### Scenario: 售前 AI 生成期间买家点击转人工并继续追问
- **WHEN** 售前 AI 任务正在生成时买家点击「转人工客服」，随后再连点一次并发送一条追问
- **THEN** 首次点击切 `waiting_human` 并使在途 AI 任务失效（零消息、零扣额度）；重复点击幂等无重复通知；后续追问保持 `waiting_human` 且不再触发 AI。

#### Scenario: 真人已认领时买家点击转人工
- **WHEN** 客服已在 1 秒前认领售前会话（`human_active`），买家在旧画面点击「转人工客服」
- **THEN** 服务端保持 `human_active` 与原认领人不变并幂等返回，不踢掉已接待真人。

### Requirement: 售前前端形态与营业时间展示

商品详情页与店铺页的售前咨询入口在桌面端 SHALL 打开轻量右侧聊天抽屉（含展开全页入口），在移动端 SHALL 进入全屏会话页。售前对话头部展示店铺配置的营业时间说明（`serviceHoursText`）与当前接待状态，V1 MUST NOT 建设客服实时在线心跳绿点。

#### Scenario: 桌面抽屉与移动端全屏进入售前会话
- **WHEN** 买家在桌面端商品详情页点击「联系客服」，另在移动端点击同一入口
- **THEN** 桌面端在当前页打开右侧售前聊天抽屉并展示店铺营业时间与接待状态，移动端导航至全屏售前会话页。
