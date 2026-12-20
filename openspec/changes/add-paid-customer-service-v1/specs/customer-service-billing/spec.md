# Spec Delta

## Purpose

定义按店铺（`merchantId`）提供的付费售前与售后客服服务商业化账本，涵盖套餐配置、生产开放资格校验、单店一次性免费试用、通用积分主动购买与独立购买单、连续服务段与续费生命周期、有效 AI 回复额度账本、以及双向互斥的一次性幂等退款调整与平台停服补偿。

## ADDED Requirements

### Requirement: 付费客服套餐配置与版本管理

系统 SHALL 由平台管理员维护付费客服套餐（`CustomerServicePlan`），包含不可变唯一 `code`、展示名、`planType`（`trial | paid`）、正整数服务天数 `durationDays`、正整数有效回复额度 `includedReplies`、整数积分价 `pricePoints`（`trial` 为 `0`，`paid` > `0`）、版本号 `version` 与 `status`（`active | inactive`）。具体定价、试用时长与额度数值 MUST 由后台配置决定，不在规格写死；实质变更 MUST 递增 `version`，不影响历史购买单快照或已生效服务期。

#### Scenario: 管理员发布付费与试用套餐
- **WHEN** 持有对应权限且通过 MFA 的管理员创建一个 `paid` 或 `trial` 套餐
- **THEN** 系统校验整数字段合法后保存并记录审计日志；仅 `status=active` 的套餐对商家可下单。

#### Scenario: 套餐调价后旧购买单不受影响
- **WHEN** 管理员修改某套餐的 `pricePoints` 或 `includedReplies`
- **THEN** 套餐 `version` 递增；历史购买单快照与既有服务期权益保持不变。

### Requirement: 生产开放开关与交付资格前置校验

试用领取与付费购买/续费接口 MUST 依次获取平台配置共享锁（`20261008`）与店主账号治理共享锁（`20260727`），获锁后重读店主封禁态、三态开放开关（`csTrialMode`、`csPaidPurchaseMode`、`csPreSalesMode`，于 `SystemConfig` 以整数 `0=off | 1=pilot | 2=all` 存储、缺/非法按 `off` 处理，通用 `PUT /api/admin/config/:key` 及通用更新服务拒写）及店铺交付资格：须未封禁且模式与 AI 交付条件满足才可下单，否则返 `403`/`409` 拒扣；正常事故止血须首选在 `Slot 2` 排他锁内原子关 AI 并同步降级受影响销售。

#### Scenario: 正式付费开关未覆盖非白名单店铺或 AI 不可交付时拒购
- **WHEN** `csPaidPurchaseMode=pilot` 或 `customerServiceAiAudience=pilot` 时，非试点店铺调用付费购买接口
- **THEN** 服务端返回 `409` 拒绝下单，零扣款、零购买单。

### Requirement: 进程级硬熔断停售协同与先重放后熔断顺序（S2）

购买、续费与试用接口 MUST 遵守严格校验顺序：① 核验当前身份与资源访问资格（`active` 未封禁店主）；② 匹配既有 `(merchantId, idempotencyKey)` 幂等记录，允许授权范围内重放**已成功**交易（绝不把已提交交易重放误变为 `503` 未知状态）；③ 对**首次新建购买、续费或试用**优先检查高于 DB 优先级的 `AI_OUTBOUND_HARD_DISABLED`（同步覆盖 `getLlmProvider`、`runAiTask`、`runSystemAiTask`、客服 Worker 与本交付入口 5 处），为 `true` 时在 `wallet.spendInTx` 前返 `503 CS_AI_HARD_DISABLED` 零扣款（只读对账、退款/补偿与人工会话照常）；④ 校验三态交付资格、价格与版本；⑤ 执行扣款与权益创建。仅改 env 应急须先全量滚动排空旧 API 副本再停 Worker（恢复反向），生产 Compose 双角色映射为上线前置项。

#### Scenario: 进程级硬熔断开启时新建购买拒扣且已成功购买原键重放保持幂等
- **WHEN** 数据库中 `customerServiceAiEnabled=true` 且 `csPaidPurchaseMode='all'`，但运行环境设置 `AI_OUTBOUND_HARD_DISABLED=true`；① 店主发起全新付费购买或试用领取；② 另一已于熔断前提交成功的购买单在店铺仍 `active` 时由店主以原 `Idempotency-Key` 与原参重放
- **THEN** ① 全新购买与试用请求在扣款前返 `503 CS_AI_HARD_DISABLED`，`wallet.spendInTx` 调用次数为 0、零新购买单与权益；② 已成功购买单在通过当前身份与资源访问校验后正常重放原已提交结果，不变为未知状态也不二次扣款。

