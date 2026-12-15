## Context

Owner 于 2026-12-15 批准继续移动端评审中的本项改造。基线 `2bde9a8df0135c92ca2ef96252a430da934abbe1`，仅授权独立分支 `feat/mobile-buyer-order-tab` 的实现、测试、推送及 PR 至 develop，不合并、不部署、不接生产或真实交易。

## Goals / Non-Goals

普通登录买家底栏依次为首页、订单、积分、我的；订单提醒归到订单。准确匹配订单页并保留浏览器返回、充值表单避让和其他角色入口。 仅 `src/components/BottomTabBar.tsx`、`src/utils/routeMatch.ts`、对应前端单测、`e2e/mobile-chrome.spec.ts` 与 `e2e/leaderboard.spec.ts` 既有导航旅程及本变更文档。禁止修改订单接口、交付、授权、角标数据源、付款或桌面导航。

## Decisions

复用 #475 的无匹配选项语义、`/recharge` 内联导航和精确路由匹配。`/orders` 包括带筛选或聚焦参数的路径，不匹配未知子路由；重复点击当前订单页不清参数。积分仍使用原明细面板，排行榜沿用 `MobileNavDrawer`。`docs/specs/mobile-ui-polish.md` 的角色化约束与 `docs/specs/points-leaderboard.md` 的展示、授权规则均保留。基于 #475 的固定提交叠加，先由 Owner 处理 #475，再检查此 PR 的剩余差异。

## Risks / Trade-offs

核对触屏可达性、窄屏溢出、身份切换与返回路径。只重排既有页面入口，不改变写路径、状态机、锁、幂等、失败恢复、交易回滚或资源权限。出现回归时独立撤回本变更即可，不依赖数据库操作。
