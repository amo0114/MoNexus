# Handoff: profile-order-preview

- 契约：[profile-order-preview.contract.md](profile-order-preview.contract.md)
- 写入负责人：OpenAI Dot（2026-12-17）。从 `develop@644a9ea` 的阶段一 `4267a5d` 同分支继续；本文件所在提交为第二阶段；尚无独立审查及 CI。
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

未实测 iPhone 真机、线上实际订单、CI 或独立评审；不以 fixture 代替生产性能数据。回滚第二阶段的提交即可恢复原筛选与请求逻辑，保留阶段一布局。无数据库迁移。
