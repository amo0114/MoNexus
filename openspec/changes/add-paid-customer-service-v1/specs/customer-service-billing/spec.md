# Spec Delta

## Purpose

定义按店铺（`merchantId`）提供的付费售前与售后客服服务商业化账本，涵盖套餐配置、单店一次性免费试用、通用积分主动购买与独立购买单、服务期与续费生命周期、有效 AI 回复额度账本、以及管理员一次性幂等退款调整与停服补偿。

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

系统 SHALL 允许 `active` 且未被封禁的店主（不含在职客服）主动购买付费客服套餐。请求 MUST 携带 `Idempotency-Key`、`planId`、`expectedPricePoints` 与 `expectedPlanVersion`；不匹配时 MUST 返回 `409 PRICE_CHANGED` 或 `409 CHECKOUT_CHANGED`，绝不静默扣款。首次购买 MUST 在按店串行化的同一事务内完成：冻结套餐快照创建独立购买单、经 `wallet` 校验消费限制并仅从 `general` 桶扣减整数积分（拒绝 `checkin` 纽粒）、创建或排期权益并写入初始额度流水。`general` 桶不足时 MUST 整事务回滚返 `POINT_INSUFFICIENT`，零扣款、零 `PointLog`、零权益。

#### Scenario: 正常购买付费客服套餐
- **WHEN** `active` 且通用积分充足的店主携带合法 `Idempotency-Key`、`expectedPricePoints`、`expectedPlanVersion` 购买 `active` 付费套餐
- **THEN** 同事务从 `general` 桶扣减整数积分、写 `PointLog(type='out', orderId=null)`、创建冻结快照的购买单、创建服务期权益与初始额度流水。

#### Scenario: 仅有签到纽粒而通用积分不足
- **WHEN** 商家总积分足够但 `general` 桶余额低于套餐价格（其余为 `checkin` 纽粒）
- **THEN** 事务整体回滚并返回 `POINT_INSUFFICIENT`，不扣减任何积分或纽粒，不写 `PointLog`，不创建购买单或权益。

#### Scenario: 价格或套餐版本在下单前发生变动
- **WHEN** 店主提交的 `expectedPricePoints` 或 `expectedPlanVersion` 与当前套餐不一致
- **THEN** 系统返回 `409 PRICE_CHANGED` 或 `409 CHECKOUT_CHANGED`，不扣款、不创建购买单。

### Requirement: 购买幂等与断线重放

系统 MUST 在按店加锁后优先校验 `(merchantId, idempotencyKey)` 是否已存在已提交购买单：同 key 且规范化 payload hash 一致时 MUST 直接幂等返回首次结果（优先于当前套餐价格、上架状态或资格重检）；同 key 但 payload hash 不一致时 MUST 返回 `409 IDEMPOTENCY_KEY_REUSED`。

#### Scenario: 断线重放同一幂等键
- **WHEN** 首次购买已提交但客户端超时未收到响应，随后携带相同 `Idempotency-Key` 与参数重放（即便此时套餐已调价或下架）
- **THEN** 系统返回首次购买单与权益结果，不重复扣款、不重复创建权益。

#### Scenario: 同一幂等键用于不同参数
- **WHEN** 店主复用已成功购买单的 `Idempotency-Key` 提交不同 `planId` 或不同价格参数
- **THEN** 系统返回 `409 IDEMPOTENCY_KEY_REUSED`，不执行任何写入。

### Requirement: 单店一次性免费试用

系统 SHALL 允许从未领取过试用的 `active` 且未封禁店主携带 `Idempotency-Key` 领取一次 `active` 的 `trial` 套餐。系统 MUST 通过独立购买单（`planType='trial'`，`pricePointsSnapshot=0`，不调用 `wallet` 扣款）与按 `merchantId` 的数据库部分唯一索引保证每店历史上最多领取一次试用。

#### Scenario: 并发双领免费试用
- **WHEN** 同一店主使用不同 `Idempotency-Key` 并发发起两次免费试用领取
- **THEN** 严格仅 1 次成功并激活试用期与试用额度，另 1 次返回 `409` 提示已使用试用资格。

### Requirement: 按店服务期槽位与续费叠加

每个店铺在同一时刻 MUST 最多持有 1 个 `active` 服务期与 1 个 `scheduled` 预续期（由数据库部分唯一索引保证）；每期独立维护起止时间与有效回复额度账本，跨期额度 MUST NOT 滚存或混账。正常付费期内续费生成唯一 `scheduled` 预续期并在前一期到期时无缝切换（不进收尾期）；已有 `scheduled` 时再续费 MUST 返回 `409`。试用期内购买付费套餐 MUST 经店主显式确认（`confirmOverrideTrial=true`），同事务将试用置为 `superseded_by_paid` 并立即激活付费期。

#### Scenario: 正常付费期内续费并无缝衔接
- **WHEN** 处于 `active` 付费期的店主购买续费套餐且当前无 `scheduled` 预续期
- **THEN** 创建 `scheduled` 预续期锚定于前一期 `endsAt`，前一期自然到期时无缝切换为 `active`，存量售前会话照常继续。

#### Scenario: 试用期内主动升级付费套餐
- **WHEN** 处于 `trial` 期的店主携带 `confirmOverrideTrial=true` 购买付费套餐
- **THEN** 同事务扣减通用积分、将旧试用标记为 `superseded_by_paid`（剩余试用额度作废不结转），并立即激活新付费服务期。

