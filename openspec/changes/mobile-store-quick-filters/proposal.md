## Why

原手机筛选横排把卖家放在最前，常用的有货与积分可兑在 390px 下被挤出首屏；排序仍需要随时可达。

## What Changes

仅在手机上调整已有筛选入口。沿用当前搜索、分类、封面、双列商品、排序、登录态、空态、列表恢复与服务端参数。

## Capabilities

### New Capabilities

- `mobile-store-quick-filters`：移动筛选快捷入口。只规定新增的移动快捷入口，不接管商品、订单等存量领域主规格。

## Impact

范围：`src/pages/StorePage.tsx`、`src/components/store/` 内快捷筛选与排序展示、相关单测及本变更文档。禁止修改桌面视觉、商品卡、服务端、筛选语义和推广规则。 无新增交易、授权、并发、幂等、时间或后台任务行为。禁止修改依赖、CI 和部署。
