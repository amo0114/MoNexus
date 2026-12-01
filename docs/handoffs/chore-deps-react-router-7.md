# Handoff: chore-deps-react-router-7

- 契约见 [chore-deps-react-router-7.contract.md](chore-deps-react-router-7.contract.md)。Owner 于 2026-12-01 的本任务交接授予本地实施、验证与提交权限。
- 审查待独立会话执行。写入负责人为 GPT Codex，更新日期 2026-12-01。
- 分支 `chore/deps-react-router-7`，工作树 `/root/projects/worktrees/monexus-deps-react-router-7`。
- 基线 `origin/develop@1d3d64c5c109844d609ed9c3bbd9b83fd8901491`。升级提交 `a6ba19725f7b14be246979e759674346c5f741a0`，最终验证代码提交 `51df379d3cfe3deab7ef37b4b9602a6db77f1ea7`。最终 HEAD 为本交接的文档提交，可用 `git log -1 --format=%H -- docs/handoffs/chore-deps-react-router-7.md` 定位。
- 隔离资源为 `monexus-deps-react-router-tests`、数据库 `monexus_test_deps_react_router`、Postgres `127.0.0.1:43274`、定向 Chromium 前端 `43271` 和充值 fixture API `43272`。移动套件独占空闲端口 `5192`，API 全由浏览器拦截。容器和临时服务均已停止。

## 已完成

- 根目录的 react-router-dom 与其传递依赖 react-router 从 6.30.6 升到 7.18.7。React/React DOM 18.3.1、Vite 6.4.6、React 插件 4.7.0 解析无冲突。两项 v6 公告 GHSA-wrjc-x8rr-h8h6 与 GHSA-337j-9hxr-rhxg 的修复界线为 7.18.0。GitHub Advisory API 对两个新的确切版本均返回零条未撤回的已审阅公告，远端 Dependabot 状态待合入后刷新。
- 对照 v6→v7 迁移指南核对 src 的路由定义和导航调用。App 使用声明式 BrowserRouter，未使用 data loader、fetcher、form method、SSR hydration 或 action revalidation。商家 splat 页以绝对目标或显式 pathname 导航，订单详情和分类申请继续由 pathname 派生。评价、工单、订单、账户、店铺和工作台的查询参数更新仍位于各自路由，充值安全回跳沿用商品路径白名单。惰性组件位于模块作用域，Suspense RouteFallback 继续用 matchPath 选形态。检查登录/MFA、余额不足与下单成功、充值结果、工单及评价导航后，现有生产代码无须适配。
- 移动可访问性套件首轮深色、单独复跑浅色各出现一次相同超时。截图和 axe 扫描之间越过通知默认 8 秒寿命，之后定位焦点按钮超时。将布局验收的测试通知寿命绑定到用例超时时间，生产计时和队列用例仍使用原有行为。修正后完整移动套件 15/15 通过。

## 验证记录

Node 22.23.1 / npm 10.9.8。全量前端单测、lint、构建、定向浏览器对应升级提交的应用内容。移动套件与最终架构检查对应测试修正提交。

| 命令 | 退出码与结果 |
| --- | --- |
| `git worktree add --no-track -b chore/deps-react-router-7 /root/projects/worktrees/monexus-deps-react-router-7 origin/develop` | 0 |
| `npm install --save-exact --package-lock-only --ignore-scripts --no-audit --no-fund react-router-dom@7.18.7`、`npm ci --no-audit --no-fund` | 均为 0 |
| `npm ls react react-dom react-router react-router-dom vite --depth=1` | 0，无 peer 冲突 |
| `npm test` | 0，252 文件 2040 项通过，stderr 有 jsdom XHR AggregateError |
| `npm run lint`、`npm run build` | 均为 0，lint 0 错误 63 告警，构建有分包提示 |
| `npm run e2e:mobile-island` | 修正前两次退出 1，各 14/15，修正后退出 0，15/15 |
| `npm --prefix server ci --no-audit --no-fund`、`npm --prefix server run db:generate`、`DATABASE_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy` | 均为 0，137 条迁移，供充值 E2E |
| `CI=1 E2E_BASE_URL=http://127.0.0.1:43271 RECHARGE_E2E_API_PORT=43272 npm run e2e -- e2e/auth-session-completion.spec.ts e2e/recharge-payment-routing.spec.ts --workers=1 --retries=0 --trace=off` | 0，Chromium 3 项 |
| `npm run test:architecture`、`npm run check:architecture` | 修正前后均为 0，架构测试 22 项 |
| `git diff --check`、`git diff --cached --check`、`git diff --check origin/develop..HEAD` | 均为 0 |
| `docker stop monexus-deps-react-router-tests` | 0，容器状态 exited |

## 待完成

独立审查后由 Owner 决定推送及创建带 `run-e2e` 的 PR。全量主套件和 GitHub CI 未运行。额外 Chromium 跑了账号状态切换、MFA 并发和充值跳转，结账、工单和评价的完整跨端旅程留给 PR CI 门禁。
