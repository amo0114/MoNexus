# Spec Delta

## Purpose

定义按店铺（`merchantId`）提供的付费售前与售后客服服务商业化账本，涵盖套餐配置、单店一次性免费试用、通用积分主动购买与独立购买单、连续服务段与续费生命周期、有效 AI 回复额度账本、以及双向互斥的一次性幂等退款调整与平台停服补偿。

## ADDED Requirements

### Requirement: 付费客服套餐配置与版本管理

系统 SHALL 由平台管理员维护付费客服套餐（`CustomerServicePlan`），包含不可变唯一 `code`、展示名、`planType`（`trial | paid`）、正整数服务天数 `durationDays`、正整数有效回复额度 `includedReplies`、整数积分价 `pricePoints`（`trial` 为 `0`，`paid` > `0`）、版本号 `version` 与 `status`（`active | inactive`）。具体定价、试用时长与额度数值 MUST 由后台配置决定，不在规格写死；实质变更 MUST 递增 `version`，不影响历史购买单快照或已生效服务期。

#### Scenario: 管理员发布付费与试用套餐
- **WHEN** 持有对应权限且通过 MFA 的管理员创建一个 `paid` 或 `trial` 套餐
- **THEN** 系统校验整数字段合法后保存并记录审计日志；仅 `status=active` 的套餐对商家可下单。

#### Scenario: 套餐调价后旧购买单不受影响
- **WHEN** 管理员修改某套餐的 `pricePoints` 或 `includedReplies`
- **THEN** 套餐 `version` 递增；历史购买单快照与既有服务期权益保持不变。

### Requirement: 商家通用积分主动购买与独立购买单

系统 SHALL 允许 `active` 且未被封禁的店主（不含在职客服）通过 `POST` 接口主动购买付费客服套餐。请求 MUST 携带 `Idempotency-Key`、`planId`、`expectedPricePoints` 与 `expectedPlanVersion`；不匹配返回 `409 PRICE_CHANGED` 或 `409 CHECKOUT_CHANGED`。首次购买 MUST 在按店串行化的同一事务内：冻结套餐快照创建购买单、显式调用 `assertSpendingNotRestricted`（受限返 `403 ACCOUNT_SPENDING_RESTRICTED`）并经 `wallet` 仅从 `general` 桶扣减整数积分（拒 `checkin` 纽粒）、创建或排期权益与初始额度流水。`general` 桶不足 MUST 整事务回滚返 `POINT_INSUFFICIENT`，零扣款、零 `PointLog`、零权益。

#### Scenario: 正常购买付费客服套餐
- **WHEN** `active`、未受消费限制且通用积分充足的店主携带合法 `Idempotency-Key`、`expectedPricePoints`、`expectedPlanVersion` 购买 `active` 付费套餐
- **THEN** 同事务从 `general` 桶扣减整数积分、写 `PointLog(type='out', orderId=null)`、创建冻结快照的购买单、创建服务期权益与初始额度流水。

#### Scenario: 仅有签到纽粒或账户消费受限
- **WHEN** 商家 `general` 桶余额不足（其余为 `checkin` 纽粒）或账号处于 `blocksPointSpending` 限制状态时发起购买
- **THEN** 事务整体回滚并分别返回 `POINT_INSUFFICIENT` 或 `403 ACCOUNT_SPENDING_RESTRICTED`，零扣款、零 `PointLog`、零权益。

#### Scenario: 价格或套餐版本在下单前发生变动
- **WHEN** 店主提交的 `expectedPricePoints` 或 `expectedPlanVersion` 与当前套餐不一致
- **THEN** 系统返回 `409 PRICE_CHANGED` 或 `409 CHECKOUT_CHANGED`，不扣款、不创建购买单。

### Requirement: 购买幂等、断线重放与停用后结果查询

`POST` 购买接口受 `requireMerchant`（`active` 且未封禁店主）守卫。在店铺保持 `active` 时，事务内按店加锁后 MUST 优先校验 `(merchantId, idempotencyKey)`：同 key 且规范化 payload hash 一致时直接重放首次结果（优先于当前套餐价格、上架状态或续费资格重检）；同 key 异参返回 `409 IDEMPOTENCY_KEY_REUSED`。若购买提交后响应丢失且店铺随后被 `suspended`，店主 SHALL 可通过纳入 `lifecycleGuard` 白名单的只读 `GET` 购买单接口查询确认已提交结果（不回显原始幂等键）。

#### Scenario: 断线重放同一幂等键
- **WHEN** 首次购买已提交但响应丢失，随后店铺仍 `active` 且套餐已调价或下架，店主携带原 `Idempotency-Key` 与原参数重放
- **THEN** 系统返回首次创建的购买单与权益结果，不重复扣款、不重复创建权益。

