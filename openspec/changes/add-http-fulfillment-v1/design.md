# Design

## Context

通用 Job 已支持静态适配器，Faka 有独立任务模型，商家 webhook 走 ProvisionTask。购买字段来自 Product.purchaseForm，结构化交付模板来自 Order 的交付快照。现行领域契约参见 [商品结账](../../../docs/specs/product-model-and-checkout.md)、[商业化 v2](../../../docs/specs/product-commerce-v2/spec.md)、[公开可售性](../../../docs/specs/public-product-availability-and-recommendation-quality.plan.md) 和 [运行时配置](../../../docs/specs/runtime-settings-phase2.md)。

## Goals / Non-Goals

**Goals:** Milestone 1 的后端控制面、购买条款和资金安全闭环，以及与任意语言供应商互通。

**Non-Goals:** 商家接入、协议 v2、Faka 或商家 webhook 改造。Milestone 2 界面及新增浏览器 E2E 待独立审查。

## Decisions

1. 实例管理以同一配置键取得事务级排他 advisory lock，顺序为收据 → 实例；持锁不锁业务行。结账在业务事务中取得同键共享锁，检查活动修订、接单状态、配置和表单，再创建不可变任务。发布与开关提交后主动失效 Redis；live SQL 以一个 CTE 同次读取变更信号。
2. 复用凭据加密，正式修订以自身 ID 为加密上下文。探测只在事务外执行，回锁检查版本与草稿 ID。探测额度按管理员在数据库中与尝试审计一同记录，覆盖多个 API 进程。重新封装只改变密文。独立 core 迁移不依赖 Faka 表，任务修订 FK 使用独立并发索引。
3. Worker 以 Order → Job 顺序认领，再事务外验证原始报文，以租约令牌写回。processing 只登记首次受理；未知保留冻结，确定未生效才退款。事务内调用已有履约入口，交付、扣款和状态同时提交或回滚。取消和退款按持久化归属定向派发，独立触发 Faka 全局权益订阅。
4. 人工核对与自动写回共享 Order → Job 锁序；通过收据幂等约束与 CAS 决定唯一结果。远端迟到成功只留证据和撤销告警。后台日志只保存审计标识和必要证据，交付正文只写交付记录。
5. Milestone 2 使用 Milestone 1 已建立的 DTO，通过后台和买家页面覆盖运行流程；Milestone 1 在数据库和服务集成层验证。

## Risks / Trade-offs

网络或证据不明时任务保持冻结并进入人工核对；通过生命周期计数、脱敏 Job 错误及运营队列定位。Redis 主动失效失败时，命中复核以内容版本和不可变修订 ID 识别需要回源的商品。公开详情暴露可售状态，私密配置保留在后台。
