## Why

买家回访取货需要经过个人中心或菜单。把既有订单页直接放入买家底栏，同时保留积分、我的和菜单中的排行榜。

## What Changes

普通登录买家底栏依次为首页、订单、积分、我的；订单提醒归到订单。准确匹配订单页并保留浏览器返回、充值表单避让和其他角色入口。

## Capabilities

### New Capabilities

- `mobile-buyer-order-tab`：买家订单快捷入口。只规定新增的移动快捷入口，不接管商品、订单等存量领域主规格。

## Impact

范围：仅 `src/components/BottomTabBar.tsx`、`src/utils/routeMatch.ts`、对应前端单测、`e2e/mobile-chrome.spec.ts` 与 `e2e/leaderboard.spec.ts` 既有导航旅程及本变更文档。禁止修改订单接口、交付、授权、角标数据源、付款或桌面导航。 无新增交易、授权、并发、幂等、时间或后台任务行为。禁止修改依赖、CI 和部署。