#### Scenario: 购买提交后店铺被停用时的断线对账
- **WHEN** 购买已提交但响应丢失，随后店铺被置为 `suspended`
- **THEN** 店主再调 `POST` 购买被 `requireMerchant` 拒绝，但可通过只读 `GET` 购买单列表与详情确认该笔已成功订单。

#### Scenario: 同一幂等键用于不同参数
- **WHEN** 店主复用已成功购买单的 `Idempotency-Key` 提交不同 `planId` 或价格参数
- **THEN** 系统返回 `409 IDEMPOTENCY_KEY_REUSED`，不执行任何写入。

### Requirement: 单店一次性免费试用

系统 SHALL 允许从未领取过试用且历史上未购买过付费套餐（当前无 `active`/`scheduled` 付费期）的 `active` 且未封禁店主，携带 `Idempotency-Key` 领取一次 `active` 的 `trial` 套餐。系统 MUST 通过独立购买单（`planType='trial'`，`pricePointsSnapshot=0`，不调用 `wallet` 扣款）与按 `merchantId` 的数据库部分唯一索引保证每店历史上最多领取一次试用。

#### Scenario: 并发双领试用或已有付费期申请试用
- **WHEN** 同一店主并发发起两次免费试用领取，或已购过付费套餐的店铺尝试领取免费试用
- **THEN** 并发仅 1 次成功另 1 次返 `409`；已有付费记录的店铺直接返回 `409` 拒绝领取。

### Requirement: 按店连续服务段、服务期槽位与续费叠加

每个店铺同时 MUST 最多持有 1 个 `active` 与 1 个 `scheduled` 权益（部分唯一索引兜底）；每期独立维护有效回复额度，跨期 MUST NOT 滚存。无间隙衔接的权益共享同一连续服务段（`CustomerServicePeriodGroup`）：正常付费期内续费生成 `scheduled`（`startsAt=active.endsAt`，共享服务段，已有 `scheduled` 返 `409`），前一期到期无缝切换不进收尾。试用期内购买付费须经 `confirmOverrideTrial=true`，同事务将试用置 `superseded_by_paid`（剩额记 `expire_forfeit` 清零）并立即激活付费期（继承当前有效服务段）。进入收尾或已过期后新购付费 MUST 创建全新服务段并立即激活。

#### Scenario: 正常付费期内续费并无缝衔接
- **WHEN** 处于 `active` 付费期的店主购买续费套餐且当前无 `scheduled`
- **THEN** 创建共享同一 `servicePeriodGroupId` 的 `scheduled` 预续期，前一期到期无缝切换为 `active`，存量售前照常继续。

#### Scenario: 试用期内主动升级付费套餐
- **WHEN** 处于 `trial` 期的店主携带 `confirmOverrideTrial=true` 购买付费套餐
- **THEN** 同事务扣减通用积分、将旧试用置 `superseded_by_paid` 并写入剩额 `expire_forfeit` 流水清零，立即激活新付费服务期。

### Requirement: 付费额度耗尽与试用额度耗尽差异化语义

系统 MUST 区分付费期与试用期的额度耗尽行为：
1. `paid` 付费期有效额度归 `0` 不等于到期：服务期保持 `active` 至 `endsAt`，售前人工接待照常开放，但 AI 自动回复（含实质答复与免扣澄清）全部暂停，且 MUST NOT 提前激活或消耗 `scheduled`。
2. `trial` 试用期最后 1 次有效额度扣至 `0` 的**同一事务内**，系统 MUST 同步结束试用（`status='expired'`、`endedAt=now`、`endReason='trial_quota_exhausted'`），并将所属连续服务段置为 `grace`（`serviceEndedAt=now`、`graceCloseAt=now+7d`），绝不反向锁定其他存量会话行。
3. 进入 `grace` 后再续费开启全新服务段，原服务段旧售前会话 MUST 仍按原 `graceCloseAt` 人工收尾关闭。

#### Scenario: 付费期额度归零但服务期未到
- **WHEN** 某付费期店铺距 `endsAt` 尚余 10 天且 `remainingReplies` 降至 `0`
- **THEN** 服务期保持 `active`，人工售前照常可用，AI 自动回复与免扣澄清均暂停，且不提前消耗 `scheduled`。

#### Scenario: 试用期最后 1 次有效额度用尽
- **WHEN** 某试用期店铺剩余 1 次有效额度，1 条实质 AI 回复通过核验并成功发布
- **THEN** 同事务有效额度归 `0`、试用服务期立即 `expired`、所属服务段锚定 `graceCloseAt=now+7d`，瞬间禁开新售前并立停 AI，不触碰其他会话锁。

#### Scenario: 收尾期内续费开启新服务段
- **WHEN** 店铺进入 7 天人工收尾第 6 天时店主购买新付费套餐
- **THEN** 新付费期在全新 `servicePeriodGroupId` 下立即生效并允许买家开新售前会话，旧服务段存量售前仍按原第 7 天截止时间关闭。

