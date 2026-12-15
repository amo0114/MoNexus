# 任务契约：恢复移动端「我的排名」吸底定位

- 2026-12-15，Owner 确认单独修复排行榜开启动画时浮条随页面滚动的问题。授权在独立分支 `fix/mobile-leaderboard-rank-anchor` 实现、测试并提交 PR 至 `develop`；不合并、不部署、不操作其他 PR。
- 基线 `develop@0611a8ed4e093cc97e1c3fc266001af9d7787c0d`。沿用 `docs/specs/points-leaderboard.md` §3 / §5、`src/pages/leaderboard/MyRankBar.tsx` 和 `src/pages/LeaderboardPage.tsx` 的现有吸底约束；不引入新产品行为。
- 允许路径：`src/pages/LeaderboardPage.tsx`、`e2e/mobile-chrome.spec.ts` 的隔离浏览器回归及本契约、同名交接。只调整浮条和入场动画的层级，不改动全局动画、导航、排行榜数据/请求/身份、积分、依赖、配置或部署。

## 验收

1. 默认动画开启，手机上「我的排名」完整位于视口，底栏显示时不重叠；滚动到中段底栏收起时仍贴近屏底，继续滚动不漂移，回滚后重新让开底栏。不能通过关闭动画或改全局样式解决。
2. 保留本人行进入视口时浮条收起、窄屏安全区、平板显示和桌面统计卡规则。无额外数据访问、业务或服务端改动。
3. 先验证修前失败，再跑 Chromium 和 WebKit 模拟视口、既有相关测试、构建、lint 与差异检查。只用模拟账户和本地夹具，不操作生产或真实交易。
