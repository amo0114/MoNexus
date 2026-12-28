# Handoff: fix-debt-disclosure-probe-codeql

- **Spec / 契约**: [`docs/handoffs/fix-debt-disclosure-probe-codeql.contract.md`](fix-debt-disclosure-probe-codeql.contract.md)
- **审查记录**: 待 Astra R1 独立代码复审（固定提交快照）
- **写入负责人**: Antigravity（更新时间 2026-12-28）
- **分支 / worktree**: `fix/debt-disclosure-probe-codeql` / `/root/projects/worktrees/fix-debt-disclosure-probe-codeql`
- **Base**: `origin/develop@053d897cbb0c418acf355ea2edbb77e4278c86e7`
- **隔离资源**: 独立可丢弃 PostgreSQL 16 Docker 容器 `monexus-test-debt-cleanup`（`127.0.0.1:55439`，测试库 `monexus_test_debt`；终态交付前清理容器）

## 已完成（附证据）

1. **小债 1：售后工单页 `aiDisclosureVersion` 2D 可视区门禁补齐**
   - 将售前已有 2D 可见性门禁抽至 [`src/utils/viewportVisibility.ts`](../../src/utils/viewportVisibility.ts) 的 `isDisclosureBannerActuallyVisible`（新增后台标签页 `document.visibilityState === 'hidden'` 拦截），供 [`src/components/preSales/PreSalesChatPanel.tsx`](../../src/components/preSales/PreSalesChatPanel.tsx)、[`src/pages/SupportTicketPage.tsx`](../../src/pages/SupportTicketPage.tsx)（独立 `<1024px` 与桌面工作区 `>=1024px` 双布局分支）及 [`src/pages/SupportNewPage.tsx`](../../src/pages/SupportNewPage.tsx) 共用。
   - 售后页在发送/提交时刻即时判定 `disclosureBannerRef.current` 真实可见性，不可见时省略 `aiDisclosureVersion` 走人工路径。
   - 新增/扩充单测：[`src/utils/viewportVisibility.test.ts`](../../src/utils/viewportVisibility.test.ts)、[`src/pages/SupportTicketPage.test.tsx`](../../src/pages/SupportTicketPage.test.tsx)、[`src/pages/SupportNewPage.test.tsx`](../../src/pages/SupportNewPage.test.tsx)。

2. **小债 2：AI 模型探针结构化错误诊断（保留状态码与脱敏上游摘要）**
   - 新增纯基础设施模块 [`server/src/lib/ai/probeError.ts`](../../server/src/lib/ai/probeError.ts) 及单测 [`server/src/lib/ai/probeError.test.ts`](../../server/src/lib/ai/probeError.test.ts)，提供 16 KiB 有界流式错误体读取、全链路凭据/密钥脱敏（完整 Key、URL 编码、前后缀/中段/掩码回显、Bearer/`x-api-key`、常见前缀、JWT、URL 凭据与敏感查询参数、PEM、高熵长令牌、HTML 剔除、长度封顶 240 字）与精准分类（区分 `auth` / `balance` / `parameters` / `model` / `rate_limit` / `output` / `network` / `policy`，不再把 `400`/`402`/`422` 折叠为 `bad_request`）。
   - [`server/src/lib/ai/provider.ts`](../../server/src/lib/ai/provider.ts)、[`openaiProvider.ts`](../../server/src/lib/ai/openaiProvider.ts)、[`compatibleProvider.ts`](../../server/src/lib/ai/compatibleProvider.ts) 保持业务调用默认 `captureUpstreamError = false` 且 `Error.message === code`（严守 `docs/specs/ai-foundation.md` §6.2）；仅对零业务数据的模型探针（[`server/src/modules/admin/aiModelRegistry.ts`](../../server/src/modules/admin/aiModelRegistry.ts)）开启 `captureUpstreamError: true`。
   - `POST /api/admin/ai/model-registry/:id/verify` 返回结构化 `probeError`（含 `code`/`category`/`httpStatus`/`upstreamCode`/`upstreamSummary`），`AiModelChannelRegistry.probeErrorCode` 与 `AdminLog` 仅落封闭枚举/状态码/安全错误码，不持久化自由文本上游摘要；同步更新 OpenAPI 契约 [`docs/superpowers/specs/monexus-api-openapi.json`](../superpowers/specs/monexus-api-openapi.json) 及连接测试 [`server/src/modules/admin/aiSettings.ts`](../../server/src/modules/admin/aiSettings.ts)。
   - 管理端 [`src/api/adminAi.ts`](../../src/api/adminAi.ts) 与 [`src/components/admin/AdminAiModelRegistrySection.tsx`](../../src/components/admin/AdminAiModelRegistrySection.tsx) 清晰展示分类标签、HTTP 状态码、中文排障指引、已脱敏上游摘要及列表行可读错误标签，并补充前端组件测试 [`AdminAiModelRegistrySection.test.tsx`](../../src/components/admin/AdminAiModelRegistrySection.test.tsx)。