### Requirement: 商家通用积分主动购买与独立购买单

系统 SHALL 允许 `active` 且未被封禁、且具备当前开放交付资格的店主（不含在职客服）主动购买付费套餐。请求 MUST 携带 `Idempotency-Key`、`planId`、`expectedPricePoints` 与 `expectedPlanVersion`（不匹配返 `409 PRICE_CHANGED` / `409 CHECKOUT_CHANGED`）。首次购买 MUST 在按店串行化的同一事务内：冻结快照创建购买单、显式调 `assertSpendingNotRestricted`（受限返 `403 ACCOUNT_SPENDING_RESTRICTED`）并经 `wallet` 仅扣 `general` 桶整数积分（拒 `checkin` 纽粒）、创建或排期权益与初始额度流水。`general` 不足 MUST 整事务回滚返 `POINT_INSUFFICIENT`，零扣款、零 `PointLog`、零权益。

#### Scenario: 正常购买付费客服套餐
- **WHEN** 具备交付资格、`active`、未受消费限制且通用积分充足的店主携带合法参数购买 `active` 付费套餐
- **THEN** 同事务扣 `general` 桶积分、写 `PointLog(type='out', orderId=null)`、创建购买单、服务期权益与初始额度流水。

#### Scenario: 仅有签到纽粒或账户消费受限
- **WHEN** 商家 `general` 桶不足（其余为 `checkin` 纽粒）或账号受 `blocksPointSpending` 限制时发起购买
- **THEN** 事务整回滚并分别返 `POINT_INSUFFICIENT` 或 `403 ACCOUNT_SPENDING_RESTRICTED`，零扣款、零 `PointLog`、零权益。

### Requirement: 购买幂等、断线重放与停用后结果查询

`POST` 购买接口受 `requireMerchant`（`active` 且未封禁店主）守卫。在店铺保持 `active` 时，事务内按店加锁后 MUST 优先校验 `(merchantId, idempotencyKey)`：同 key 且规范化 payload hash 一致时直接重放首次结果（优先于当前套餐价格、上架状态或续费资格重检）；同 key 异参返 `409 IDEMPOTENCY_KEY_REUSED`。若购买提交后响应丢失且店铺随后被 `suspended`，店主 SHALL 通过纳入 `lifecycleGuard` 白名单的只读 `GET` 购买单接口查询确认已提交结果（不回显原始幂等键）。

#### Scenario: 断线重放同一幂等键与停用后 GET 对账
- **WHEN** 首次购买已提交但响应丢失：若店铺仍 `active` 且套餐已改价/下架后以原 key 原参重放；或店铺被 `suspended` 后店主调用只读 `GET` 购买单接口
- **THEN** `active` 重放直接返回首次结果不二次扣款；`suspended` 下 `POST` 被拒但只读 `GET` 返回已成功购买单。

### Requirement: 单店一次性免费试用

系统 SHALL 允许具备当前试用开放资格、从未领取过试用且历史上未购买过付费套餐（当前无 `active`/`scheduled` 付费期）的 `active` 未封禁店主，携带 `Idempotency-Key` 领取一次 `active` 的 `trial` 套餐。系统 MUST 通过独立购买单（`planType='trial'`，`pricePointsSnapshot=0`，不调 `wallet`）与按 `merchantId` 的部分唯一索引保证每店最多领取一次试用。

#### Scenario: 并发双领试用或已有付费史申请试用
- **WHEN** 同一店主并发发起两次试用领取，或已有付费购买记录的店铺申请试用
- **THEN** 并发仅 1 次成功另 1 次返 `409`；有付费记录店铺直接返 `409`。

### Requirement: 按店连续服务段、服务期槽位与续费叠加

每个店铺同时 MUST 最多持有 1 个 `active` 与 1 个 `scheduled` 权益（部分唯一索引兜底）；每期独立维护有效回复额度，跨期 MUST NOT 滚存。无间隙衔接的权益共享同一连续服务段（`CustomerServicePeriodGroup`）：正常付费期内续费生成 `scheduled`（`startsAt=active.endsAt`，共享服务段，已有 `scheduled` 返 `409`），前一期到期无缝切换不进收尾。试用期内购买付费须经 `confirmOverrideTrial=true`，同事务将试用置 `superseded_by_paid`（剩额记 `expire_forfeit` 清零）并立即激活付费期（继承当前有效服务段）。进入收尾或已过期后新购付费 MUST 创建全新服务段并立即激活。

