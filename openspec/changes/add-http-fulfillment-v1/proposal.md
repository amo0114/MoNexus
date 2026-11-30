# Proposal

## Why

平台自营订阅需要接入多家独立运营的履约供应商。运营应能在后台发布和暂停实例，已下单任务仍依照冻结的修订收敛。

## What Changes

- Milestone 1 交付 HTTP v1 协议、后台配置、结账披露契约、持久履约和人工核对、公开可售性以及 Python 参考服务。
- Milestone 2 在 Milestone 1 独立审查后交付运营和买家界面以及关键浏览器 E2E。
- 范围限于平台自营 `subscription@1`。Faka 路由、任务模型、14 张扩展表、已应用迁移、商家 webhook 降级和钱包写入归属沿用原契约。

## Capabilities

### New Capabilities

- `http-fulfillment-v1`：进程外供应商管理、结账、履约与运营核对。

### Modified Capabilities

## Impact

涉及 Prisma、后端商城 API、结账与续费、运营配置和 core 发布包。资金保持整数，申请订单、库存、冻结积分和任务同事务，交付和扣款同事务。复用购买及管理幂等、权限与归属检查，遵守收据 → Order → Job、Order → Offer 和行级租约规则。业务日期仍由既有业务时间模块处理。
