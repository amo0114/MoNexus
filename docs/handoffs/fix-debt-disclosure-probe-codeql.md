# Handoff: fix-debt-disclosure-probe-codeql

- **Spec / 契约**: [`docs/handoffs/fix-debt-disclosure-probe-codeql.contract.md`](fix-debt-disclosure-probe-codeql.contract.md)
- **审查记录**:
  - **R1 (`053d897c..7e6a230e`)**: `REQUEST_CHANGES`（1 P0 / 4 P1 / 3 P2）— [Astra 代码 R1 独立复审（053d897c..7e6a230e）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ace32ac2d-c3cb-46db-b3e1-795b5ccd30d1%3Adelegate-task%3Aastra-code-review-r1-7e6a230e)
  - **R2**: 待本次 R1 修复快照提交后发起 Astra R2 独立复审
- **写入负责人**: Antigravity（更新时间 2026-12-28）
- **分支 / worktree**: `fix/debt-disclosure-probe-codeql` / `/root/projects/worktrees/fix-debt-disclosure-probe-codeql`
- **Base**: `origin/develop@053d897cbb0c418acf355ea2edbb77e4278c86e7`
- **隔离资源**: 独立可丢弃 PostgreSQL 16 Docker 容器 `monexus-test-debt-cleanup`（`127.0.0.1:55439`，测试库 `monexus_test_debt`，tmpfs PGDATA；终态交付前清理容器）

## 已完成（附证据）

1. **小债 1：售后工单页 `aiDisclosureVersion` 2D 可视区门禁补齐**
   - 将售前已有 2D 可见性门禁抽至 [`src/utils/viewportVisibility.ts`](../../src/utils/viewportVisibility.ts) 的 `isDisclosureBannerActuallyVisible`（涵盖 `occludedByModal`、后台标签页 `document.visibilityState === 'hidden'`、CSS 可见性、真实布局下 `visualViewport` + 全部裁剪祖先的正面积 2D 交集，以及 9 点 `elementsFromPoint`/`elementFromPoint` + `pointer-events: none` 视觉遮挡检测），供 [`src/components/preSales/PreSalesChatPanel.tsx`](../../src/components/preSales/PreSalesChatPanel.tsx)、[`src/pages/SupportTicketPage.tsx`](../../src/pages/SupportTicketPage.tsx)（独立 `<1024px` 与桌面工作区 `>=1024px` 双布局分支）及 [`src/pages/SupportNewPage.tsx`](../../src/pages/SupportNewPage.tsx) 共用。
   - 补齐售后回复（`SupportTicketPage.tsx`）与新建订单会话（`SupportNewPage.tsx`）的结果未知重试幂等协调：保留原始 `Idempotency-Key` 与 `aiDisclosureVersion` 快照；告知条可见性变化时先通过权威接口核对服务端提交结果，已提交则清理草稿不重复发送，未提交且告知条不可见时不静默换键也不以同一键发不同请求体，原人工路径保持原键与省略版本重放。
   - 新增/扩充回归单测：[`src/utils/viewportVisibility.test.ts`](../../src/utils/viewportVisibility.test.ts)、[`src/pages/SupportTicketPage.test.tsx`](../../src/pages/SupportTicketPage.test.tsx)、[`src/pages/SupportNewPage.test.tsx`](../../src/pages/SupportNewPage.test.tsx)。

