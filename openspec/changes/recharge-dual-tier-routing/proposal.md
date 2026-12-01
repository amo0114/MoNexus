# Proposal

## Why

充值页目前按渠道逐项列出支付方式，用户需要自行判断金额是否满足各渠道限额。VMQFox 维护或监控端离线时，用户需要看清仍可使用的渠道，并在确认原付款安全后继续。

## What Changes

- Owner 于 2026-12-01 确定，CNY 同一支付品牌和金额同时符合 VMQFox、Stripe 条件时，默认使用手续费较低的 VMQFox。Stripe 保持可主动选用。VMQFox 确定失败后，符合条件的用户可保留金额和币种改用 Stripe。
- 充值页按「微信支付」「支付宝」「银行卡」组织主入口，其他可用路径在「更多支付选项」展开。同步调整 [Stripe 微信支付 change](../stripe-wechat-pay/specs/stripe-wechat-pay/spec.md) 的独立入口描述，保留 Stripe 微信方式、最低额及商户版本绑定。
- 本次同批交付 V1 路由和后台一键「小额通道维护」开关 C。维护暂停 VMQFox 新收款，符合条件的满额充值默认采用同品牌 Stripe。小额用户保留输入，在可行时可主动提额后确认。
- 充值配置返回可付款路径及有效金额范围。维护、有意停收、监控离线和配置不可用有机器可读区别。后端对报价与建单执行同一可用性规则，并保留历史订单恢复。

## Capabilities

### New Capabilities

- `recharge-payment-routing` 为充值提供按品牌和金额选择渠道、维护控制和安全的同品牌 Stripe 切换。

### Modified Capabilities

本次新增路由能力。仍处于开放 change 的 Stripe 微信入口说明按上文同步，Stripe 商户和付款事实要求继续适用。

## Out of Scope

- 自动探测 D、被动冷却 B，以及根据一次离线错误在多个实例间自动暂停渠道。
- 渠道附加费、汇率或跨币种转换、自动换支付品牌、新开通 Stripe 支付宝、修改钱包定价与记账。
- 改动 VMQFox 历史回调兼容、既有查询／关单判定、历史凭据绑定、退款和对账语义。VMQFox 用于对账的原报价金额与渠道应付金额仍按既有合同区分。
- 本轮阶段 0 交付限 OpenSpec 和交接文件。阶段 1–4 从 Owner 批准规格后开始。

## Impact

- 后端涉及充值配置、报价、建单、付款结果和后台维护 API，后续增加 Prisma 迁移并同步 [OpenAPI](../../../docs/superpowers/specs/monexus-api-openapi.json)。前端涉及充值页、结果页和后台支付设置。
- [AGENTS.md §3](../../../AGENTS.md) 约束包括金额与积分使用整数，报价绑定与下单重验，`Idempotency-Key` 与拒绝／未知／重放分支，订单和配额写入在同一事务，积分继续由钱包统一写入，保持既有锁顺序，非本人资源返回 404。后台读写要求管理员 MFA 与 `settings.manage`，操作与 `AdminLog` 同事务。
- 维护结束时间以 UTC 时间戳存储。日／月额度沿用 [充值规格](../../../docs/specs/recharge-payment-platform-v1.md) 和充值政策解析，现行上海业务日按 `Asia/Shanghai` 边界换算 UTC。新增迁移遵从生产入口与锁超时规则，既有迁移原样保留。维护到期按读取判定，查询恢复沿用现有 worker 租约。
- [运行时配置 §2C](../../../docs/specs/runtime-settings-phase2.md#2c支付账号与配置版本) 的稳定账号、不可变凭据版本、停收后历史处理及环境隔离继续适用。