3. **小债 3：CodeQL Alert #24 存量误报根治**
   - 核实 CodeQL `js/missing-token-validation` 规则与全仓 Cookie 读取点（仅 `/api/auth` 的 4 处 `refreshToken` 读取），在 [`server/src/lib/cookies.ts`](../../server/src/lib/cookies.ts) 实现 RFC 6265 / `cookie.parse` 等价的无正则单遍历 `readRefreshTokenCookie(req)`，替换 [`server/src/modules/auth/routes.ts`](../../server/src/modules/auth/routes.ts) 与 [`server/src/modules/auth/controller.ts`](../../server/src/modules/auth/controller.ts) 的 `req.cookies` 读取，并移除 [`server/src/app.ts`](../../server/src/app.ts) 的全局 `app.use(cookieParser())`，零行为改变。
   - 新增单测 [`server/src/lib/cookies.test.ts`](../../server/src/lib/cookies.test.ts) 与集成回归 [`server/src/__tests__/refresh-token-wiring.test.ts`](../../server/src/__tests__/refresh-token-wiring.test.ts)。

4. **红线守卫**
   - 未触碰 `AiDisclosureBanner.tsx`、已读回执/800ms dwell/水印逻辑、支付/充值开关、`prisma/schema.prisma`、迁移、CI workflow、Dockerfile 或依赖版本。

## 待完成

- 提交 R0 快照并由 Astra（`gpt-6.3-astra` `high+priority`）完成独立代码复审至 `APPROVE`。
- 推送分支并创建 `base: develop` 独立 PR（带 `run-e2e` 标签），核对 GitHub Actions CI（含 CodeQL 确认 Alert #24 消除与全量 E2E）逐项全绿。
- 清理本地临时 PG16 容器并停等 Owner 批准合入 `develop`。

## 已批准的设计决策

- 全部范围、红线与验收见 [`docs/handoffs/fix-debt-disclosure-probe-codeql.contract.md`](fix-debt-disclosure-probe-codeql.contract.md)。

## 风险与阻断

- 当前无阻断；CodeQL Alert #24 消除状态需在推送 PR 后以 GitHub Code Scanning / CodeQL 检查结果做最终核实。

## 验证记录（提交前 R0 工作区）

| 命令 | 结果（exit code） | 备注 |
|---|---|---|
| `NODE_OPTIONS="--max-old-space-size=4096" npm run build` | PASS (0) | 前端 `tsc -b` + `vite build` |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | PASS (0) | 后端 `tsc` + `check:build` |
| `npm run lint` | PASS (0) | 0 errors，64 warnings（<= 65 上限） |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | PASS (0) | 23/23 架构单测、Compose/边界/OpenAPI 与迁移安全全过 |
| `NODE_OPTIONS="--max-old-space-size=4096" npm test` | PASS (0) | **335/335 测试文件，3,080/3,080 用例全通过** |
| 14 套受影响后端单元与 PG16 集成套件（`probeError`, `openaiProvider`, `compatibleProvider`, `cookies`, `ai-model-channel-registry`, `admin-ai-settings`, `refresh-token-wiring`, `auth`, `auth-sessions`, `auth-tokens`, `auth-mfa`, `auth-identity-foundation`, `registration-auth-flow`, `support-after-sales-ai`） | PASS (0) | 隔离 PG16 容器 **14/14 文件、197/197 用例全通过**（含 OpenAPI strict 校验）；追加非 `sk-` 掩码单测后复跑 `probeError.test.ts` 6/6 通过 |

## 未运行 / 无法验证

- Playwright 浏览器 E2E、全量 6-shard 后端套件、真实 Redis/MinIO 集成与 GitHub CodeQL 扫描将在带 `run-e2e` 标签的 PR CI 中完整执行并逐项核实。

## 下一步

- 提交当前快照，发起 Astra R1 独立代码复审。