2. **小债 2：AI 模型探针结构化错误诊断（保留状态码与脱敏上游摘要）**
   - 纯基础设施模块 [`server/src/lib/ai/probeError.ts`](../../server/src/lib/ai/probeError.ts) 及单测 [`server/src/lib/ai/probeError.test.ts`](../../server/src/lib/ai/probeError.test.ts)：
     - 16 KiB 有界流式读取（`readBoundedErrorBodyText`）支持在途 `AbortSignal` 立即唤醒取消流并安全释放 reader 锁；
     - 全链路凭据脱敏：覆盖完整 Key、URL 编码、步长 1 全部起始位置（含奇偶偏移）连续子串片段、掩码回显、Bearer/`x-api-key`、常见前缀、JWT、URL 凭据与敏感查询参数、PEM、高熵长令牌、HTML 剔除、控制字符剥离与 240 字封顶；
     - 新增持久化审计封闭白名单 `sanitizeAuditUpstreamCode()`，`AdminLog` 仅落安全白名单标准上游码（未知/自定义码置 `null`），不落自由文本摘要。
   - [`server/src/lib/ai/endpoint.ts`](../../server/src/lib/ai/endpoint.ts) 新增探针专用 `createBoundedErrorAiFetch()`，在 OpenAI SDK 调用 `response.text()` 之前实施 16 KiB 流式上限并立即取消上游流（保留原地址 SSRF 校验、禁止重试与业务默认行为）。
   - [`server/src/lib/ai/provider.ts`](../../server/src/lib/ai/provider.ts)、[`openaiProvider.ts`](../../server/src/lib/ai/openaiProvider.ts)、[`compatibleProvider.ts`](../../server/src/lib/ai/compatibleProvider.ts) 保持业务调用默认 `captureUpstreamError = false` 且 `Error.message === code`（严守 `docs/specs/ai-foundation.md` §6.2）；模型探针开启 `captureUpstreamError: true`；连接探针（`probeOpenAiConnection` / `probeAnthropicConnection`）内部用有界错误体分类为封闭 `probeCode` 后丢弃自由文本，使 `POST /api/admin/ai/test` 能准确区分 OpenAI `429 insufficient_quota` 与 Anthropic `400 credit balance too low` 而不泄露原始错误体。
   - [`docs/superpowers/specs/monexus-api-openapi.json`](../superpowers/specs/monexus-api-openapi.json) 补齐 `POST /api/admin/ai/model-registry/:id/verify` 与 `POST /api/admin/ai/test` 严格响应契约；管理端共用 [`src/components/admin/aiProbeErrorLabels.ts`](../../src/components/admin/aiProbeErrorLabels.ts)，在 [`AdminAiModelRegistrySection.tsx`](../../src/components/admin/AdminAiModelRegistrySection.tsx) 与 [`AdminAiSettingsPanel.tsx`](../../src/components/admin/AdminAiSettingsPanel.tsx) 展示分类标签、HTTP 状态码与排障信息。

3. **小债 3：CodeQL Alert #24 存量误报根治**
   - 在 [`server/src/lib/cookies.ts`](../../server/src/lib/cookies.ts) 实现与原 `cookie-parser`（含 `cookie.parse` 与 `JSONCookies` 对 `j:` 前缀真假值/非法 JSON 处理）逐项等价的无正则单遍历 `readRefreshTokenCookie(req)`，替换 [`server/src/modules/auth/routes.ts`](../../server/src/modules/auth/routes.ts) 与 [`server/src/modules/auth/controller.ts`](../../server/src/modules/auth/controller.ts) 全部 4 处 `req.cookies` 读取，并移除 [`server/src/app.ts`](../../server/src/app.ts) 全局 `app.use(cookieParser())`。
   - [`server/src/lib/cookies.test.ts`](../../server/src/lib/cookies.test.ts) 新增与 `cookie-parser` 实装库的直接对照测试（普通、引号、编码、异常编码、重名、标志位、数组头及全量 `j:` JSON 变体）；[`server/src/__tests__/refresh-token-wiring.test.ts`](../../server/src/__tests__/refresh-token-wiring.test.ts) 验证端到端行为不变。

4. **Astra R1 审查意见闭环（8/8 全部修复并补回归测试）**

| 级别 | R1 发现 | 修复位置与回归测试 |
|---|---|---|
| P0 | 上游回显密钥中段未完整脱敏且可能入 `AdminLog` | `probeError.ts` 步长 1 全偏移片段集 + `SAFE_AUDIT_UPSTREAM_CODES` 白名单；`aiModelRegistry.ts` 双路径应用；`probeError.test.ts` + `ai-model-channel-registry.test.ts` 响应与 `AdminLog` 双重回归 |
| P1 | 售后回复/新建结果未知时可见性变化换幂等键导致重复发送 | `SupportTicketPage.tsx`（含 `body.trim()` 匹配）+ `SupportNewPage.tsx` 未知结果核对与保键重放；`SupportTicketPage.test.tsx` + `SupportNewPage.test.tsx` 回归 |
| P1 | OpenAI Responses 探针未在 SDK 读取前实施 16 KiB 上限 | `endpoint.ts` `createBoundedErrorAiFetch` + `openaiProvider.ts` 探针挂载；`openaiProvider.test.ts` 真实 SDK 64 KiB 流取消回归 |
| P1 | 连接探针丢弃上游错误体，余额不足误报为限流/普通错误 | `provider.ts` 封闭 `probeCode` + `openaiProvider.ts`/`compatibleProvider.ts` 内部有界分类后剥离原文；`openaiProvider.test.ts` + `compatibleProvider.test.ts` + `admin-ai-settings.test.ts` 回归 |
| P1 | 告知条被上层元素/弹窗完全遮挡时仍可能提交 `aiDisclosureVersion` | `viewportVisibility.ts` 9 点命中测试 + `pointer-events: none` 遮挡 + `occludedByModal`；三处调用接入 `modalDepth > 0`；`viewportVisibility.test.ts` + `SupportTicketPage.test.tsx` + `SupportNewPage.test.tsx` 回归 |
| P2 | 错误流在途读取时 `AbortSignal` 中止不立即退出 | `probeError.ts` `readBoundedErrorBodyText` 增加 `abort` 竞态唤醒、立即 `cancel()` 与监听清理；`probeError.test.ts` 挂起流中止回归 |
| P2 | 管理员连接测试面板未展示结构化诊断，`/api/admin/ai/test` 缺 OpenAPI | `aiProbeErrorLabels.ts` + `AdminAiSettingsPanel.tsx` + `monexus-api-openapi.json`；`AdminAiSettingsPanel.test.tsx` + `admin-ai-settings.test.ts` strict OpenAPI 回归 |
| P2 | 新 Cookie 读取器与 `cookie-parser` 的 `j:` JSON 字符串行为差异 | `cookies.ts` `normalizeCookieParserStringValue` 精确对齐 `cookie-parser` `JSONCookies` 语义；`cookies.test.ts` 直接对照实装 `cookie-parser` 回归 |