### Requirement: 付费额度耗尽与试用额度耗尽差异化语义

系统 MUST 严格区分付费期与试用期的额度耗尽行为：
1. `paid` 付费期有效额度归 `0` 不等于到期：服务期保持 `active` 至 `endsAt`，售前人工接待照常开放（仅暂停 AI 自动回复），且 MUST NOT 提前激活或消耗 `scheduled` 预续期。
2. `trial` 试用期最后 1 次有效额度扣至 `0` 的**同一事务内**，系统 MUST 同步结束试用服务期（`status='expired'`、`endedAt=now`、`endReason='trial_quota_exhausted'`），立即进入 7 天人工收尾。
3. 进入 7 天人工收尾后再续费时，新付费期立即生效，但旧收尾会话 MUST 仍按原截止时间关闭，续费仅允许新开售前会话。

#### Scenario: 付费期额度归零但服务期未到
- **WHEN** 某付费服务期店铺距 `endsAt` 尚余 10 天且 `remainingReplies` 降至 `0`
- **THEN** 服务期保持 `active`，人工售前接待照常可用，AI 自动回复暂停且不提前消耗已排期的 `scheduled` 预续期。

#### Scenario: 试用期最后 1 次有效额度用尽
- **WHEN** 某试用期店铺剩余 1 次有效额度，1 条实质 AI 回复通过核验并成功发布
- **THEN** 同事务有效额度归 `0`、试用服务期立即置为 `expired`，禁开新售前、立停 AI，并将存量售前锚定至 `now + 7d` 人工收尾。

#### Scenario: 收尾期内续费不解除旧会话收尾限制
- **WHEN** 店铺到期进入 7 天人工收尾后店主购买新付费套餐
- **THEN** 新付费期立即生效并允许开新售前会话，但原收尾期存量售前会话仍按原 7 天截止时间关闭。

### Requirement: 有效回复额度账本与并发最后额度安全

系统 MUST 维护不可变的 `CustomerServiceQuotaLedger`（`grant | ai_reply_consume | outage_grant | refund_revoke | expire_forfeit`），并由数据库约束保证 `remainingReplies >= 0` 与总额守恒。有效回复扣减 MUST 与 AI 公开消息写入在同一事务内完成，锁定 `active` 权益行校验 `remainingReplies >= 1` 且 `now < endsAt`，并以 `aiTaskId` 唯一约束防重。多会话并发争抢最后 1 次额度时严格仅 1 个成功，其余零消息、零扣减并转人工。

#### Scenario: 两个活跃会话并发争抢最后 1 次额度
- **WHEN** 店铺 `remainingReplies = 1`，售前与售后两个 AI 补位任务并发进入发布事务
- **THEN** 行锁串行化后仅 1 个成功落消息、扣额度至 `0` 并写 1 条流水；另 1 个安全放弃、零消息、零负余额并转人工。

### Requirement: 管理员一次性幂等退款调整

管理员对 `chargedPoints > 0` 的已支付购买单执行退款调整 MUST 经 `requireAdminMfa`、权限校验、同事务 `AdminLog`、强制 `Idempotency-Key` 与 payload hash，通过行锁与 `adjustmentDecidedAt IS NULL` CAS 保证每笔购买单**最多一次**决定（整数 `refundPoints ∈ [0, chargedPoints]`）。同 key 同参重放，同 key 异参返 `409 IDEMPOTENCY_KEY_REUSED`，新 key 二次调整返 `409`。`refundPoints > 0` 时经 `wallet.refundInTx` 原路退回 `general` 桶（`refundPointLogId` UNIQUE）并同步吊销未用权益；`refundPoints = 0` 同样消耗唯一调整机会。

#### Scenario: 部分退款、重放与二次调整拦截
- **WHEN** 管理员携带 `Idempotency-Key` 对扣款 500 积分的购买单执行 200 积分退款调整，随后同 key 重放，再以新 key 尝试二次退款
- **THEN** 首次原路退回 200 通用积分并写唯一 `refundPointLogId`；同 key 重放返回原结果不二次退；新 key 二次调整返回 `409`。

### Requirement: 平台停服补偿防重与互斥

管理员对受平台故障影响的已付费购买单发放停服补偿（补发整数服务天数或有效回复额度）MUST 经 `requireAdminMfa` 与审计日志，写入独立补偿记录并由 `(purchaseOrderId, outageEventId)` 唯一约束防重。针对已全额退款或已就同一停服损失完成退款调整的购买单，系统 MUST 拒绝重复发放补偿。

#### Scenario: 同一停服事件防重复补偿
- **WHEN** 管理员对同一购买单与同一 `outageEventId` 重复发起停服补偿，或对已全额退款的购买单发起补偿
- **THEN** 系统拒绝重复补偿，不重复延长服务期或重复增发有效额度。

### Requirement: 计费与权益所有权隔离

仅店铺店主可购买/续费及查询本店购买单与额度明细；在职客服访问购买与账单明细接口 MUST 返回 `403`（仅可在工作台读取本店服务期与开关摘要）；任何非本店用户访问本店购买单或权益记录 MUST 返回 `404`。

#### Scenario: 跨店访问他人购买单
- **WHEN** 商家 A 店主请求商家 B 的购买单或额度流水
- **THEN** 系统返回 `404`，不暴露记录是否存在。
