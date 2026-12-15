# Handoff: mobile-buyer-order-tab

- Spec / 验收：[本次变更](./proposal.md)、[实施项](./tasks.md)、本目录 specs；独立审查：见 PR 正文，APPROVE。
- 单写负责人：移动端订单入口实现，2026-12-15。分支 `feat/mobile-buyer-order-tab`，工作树 `mxpr-orders-1215`。
- 基线 PR #475 修复分支@`2bde9a8df0135c92ca2ef96252a430da934abbe1`，回归 `e577f4a88410e8042febd7e218a0f52f44743626`，实现及验证 `ca4a0f4b6d9f8c1b975a00af75a13ba69b9df6a1`。代码与固定快照一致，任务状态和交接单独提交。
- 隔离：Node 22.24.0 / npm 10.9.11；前端按锁文件离线安装。本地 Vite 5193，Playwright 拦截模拟接口。无生产流量、真实账户、订单或真实支付。

## 已完成与已批准决策

- 仅普通买家底栏改为首页 / 订单 / 积分 / 我的；注意事项计数归订单，保留未读语义、抽屉积分排行榜及管理员和商户入口。复用既有订单页，查询参数不影响高亮，保留历史恢复及充值页避让。不修改订单、钱包、鉴权和计数计算。
- 直接依赖 [#475](https://github.com/amo0114/MoNexus/pull/475) 的导航修复，提交到 develop 时会暂含其差异。独立增量从上面的 #475 SHA 计算；禁止先于 #475 合并。若前置 PR 压缩合并或修订，须重新核对基线和差异，再跑检查。

## 验证

| 命令 | 结果（退出码） | revision |
|---|---|---|
| `npm test -- src/components/BottomTabBar.test.tsx --maxWorkers=2` | 1，3 失败、7 通过；复现原排行入口、计数和选中差异 | e577f4a |
| `npm test -- src/components/BottomTabBar.test.tsx src/App.navigation.test.tsx src/components/ui/FluidSegmentedControl.test.tsx src/components/ui/StatusPage.test.tsx src/pages/LeaderboardPage.test.tsx src/pages/OrdersPage.session.test.tsx --maxWorkers=2` | 0，47/47 | ca4a0f4 |
| `npm run build`、`npm run lint`、`git diff --check` | 均 0；lint 为 63 个已有警告 | ca4a0f4 |
| `openspec validate mobile-buyer-order-tab --strict` | 0 | ca4a0f4 |

按仓库 e2e:mobile-island 的测试文件及隔离配置运行，本地仅临时替换可用浏览器路径及端口：Chromium 158 全组 27/27，WebKit 26.5 聚焦订单跳转、历史、两种充值视口、管理员排行 4/4。使用模拟 API；依赖后端的 leaderboard 主套件由 CI 跑。

补充构建产物触屏对照：Chromium 和 WebKit 各 320 / 375 / 390 / 430 四宽，买家订单角标（含 99+）、抽屉排行、订单、积分明细、我的、历史返回均可达。与 e2e/leaderboard.spec.ts 同样关闭动画时，排行条与底栏间距符合断言。开启动画时存在如下旧问题，不能将该结果概括为全场景无遮挡。

## 独立复核、风险与下一步

- 独立只读复核 `2bde9a8..ca4a0f4` 为 APPROVE；TypeScript、7 个路由匹配、JSDOM 入口/角标/角色/返回和差异核对通过。独立复跑 Vitest 因只读环境临时目录失败，未到断言；以上自动化套件使用执行者实际日志。
- **存量问题（本 PR 范围外）**：`src/pages/LeaderboardPage.tsx` 外层 fade-in 残留 transform，导致“我的排名”固定条跟随列表。原版 develop 与本版 390×844 均能复现：10 行模拟数据，当前用户排名 57，动画后排名条纵坐标 869–949，底栏顶 768.875；关闭动画后 672–752，位置正常。排行榜入口可达。应单独调整固定条的祖先层级，并用开启动画的回归验证；未在本次导航改动中修改排行榜页面。
- 未使用真机 Safari 或真实服务。待 run-e2e、CI OK、前置 #475 处理及 Owner 审核；不要自动合并或部署。