5. **红线守卫**
   - 未触碰 `AiDisclosureBanner.tsx`、已读回执/800ms dwell/水印逻辑、支付/充值开关、`prisma/schema.prisma`、迁移、CI workflow、Dockerfile 或依赖版本。

## 待完成

- 提交 R1 修复快照并发起 Astra R2（`gpt-6.3-astra` `high+priority`）独立复审至 `APPROVE`。
- 补充终态交付段，清理本地临时 PG16 容器，推送分支并创建带 `run-e2e` 标签的独立 PR（`base: develop`）。
- 核对 GitHub Actions CI（含 CodeQL 确认 Alert #24 消除与全量 E2E）逐项全绿后，停等 Owner 批准合入 `develop`。

## 已批准的设计决策

- 全部范围、红线与验收见 [`docs/handoffs/fix-debt-disclosure-probe-codeql.contract.md`](fix-debt-disclosure-probe-codeql.contract.md)。

## 风险与阻断

- 当前无阻断；CodeQL Alert #24 消除状态与真实浏览器布局/E2E 回归将在带 `run-e2e` 标签的 PR CI 中以 GitHub Actions / Code Scanning 结果做最终核实。

## 验证记录（R1 修复提交前，基于 `7e6a230e` + 全部 R1 修复）

| 命令 | 结果（exit code） | 备注 |
|---|---|---|
| `npx vitest run src/pages/SupportTicketPage.test.tsx src/pages/SupportNewPage.test.tsx src/utils/viewportVisibility.test.ts src/components/preSales/PreSalesAndBuyerSync.test.tsx src/components/admin/AdminAiModelRegistrySection.test.tsx src/components/admin/AdminAiSettingsPanel.test.tsx src/styles/tailwindVarOpacity.test.ts` | PASS (0) | 7/7 测试文件，127/127 用例全通过（含 R1 全部前端新增回归与 `.trim()` 修正后复跑） |
| `NODE_OPTIONS="--max-old-space-size=4096" npm run build` | PASS (0) | 前端 `tsc -b` + `vite build` |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | PASS (0) | 后端 `tsc` + `check:build` |
| `npm run lint` | PASS (0) | 0 errors，64 warnings（<= 65 上限） |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | PASS (0) | 23/23 架构单测、Compose/边界/OpenAPI 与迁移安全全过 |
| `NODE_OPTIONS="--max-old-space-size=4096" npm test` | PASS (0) | **335/335 测试文件，3,086/3,086 用例全通过**（随后仅在 `SupportTicketPage.tsx` 增补 1 行 `.trim()` 并复跑定向 7 文件 127/127 与 build/lint） |
| 受影响后端单元与 PG16 集成套件（第一批 11 文件，隔离 tmpfs PG16） | 10/11 PASS，修复 `cookies.ts` 后重跑 `cookies.test.ts` + `refresh-token-wiring.test.ts` 2/2 PASS (0) | `probeError`, `openaiProvider`, `compatibleProvider`, `endpoint`, `ai-model-channel-registry`, `admin-ai-settings`, `auth`, `auth-sessions`, `support-after-sales-ai`（9/9，154 用例）+ `cookies`, `refresh-token-wiring`（2/2，8 用例）全通过 |
| 其余 4 套认证 PG16 集成套件（`auth-tokens`, `auth-mfa`, `auth-identity-foundation`, `registration-auth-flow`） | PASS (0) | 4/4 测试文件，49/49 用例全通过 |

## 未运行 / 无法验证

- Playwright 浏览器 E2E、全量 6-shard 后端套件、真实 Redis/MinIO 集成与 GitHub CodeQL 扫描将在带 `run-e2e` 标签的 PR CI 中完整执行并逐项核实。

## 下一步

- 提交 R1 修复快照，发起 Astra R2 独立代码复审。
