# Handoff: mobile-store-quick-filters

- Spec / 验收：[本次变更](./proposal.md)、[实施项](./tasks.md)、本目录 specs；独立审查：见 PR 正文，APPROVE。
- 单写负责人：移动端首页筛选实现，2026-12-15。分支 `feat/mobile-store-quick-filters`，工作树 `mxpr-find-1215`。
- 基线 develop@`0611a8ed4e093cc97e1c3fc266001af9d7787c0d`，回归 `0bf6d2358ad0e68d8c59a4203fb9f492723d12a8`，实现及验证 `d0b81142bf0841d59ddc83c62fcb1251f5228aad`。代码与固定快照一致，任务状态和交接单独提交。
- 隔离：Node 22.24.0 / npm 10.9.11；前端按锁文件离线安装。本地构建产物，Playwright 拦截模拟接口。无生产流量、真实账户、订单或真实支付。

## 已完成与已批准决策

- 保留搜索、分类、封面、双列与原筛选含义。移动端首行有货 / 可兑 / 筛选 / 排序，访客不出现可兑。抽屉保留商家范围和即时交付；复用既有排序和复位行为。
- 桌面沿用原工具栏与列表。无接口、缓存、价格或业务逻辑调整。

## 验证

| 命令 | 结果（退出码） | revision |
|---|---|---|
| `npm test -- src/pages/StorePage.test.tsx -t 'mobile quick filters' --maxWorkers=2` | 1，新增两组均失败，旧版无紧凑筛选与筛选抽屉 | 0bf6d23 |
| `npm test -- src/pages/StorePage.test.tsx src/pages/StorePage.seller-scope.test.tsx src/components/store/ src/components/catalog/CategorySlidingNav.test.tsx --maxWorkers=2` | 0，61/61 | d0b8114 |
| `npm run build`、`npm run lint`、`git diff --check` | 均 0；lint 为 63 个已有警告 | d0b8114 |
| `openspec validate mobile-store-quick-filters --strict` | 0 | d0b8114 |

Chromium 158 与 WebKit 26.5 各 12 组共 24/24，宽度 320 / 360 / 375 / 390 / 393 / 402 / 412 / 430 切换筛选、店铺、排序、复位与核验双列；320 与 390 访客，768 及 1280 与基线相比工具栏文案、元素几何均一致。

额外在两个内核分别做 390 → 800 → 320 跨断点切换：选中开发工具、搜索 API、叠加库存 / 可兑 / 平台筛选，切回手机后重置，只保留分类和搜索，两次均通过。初次探针将模拟首分类编号误写为 cat-1，改用真实 fixture 的 cat-0 后重跑；无产品改动。

## 独立复核、风险与下一步

固定 `0611a8e..d0b8114` 复核为 APPROVE。核实商品缓存、身份、条件与重置链路，检查保护路径差异和四个变更 TSX 的 ESLint 均通过。审查者核查了测试日志，其独立 Playwright 启动因只读目录受阻；上述浏览器结果为执行者独立实跑。之后只更新交接和任务状态。

未使用真机 Safari 或真实服务。纯前端商城筛选不触及关键交易旅程，不额外开启全量 E2E；下一步等待 CI OK 和 Owner 审阅，不自动合并或部署。