### Requirement: 有效回复额度账本守恒与并发最后额度安全

系统 MUST 维护不可变的 `CustomerServiceQuotaLedger`（`grant | ai_reply_consume | outage_grant | refund_revoke | expire_forfeit`，仅 `delta != 0` 才写流水），由数据库约束保证 `remainingReplies >= 0` 与全生命周期守恒 `includedReplies + bonusReplies - usedReplies - revokedReplies - forfeitedReplies = remainingReplies`。有效回复扣减 MUST 与 AI 公开消息写入同事务，锁 `active` 权益行校验 `remainingReplies >= 1` 与 `now < endsAt`，以 `aiTaskId` 唯一约束防重。多会话（含售前双会话、售前与售后）并发争抢最后 1 次额度严格仅 1 个成功，无死锁、无负余额。

#### Scenario: 两个活跃会话并发争抢试用或付费最后 1 次额度
- **WHEN** 店铺（付费期或试用期）`remainingReplies = 1`，两个活跃会话（双售前或售前+售后）并发进入 AI 发布事务
- **THEN** 按单调锁序串行化，无数据库死锁，严格仅 1 个落消息、扣额度至 `0` 并写 1 条流水；另 1 个零消息、零负余额并转人工。

### Requirement: 管理员一次性幂等退款调整

管理员对 `chargedPoints > 0` 购买单执行退款调整 MUST 经 `requireAdminMfa`、权限、同事务 `AdminLog`、共同锁序（店铺账务锁 → 购买单 → 关联权益 `id ASC`）、强制 `Idempotency-Key` + payload hash（含可选结构化 `outageEventId`）与 `adjustmentDecidedAt IS NULL` CAS，最多一次决定 `refundPoints ∈ [0, chargedPoints]`。`>0` 经 `wallet.refundInTx` 原路退 `general` 桶（`refundPointLogId` UNIQUE；遇 `POINT_BALANCE_HARD_CAP` 整事务回滚不消耗决定）；`revokeEntitlement=true` 同事务吊销未用额度记 `refund_revoke`（吊销 `scheduled` 不影响 `active`）；`=0` 亦消耗唯一决定。

#### Scenario: 退款触达钱包硬上限时整事务回滚
- **WHEN** 管理员执行部分或全额退款调整时 `wallet.refundInTx` 抛出 `POINT_BALANCE_HARD_CAP`
- **THEN** 整事务原子回滚，不写入 `adjustmentDecidedAt`、不消耗唯一调整机会、不吊销店铺权益。

### Requirement: 平台停服补偿防重、纯天数解耦与双向互斥

管理员停服补偿 MUST 经 `requireAdminMfa`、审计及与退款相同的共同锁序，仅可对 `active` 或 `scheduled` 权益发放整数 `bonusDays` 或 `bonusReplies`（`expired` 单不复活），按 `(purchaseOrderId, outageEventId)` 防重。纯天数补偿仅记录起止时间变更不写额度流水，有 `scheduled` 时同事务顺延其 `startsAt/endsAt`；仅 `bonusReplies > 0` 写 `outage_grant`。双向互斥：同 `outageEventId` 停服补偿与退款调整互斥返 `409`；已全额退款拒补偿；已发放且商家已消耗补偿额度/天数时禁止全额退款（未消耗补偿可随吊销整笔撤销）。

#### Scenario: 先补后退与先退后补的双向互斥
- **WHEN** 管理员先对某购买单就停服事件 E1 发放补偿且商家已消耗部分补偿额度，随后尝试全额退款或就 E1 再次退款；或者先全额退款后再就 E1 发起补偿
- **THEN** 系统均返回 `409` 拒绝重复赔付，并发执行时在共同锁下串行判定，不产生双重赔付。

#### Scenario: 仅补偿天数且存在预续期时的排期顺延
- **WHEN** 店铺当前 `active` 付费期后已有 `scheduled` 预续期，管理员发放 `bonusDays=2, bonusReplies=0` 停服补偿
- **THEN** `active.endsAt` 延后 2 天、`scheduled.startsAt` 与 `endsAt` 同步顺延 2 天保持无缝不重叠，且不写入零增量额度流水。

### Requirement: 计费与权益所有权隔离

仅店铺店主可购买/续费及查询本店购买单与额度明细；在职客服访问购买与账单明细接口 MUST 返回 `403`（仅可在工作台读取本店服务期与开关摘要）；任何非本店用户访问本店购买单或权益记录 MUST 返回 `404`。

#### Scenario: 跨店访问他人购买单
- **WHEN** 商家 A 店主请求商家 B 的购买单或额度流水
- **THEN** 系统返回 `404`，不暴露记录是否存在。