#### Scenario: 正常付费期内续费与试用期内升级付费
- **WHEN** 付费期内店主无 `scheduled` 时续费，或试用期内店主携带 `confirmOverrideTrial=true` 购买付费套餐
- **THEN** 续费创建同服务段 `scheduled` 无缝衔接；升级付费同事务结束试用、剩额记 `expire_forfeit` 并立即激活付费期。

### Requirement: 付费额度耗尽与试用额度耗尽差异化语义

系统 MUST 区分付费期与试用期的额度耗尽与到期锚点行为：
1. `paid` 付费期额度归 `0` 不等于到期：保持 `active` 至 `endsAt`，售前人工照常，AI（含实质答复与免扣澄清）全部暂停，不提前激活 `scheduled`。
2. `trial` 试用期最后 1 次额度扣至 `0` 的同事务内，同步结束试用（`expired`, `endedAt=dbNow`）并将服务段置 `grace`（`serviceEndedAt=dbNow`, `graceCloseAt=dbNow+7d`），绝不反向锁其他存量会话。
3. 自然到期（无衔接 `scheduled`）的服务段收尾锚点 MUST 严格固定为原 `entitlement.endsAt`（`graceCloseAt=endsAt+7d`），绝不因 cron 或惰性校准延迟而使用晚到的 `dbNow` 延长服务。

#### Scenario: 自然到期遇定时任务延迟仍严守原 endsAt 锚点
- **WHEN** 某服务期原定 `10:00` 自然到期，后台生命周期任务延迟至 `12:00` 才执行
- **THEN** 服务段 `serviceEndedAt` 严格记录为 `10:00`、`graceCloseAt` 为 `10:00 + 7d`，不因延迟赠送 2 小时收尾时间；若延迟超过 7 天则直接推进为 `closed`。

#### Scenario: 试用期最后 1 次有效额度用尽
- **WHEN** 试用期店铺剩余 1 次有效额度，1 条实质 AI 回复通过核验并成功发布
- **THEN** 同事务额度归 `0`、试用置 `expired`、所属服务段置 `grace(graceCloseAt=dbNow+7d)`，不锁其他存量会话行。

### Requirement: 有效回复额度账本守恒与并发最后额度安全

系统 MUST 维护不可变的 `CustomerServiceQuotaLedger`（`grant | ai_reply_consume | outage_grant | refund_revoke | expire_forfeit`，仅 `delta != 0` 写入），数据库约束保证 `remainingReplies >= 0` 与守恒式 `includedReplies + bonusReplies - usedReplies - revokedReplies - forfeitedReplies = remainingReplies`。消费额度遵循先基础额度后补偿额度（`usedBonusReplies = max(0, usedReplies - includedReplies)`）。实质扣减 MUST 与公开 AI 消息写入同事务，`aiTaskId` 唯一防重；多会话并发争抢最后 1 次额度严格仅 1 个成功，无死锁、无负余额。

#### Scenario: 两个活跃会话并发争抢试用或付费最后 1 次额度
- **WHEN** 店铺（付费或试用）`remainingReplies = 1`，双售前或售前+售后并发进入 AI 发布事务
- **THEN** 单调锁序下无死锁，严格仅 1 个落消息、扣至 `0` 并写 1 条流水；另 1 个零消息、零负余额并转人工。

### Requirement: 管理员一次性幂等退款调整

管理员退款调整 MUST 经 `requireAdminMfa`、权限、同事务 `AdminLog`、共同锁序（店铺账务锁→购买单→权益 `id ASC`）与 `Idempotency-Key` + hash（含 `reasonCategory`：`outage_refund | merchant_cancel | billing_error | goodwill_partial | no_refund`、`outageEventId?`、`refundPoints`、`revokeEntitlement`）。先重放后判定：同键同参重放、异参 `409`、异键已决 `409`；试用单（`chargedPoints=0`）拒返 `409`；负/超额返 `400` 不耗机会；`refundPoints=0`（限 `no_refund`、`revokeEntitlement=false`）**绝不调钱包**仅落决定；正退款显式传 `amount` 调 `wallet.refundInTx`（遇硬上限整回滚）；`outage_refund` 必填 `outageEventId`。

#### Scenario: 零退款决定不调用钱包且试用单拒绝积分退款
- **WHEN** 管理员对已付费购买单作出 `refundPoints=0, reasonCategory='no_refund'` 决定；另对免费试用单尝试积分退款
- **THEN** 零退款仅落不可变决定与审计日志消耗唯一机会，不调用 `wallet.refundInTx` 零流水；试用单返 `409` 拒绝。

