## Why
详情页售前弹窗把所有套餐描述成即时发放，还提供未经证实的客服渠道、时间与认证。手机上需先经过套餐才能了解售卖方。用户要求修复这些体验，并区分已返回推荐的来源。

## What Changes
- 以当前套餐和公开售卖方投影为准，三端统一交付、售后与 FAQ 语义；只连接实际存在的站内入口。
- 标题下先显示可证实的售卖方和店铺口碑；商品评分独立。
- 只拆分服务端有序推荐的连续分组，证据不足时保留「相关推荐」。

## Capabilities
### New Capabilities
- `pdp-seller-guidance`: 详情页展示、焦点与推荐分组。

### Modified Capabilities
无。

## Impact
仅前端与测试。既有设计依据见 docs/specs/product-detail-polish.plan.md、product-detail-recommendations.plan.md 和 recommendation-events.plan.md。无 API、新依赖、认证或数据迁移；不改交易、库存、结算、权限、后台、工作流或部署，不增客服渠道、收藏、推荐请求或埋点。AGENTS.md 中资金事务、幂等、归属 404、锁序、业务时间和定时任务约束均不触及。
