# Handoff: frontend-loading-and-fallback-states

- Spec / 契约: `openspec/changes/frontend-loading-and-fallback-states/`（`openspec validate frontend-loading-and-fallback-states --strict` 通过，exit 0）
- 审查记录:
  - P0 独立审查（GPT `codex/gpt-6.2-sol`）：三轮复核后通过（`50055198` 全部 P0/P1/P2 findings 关闭）
  - P1 独立审查（GPT `codex/gpt-6.2-sol`）：`4cb28bbb` 仅余 1 条 P1（`theme-boot.js` 404/陈旧缓存时主样式未激活），已在 `0281d72b` 修复并经生产 `dist/` Chromium 实测验证；待随本轮终审一并复核
  - P2 独立审查：待本轮终审（审查范围 `4cb28bbb..HEAD`）
- 写入负责人: Antigravity 主 Agent（更新时间 2026-12-09）
- 分支 / worktree: `feat/frontend-loading-and-fallback-states` / `/root/projects/MoNexus-new`
- Base: `origin/develop@4c6d086a`；已验证 revision: `b96ad42dd182205c129ce41ec0fd757818868984`（工作区干净）
- 隔离资源: 无测试库与外部容器变更；仅本地前端构建、Vitest 与临时静态 `dist/` Chromium 冒烟进程（运行完即关闭）

## 已完成（附证据）

- **OpenSpec 规格提案与严格校验** — `fba96511`；`openspec validate frontend-loading-and-fallback-states --strict` (exit 0)
- **P0（统一状态页原语、路由 404、权限门禁、安全登录回跳、邀请凭据隔离、Sentry 脱敏、高误导性错误语义修复）** — `0bca01f0`、`40f356e6`、`143b6ede`、`50055198`；GPT 独立审查全部闭环通过
- **P1（严格 CSP 四主题冷启动 Boot Loader、非阻塞生产主样式与缺失/陈旧脚本兜底、双层 ErrorBoundary、Chunk 一次性恢复与原始值拒绝包装、路由占位与 Reduced-Motion 对齐）** — `89359dd4`、`e73cecb6`、`4cb28bbb`、`0281d72b`；`0281d72b` 已通过 `bootLoader.test.ts` (6/6) 及生产 `dist/` Chromium 实测（`theme-boot.js` 404 与旧版脚本均激活 `media="all"` 且商品详情主区 `paddingLeft=32px`）
- **P2（业务页面加载态、错误重试、快照保留与局部懒加载补齐）** — `b96ad42d`
  - 4.1 商城首屏/追加错误重试（保留已加载商品与并发 epoch 保护）、通知追加失败就地重试、榜单手动刷新保留快照与截止时间；新增 `StorePage.test.tsx` / `LeaderboardPage.test.tsx` / `NotificationsPage.test.tsx` 用例
  - 4.2 个人中心订单/会员等级独立分区重试与骨架屏、充值配置与充值历史错误重试（不再误报空态）、工单列表与详情骨架/404 区分/工单与会话防竞态、商家客服工作台自检重试与 `StaffSheet`/`ConversationSheet` 报错不再卡死 Spinner；扩展对应单测
  - 4.3 商家经营数据分块报错重试、待办/评价/编辑页/创建向导/推广中心替换整区裸 Spinner 为骨架屏与可重试错误态、`AdminPage`/`OptionalFulfillmentPanel`/`Layout` 消除 `Suspense fallback={null}`、`LegalDocumentPage` 按 slug 渲染期隔离防切换串文并支持重试、`VerifyEmailPage`/`BanAppealPage` 补齐可访问状态标签与瞬态错误重试；新增 `LegalDocumentPage.test.tsx`

## 待完成

- 完成最终独立审查（覆盖 `0281d72b` P1 尾项 + `b96ad42d` P2 全量改动）并闭环任何 finding
- 经 Owner 明确授权后 push 分支并创建带 `run-e2e` 标签的 PR 至 `develop`，等待 GitHub Actions `CI OK`
- 合并后执行 `openspec archive frontend-loading-and-fallback-states` 并在 `docs/specs/INDEX.md` 登记 `product-commerce-v2/spec.md` §6.2 替代说明

## 已批准的设计决策

- 访客访问商品 404 继续保持防枚举统一提示“登录后查看商品”，取代历史 `docs/specs/product-commerce-v2/spec.md` §6.2 — Owner 确认（见 `proposal.md`）
- 受保护路由登录后 `location.state.returnTo` 严格白名单回跳、`/merchant-support/join` 一次性内存凭据交接、PayPal 订单绑定恢复信号纳入 P0 — Owner 确认（见 `proposal.md`、`design.md`）
- 仅做前端 SPA 路由 404，不修改 `nginx.conf`、Docker 或后端 API — Owner 确认（见 `proposal.md`）

## 风险与阻断

- 当前本地环境未配置 `TEST_DATABASE_URL`，无法运行依赖数据库的后端测试与完整 Playwright E2E 套件（任务 5.2 中的 DB 端到端部分需在带 `run-e2e` 标签的 PR CI 中运行）
- `scripts/check-frontend-bundle-budget.mjs` 存在存量全局阈值（150 KiB gzip vs 当前 118 个前端产物总计 1007.21 KiB gzip），为既有仓库配置，非本分支引入

## 验证记录

| 命令 | 结果（exit code） | revision |
|---|---|---|
| `npm test`（Vitest 全量：277 files, 2262 tests） | 0（277/277 files, 2262/2262 tests） | `b96ad42d` |
| `npm run check:architecture` | 0 | `b96ad42d` |
| `npm run test:architecture` | 0（22/22） | `b96ad42d` |
| `npm run check:migrations` | 0（2/2） | `b96ad42d` |
| `npm run check:nginx` | 0 | `b96ad42d` |
| `npm run build`（`tsc -b && vite build`） | 0 | `b96ad42d` |
| `openspec validate frontend-loading-and-fallback-states --strict` | 0 | `b96ad42d` |
| 生产 `dist/` Chromium 冒烟脚本（缺失/旧版 `theme-boot.js` 激活主 CSS、访客 404、四主题冷启动品牌标、`reduced-motion`） | 0 | `b96ad42d` |

## 未运行 / 无法验证

- `DATABASE_URL="$TEST_DATABASE_URL" npm run verify:quick` 与 `npm run e2e` / `npm run e2e:legal` — 当前环境未设置 `TEST_DATABASE_URL` 且未启动测试数据库与后端服务；须在 PR CI（带 `run-e2e` 标签）运行
- 真实支付渠道端到端回调 — 需沙箱/预发环境独立验证

## 下一步

- 发起最终一轮独立审查（`4cb28bbb..HEAD`），确认无 P0/P1 后向 Owner 汇报并请求 push / 创建带 `run-e2e` 标签 PR 的明确授权。
