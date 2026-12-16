# 收口商家自助资格与经营入口

## Why

现行自助申请在个人中心、导航、表单、读模型和写事务分别推导资格，管理员虽不能提交却可看到表单。客服入职与开店互斥仅单向，已有待审/驳回记录会挤掉原店客服上下文。停用账号仍可点经营数据，API 却拒绝。

## What Changes

- 同一份服务端资格策略投影给当前用户与自助申请读取，受限入口显示真实原因而不是申请表单；提交、重提依据当前事实。
- 普通用户在职客服和新获开店资格不能并存，双向写路径按账号串行；保留已存在申请、员工关系、审计和分派。
- 增量增加经营读取能力，与历史订单、结算、存量处置/售后能力分离，统一路由和主要导航。
- 不改变停用商家的邀人/接受邀请政策、名额、邮箱全局策略，也不改订单、资金、收藏、发布或迁移。保留现有资源不归属 404、幂等和版本语义，不添加数据库迁移。

## Capabilities

### New Capabilities
- merchant-self-service-eligibility: 入驻与岗位互斥、经营读取的明确权限契约。

### Modified Capabilities

本次不重写存量治理或客服规格，仅补齐具体边界。依据：docs/implementation/2026-11-12-backend-governance-implementation-plan.md §7、docs/specs/backend-governance-v1.frontend-handoff.md §3、openspec/changes/add-support-merchant-conversations。

## Impact

商家申请、客服成员、用户资料投影、React 商家导航和经营页面。只针对小范围资格判断，不提升其他角色，不修改历史数据、资金或生产。