#### Scenario: 退款触达钱包硬上限时整事务回滚
- **WHEN** 管理员执行正金额退款调整时 `wallet.refundInTx` 抛出 `POINT_BALANCE_HARD_CAP`
- **THEN** 整事务原子回滚，不写入 `adjustmentDecidedAt`、不消耗唯一调整机会、不吊销店铺权益。

### Requirement: 全额退款强吊销与跨购买单隔离（保留预续期自身补偿）

管理员退款调整 MUST 严格限定于单笔 `purchaseOrderId` 对应的唯一权益行：**全额退款（`refundPoints === chargedPoints`）MUST 强制 `revokeEntitlement=true`**（客户端传 `false` 返 `400`），同事务吊销本单全部未用额度与未兑现补偿；**严禁单笔退款级联吊销另一笔独立已付款购买单**——吊销当前 `active` 时若存在已付 `scheduled` 购买单 B，同事务保留 B 既有天数补偿差值（`bonusDuration = B.endsAt - B.originalEndsAt`），提前激活 B 并设 `startsAt = dbNow`、`originalEndsAt = dbNow + B.durationDaysSnapshot`、`endsAt = originalEndsAt + bonusDuration`，完整保留 B 的购买天数、补偿天数与额度。

#### Scenario: 全额退款拒绝保留权益且提前激活预续期保留其既有天数补偿
- **WHEN** 商家持有已付当前期 A 与已付 30 天预续期 B（B 此前已获 2 天停服补偿），管理员先对 A 提交全额退款并传 `revokeEntitlement=false`，随后改为合法全额退款
- **THEN** `revokeEntitlement=false` 被 `400` 拒绝；合法全额退款仅吊销 A 权益并退回 A 通用积分，同时自动激活 B 且 B 的新有效期精确为 30 天原时长加 2 天补偿（共 32 天）。

### Requirement: 平台停服补偿独立幂等与纯天数解耦

管理员停服补偿 MUST 经 `requireAdminMfa`、审计及与退款相同的共同锁序，强制 `Idempotency-Key` + payload hash（覆盖 `purchaseOrderId, outageEventId, bonusDays, bonusReplies, normalizedReason`），由 `(purchaseOrderId, idempotencyKey)` 与 `(purchaseOrderId, outageEventId)` 双唯一约束保护，顺序 MUST **先重放后互斥**：同 key 同参返首次结果；同 key 异参返 `409 IDEMPOTENCY_KEY_REUSED`；不同 key 同事件返 `409`。仅可对 `active`/`scheduled` 权益补偿（`expired` 不复活）；纯天数补偿不写零增量流水且同步顺延 `scheduled`；仅 `bonusReplies > 0` 写 `outage_grant`。

#### Scenario: 停服补偿同键重放、同键异参与不同键同事件
- **WHEN** 管理员发放停服补偿后响应丢失，随后①同 key 同参重放、②同 key 改事件/天数重发、③换新 key 发同事件
- **THEN** ①幂等返回首次补偿记录；②返 `409 IDEMPOTENCY_KEY_REUSED`；③返 `409` 拒绝重复补偿。

### Requirement: 停服补偿与退款双向互斥

在共同锁序下，停服补偿与退款调整 MUST 执行双向互斥：同 `(purchaseOrderId, outageEventId)` 的停服补偿与 `reasonCategory='outage_refund'` 退款调整双向返 `409`；购买单已 `refunded_full` 拒绝一切停服补偿；若购买单存在停服补偿且已消耗（FIFO 判定 `usedBonusReplies > 0` 或延长天数 `dbNow > originalEndsAt && endsAt > originalEndsAt`），系统 MUST 拒绝全额退款（返 `409`），仅允许部分退款或仅在补偿完全未消耗时允许全退并随吊销整笔撤销补偿。

#### Scenario: 先补后退与先退后补的双向互斥
- **WHEN** 管理员先对某购买单就 E1 发放补偿且商家已使用部分补偿额度或延长天数，随后尝试全额退款或就 E1 退款；或先全额退款后再就 E1 补偿
- **THEN** 均返回 `409` 拒绝双重赔付；仅当补偿完全未消耗时允许全额退款并同事务撤销补偿额度与天数。

### Requirement: 计费与权益所有权隔离

仅店铺店主可购买/续费及查询本店购买单与额度明细；在职客服访问购买与账单明细接口 MUST 返回 `403`（仅可在工作台读取本店服务期与开关摘要）；任何非本店用户访问本店购买单或权益记录 MUST 返回 `404`。

#### Scenario: 跨店访问他人购买单
- **WHEN** 商家 A 店主请求商家 B 的购买单或额度流水
- **THEN** 系统返回 `404`，不暴露记录是否存在。
