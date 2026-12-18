# Handoff: profile-order-preview

- 契约：[profile-order-preview.contract.md](profile-order-preview.contract.md)
- 原实施：OpenAI Dot（2026-12-17）。PR [#487](https://github.com/amo0114/MoNexus/pull/487) 基于 `develop@644a9ea`，阶段一 `03590c3`，阶段二 `eb3262a`。下文“实测”为原实施记录。
- 隔离：仅本地构建、合成账户/订单；浏览器只连本地 SPA，GET 由 fixture 提供。无生产数据、业务写操作、后端接口改动、缓存、PWA 或工作流变更。

## 行为和审查重点

- URL 决定个人中心分段。只有订单分段已打开并有当前会话才加载列表；资产及设置不读列表，独立的全局订单提醒计数保持不动。
- 首次全部不用计算全量统计，GET `/api/orders?page=1&pageSize=5`；进行中、已交付仅选中才通过 `/api/orders/page` 取相应状态第一页 5 笔。与完整订单页复用标签和服务端口径，待处理、处理中、争议均在「进行中」。筛选不受旧个人页最新 20 笔边界影响；完整列表链接进入相同筛选。全部预览达到 5 笔时只显示一般入口，不宣称一定还有或显示假总量。
- 筛选行在未加载、失败和空态均可操作。旧请求结果以会话、筛选、请求代次和 Effect 生命周期隔离；同会话离开再进保留选择但重新请求，换会话重置。「重试」及详情操作后刷新都复用当前读取路径。本次不改变履约或售后动作及鉴权实现。

## 实测

| 命令 / 环境 | 结果 |
| --- | --- |
| `npm test -- src/pages/ProfilePage.logout.test.tsx --maxWorkers=2`，阶段一 + 新用例（RED） | 旧页面 6 个行为用例失败、14 通过，exit 1 |
| `npm test -- src/pages/ProfilePage.logout.test.tsx --maxWorkers=2`（GREEN） | 20/20，exit 0 |
| `npm test -- --maxWorkers=4`（第二阶段完整复验） | 299 个文件、2,579/2,579，exit 0。初次和构建并行时后台商品文件 5 例失败；该文件单独复验 10/10，完整复验无失败。未改后台。 |
| `npm run build -- --outDir ../stage2-built`（Node 22.23.1 / npm 10.9.8） | 类型检查和生产构建通过，exit 0 |
| Playwright Chromium（320/390/768/1280px，及 390px 访客） | 设置、资产及访客无订单列表请求；默认 5 笔、旧处理中和争议、模拟 503 后按当前筛选重试、交错响应、切出/返回及订单中心深链均通过。加载和回填期间筛选行同位置；无页级横向溢出。 |
| Playwright WebKit 26.4（390/1280px，Linux WPE） | 同上登录流程与几何断言通过。它不是 iPhone/系统 Safari 真机。 |
| `git diff --check` / 独立干净工作树补丁检查 | 源变更空白检查；交付仅阶段二及阶段一+二两个版本。 |

原实施未实测 iPhone 真机、线上实际订单、CI 或独立评审；不以 fixture 代替生产性能数据。回滚第二阶段的提交即可恢复原筛选与请求逻辑，保留阶段一布局。无数据库迁移。

## 2026-12-18 二轮接管

- Codex 在 `fix/profile-stable-loading-slots` 单写。Owner 本轮授权修复并推送原 PR 分支。首轮 Muse 已审，GitHub API 核实 `eb3262a` 的 CI OK 成功。新提交须由 Muse 复核并重查 CI。
- 统一经验条与头像卡的本阶百分比和读屏文案，订单预览使用五行弹性骨架并接近空态高度。保留原首屏最小高度，短内容会有留白。按 `openspec/specs/web-route-loading/spec.md` 补具名签到与足迹加载状态，详情更新后刷新保留同筛选快照，失败可重试。切换筛选或会话仍隔离。
- Node 22.22.0、npm 10.9.4，无数据库或外部业务接口。验证对象为 `eb3262a` 加本提交源改动。`npm test -- src/components/UserAvatarHoverCard.test.tsx src/components/profile/ExperienceProgressBar.test.tsx src/components/profile/ProfileOrdersPanel.test.tsx src/pages/ProfilePage.logout.test.tsx src/components/checkin/CheckinCard.test.tsx src/components/ui/RouteFallback.test.tsx --maxWorkers=2` 修前新增用例 4 失败（exit 1），修后含足迹重试共 117/117（exit 0）。`npm run build` 和 `git diff --check` 均 exit 0。改动文件 ESLint exit 0，热图原有依赖警告一处。
- 未运行全量 E2E 或真机验收。本轮未改后端及交易。复核重点为同筛选刷新失败、切账号、临界经验值与空态。
