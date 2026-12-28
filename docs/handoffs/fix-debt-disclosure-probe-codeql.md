# Handoff: fix-debt-disclosure-probe-codeql

- **Spec / 契约**: [`docs/handoffs/fix-debt-disclosure-probe-codeql.contract.md`](fix-debt-disclosure-probe-codeql.contract.md)
- **审查记录**:
  - **R1 (`053d897c..7e6a230e`)**: `REQUEST_CHANGES`（1 P0 / 4 P1 / 3 P2）— [Astra 代码 R1 独立复审（053d897c..7e6a230e）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ace32ac2d-c3cb-46db-b3e1-795b5ccd30d1%3Adelegate-task%3Aastra-code-review-r1-7e6a230e)
  - **R2 (`053d897c..8f44d338`)**: `REQUEST_CHANGES`（1 P0 / 3 P1 / 3 P2）— [Astra 代码 R2 独立复审（053d897c..8f44d338）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ace32ac2d-c3cb-46db-b3e1-795b5ccd30d1%3Adelegate-task%3Aastra-code-review-r2-8f44d338)
  - **R3**: 待本次 R2 修复快照提交后发起 Astra R3 独立复审
- **写入负责人**: Antigravity（更新时间 2026-12-28）
- **分支 / worktree**: `fix/debt-disclosure-probe-codeql` / `/root/projects/worktrees/fix-debt-disclosure-probe-codeql`
- **Base**: `origin/develop@053d897cbb0c418acf355ea2edbb77e4278c86e7`
- **隔离资源**: 独立可丢弃 PostgreSQL 16 Docker 容器 `monexus-test-debt-cleanup`（`127.0.0.1:55439`，测试库 `monexus_test_debt`，tmpfs PGDATA；终态交付前清理容器）

## 已完成（附证据）

1. **小债 1：售后工单页 `aiDisclosureVersion` 2D 可视区门禁补齐**
   - 将售前已有 2D 可见性门禁抽至 [`src/utils/viewportVisibility.ts`](../../src/utils/viewportVisibility.ts) 的 `isDisclosureBannerActuallyVisible`（涵盖 `occludedByModal`、后台标签页 `document.visibilityState === 'hidden'`、CSS 可见性、真实布局下 `visualViewport` + 全部裁剪祖先的正面积 2D 交集、9 点 `elementsFromPoint`/`elementFromPoint`、视觉不透明 `pointer-events: none` 实体元素及 `::before`/`::after` 伪元素遮挡检测；同时严格保持商家已读回执 `getElement2DVisibilityState` 的原阈值、dwell 与实体遮挡行为独立不变），供 [`PreSalesChatPanel.tsx`](../../src/components/preSales/PreSalesChatPanel.tsx)、[`SupportTicketPage.tsx`](../../src/pages/SupportTicketPage.tsx)（独立 `<1024px` 与桌面工作区 `>=1024px` 双布局分支）及 [`SupportNewPage.tsx`](../../src/pages/SupportNewPage.tsx) 共用。
   - 补齐售后回复（`SupportTicketPage.tsx`）与新建订单会话（`SupportNewPage.tsx`）的结果未知重试幂等协调：跨非致命重试（如 `429`）保留原 `Idempotency-Key`、原始告知快照与初始消息水位并置 `requiresReconcileBeforeReplay`；AI 关闭时不再凭 GET 未命中静默换键，而是保持原键与原告知快照重放以避免在途提交重复落库；`SupportNewPage` 核对发现已有 `ticketNo` 时，必须经 `getMyTicket` 核实本条草稿确已落库才宣告送达，否则保留草稿并展示已有会话链接供用户核对。
   - 新增/扩充单测及真实浏览器回归：[`src/utils/viewportVisibility.test.ts`](../../src/utils/viewportVisibility.test.ts)、[`src/pages/SupportTicketPage.test.tsx`](../../src/pages/SupportTicketPage.test.tsx)、[`src/pages/SupportNewPage.test.tsx`](../../src/pages/SupportNewPage.test.tsx) 与真实 Chromium Playwright 回归 [`e2e/support-disclosure-occlusion.spec.ts`](../../e2e/support-disclosure-occlusion.spec.ts)。

2. **小债 2：AI 模型探针结构化错误诊断（保留状态码与脱敏上游摘要）**
   - 纯基础设施模块 [`server/src/lib/ai/probeError.ts`](../../server/src/lib/ai/probeError.ts) 及单测 [`server/src/lib/ai/probeError.test.ts`](../../server/src/lib/ai/probeError.test.ts)：
     - 16 KiB 有界流式读取（`readBoundedErrorBodyText`）支持在途 `AbortSignal` 立即唤醒，且预中止/达到上限/异常时采用非阻塞流取消，即使底层 `cancel()` 永不 settle 也不阻塞探针；
     - 全链路凭据脱敏：覆盖完整 Key、URL 编码、步长 1 全部偏移的 6/7/8+ 字符连续片段（以及含数字/标点的 5 字符片段）、4 字符前后缀掩码回显、Bearer/`x-api-key`、常见前缀、JWT、URL 凭据与敏感查询参数、PEM、高熵长令牌、HTML 剔除、控制字符剥离与 240 字封顶；
     - `StructuredProbeError.upstreamCode` 与持久化 `AdminLog.probeUpstreamCode` 统一执行封闭标准协议码白名单 `SAFE_AUDIT_UPSTREAM_CODES`（任意自定义上游码均置 `null`），彻底杜绝短密钥片段借 `upstreamCode` 渗出。
   - [`server/src/lib/ai/endpoint.ts`](../../server/src/lib/ai/endpoint.ts) 新增探针专用 `createBoundedErrorAiFetch()`，在 OpenAI SDK 调用 `response.text()` 之前实施 16 KiB 流式上限并立即取消上游流。
   - [`server/src/lib/ai/provider.ts`](../../server/src/lib/ai/provider.ts)、[`openaiProvider.ts`](../../server/src/lib/ai/openaiProvider.ts)、[`compatibleProvider.ts`](../../server/src/lib/ai/compatibleProvider.ts) 保持业务调用默认 `captureUpstreamError = false` 且 `Error.message === code`（严守 `docs/specs/ai-foundation.md` §6.2）；连接探针内部有界分类后丢弃自由文本，且 HTTP 200 未找到目标模型时报告 `model_unavailable` + `httpStatus: null`（不再伪造合成 HTTP 404）。
   - [`docs/superpowers/specs/monexus-api-openapi.json`](../superpowers/specs/monexus-api-openapi.json) 完整覆盖 `POST /api/admin/ai/model-registry/:id/verify` 与 `POST /api/admin/ai/test` 严格响应契约；管理端共用 [`src/components/admin/aiProbeErrorLabels.ts`](../../src/components/admin/aiProbeErrorLabels.ts)，在 [`AdminAiModelRegistrySection.tsx`](../../src/components/admin/AdminAiModelRegistrySection.tsx) 与 [`AdminAiSettingsPanel.tsx`](../../src/components/admin/AdminAiSettingsPanel.tsx) 展示分类标签、HTTP 状态码与排障指引。

3. **小债 3：CodeQL Alert #24 存量误报根治**
   - 在 [`server/src/lib/cookies.ts`](../../server/src/lib/cookies.ts) 实现与原 `cookie.parse` + `cookie-parser` `JSONCookies` 字符串语义（含单个双引号 `refreshToken="`、`j:` 字符串与假值/非法 JSON）一致的无正则单遍历 `readRefreshTokenCookie(req)`，替换 [`server/src/modules/auth/routes.ts`](../../server/src/modules/auth/routes.ts) 与 [`server/src/modules/auth/controller.ts`](../../server/src/modules/auth/controller.ts) 全部 4 处 `req.cookies` 读取，并移除 [`server/src/app.ts`](../../server/src/app.ts) 全局 `app.use(cookieParser())`。
   - **明确兼容边界说明**：对于旧 `cookie-parser` 解析出的非字符串真值 JSON（如 `j:{"a":1}`、`j:123`、`j:true`），旧控制器将其直接传入哈希函数可能触发异常，`readRefreshTokenCookie` 统一规范化为 `undefined`（`/api/auth/refresh` 干净返回 `401`、`/api/auth/logout` 干净无副作用返回 `200`），已于 [`cookies.test.ts`](../../server/src/lib/cookies.test.ts) 与 [`refresh-token-wiring.test.ts`](../../server/src/__tests__/refresh-token-wiring.test.ts) 补齐对照与端到端回归测试。

4. **Astra R2 审查意见闭环（7/7 全部修复并补回归测试）**

| 级别 | R2 发现 | 修复位置与回归测试 |
|---|---|---|
| P0-01 | 6/7 字符自定义密钥中段仍从 `upstreamCode`/`upstreamSummary` 返回 | `probeError.ts` 匹配窗口下调至 6 字符全偏移（并加 5 字符含数字/标点片段）+ `StructuredProbeError.upstreamCode` 全面走封闭白名单；`probeError.test.ts` + `ai-model-channel-registry.test.ts` 真实 PG16 Express 接口 6/7/8 字符奇偶偏移双重回归 |
| P1-01 | 429 重试遗忘原未知意图；AI 关闭时仍换键 `K1 -> K2` | `SupportTicketPage.tsx` + `SupportNewPage.tsx` 跨非致命重试保留 `K1`/原告知快照/初始水位并设 `requiresReconcileBeforeReplay`，AI 关闭时按原 `K1` + 原快照重放绝不换键；`SupportTicketPage.test.tsx` + `SupportNewPage.test.tsx` 三条时序回归 |
| P1-02 | `SupportNewPage` 将其他设备新建的会话误判为本条已送达并丢弃草稿 | `SupportNewPage.tsx` 对 `ctx.ticketNo` 调 `getMyTicket` 核验正文/类别/附件数/告知版本，不匹配或 replay 遇 409 时保留草稿并展示已有会话链接，不导航不报成功；`SupportNewPage.test.tsx` 双分支回归 |
| P1-03 | 完全不透明 `pointer-events:none` 伪元素（`::before`/`::after`）遮罩被判可见 | `viewportVisibility.ts` 仅为告知门禁启用伪元素几何/堆叠上下文/裁剪遮挡检测（保持商家已读门禁独立不变）；`viewportVisibility.test.ts` + 实机 Chromium 13 用例 + [`e2e/support-disclosure-occlusion.spec.ts`](../../e2e/support-disclosure-occlusion.spec.ts) 真实浏览器回归 |
| P2-01 | 达到 16 KiB 上限或预中止时，挂起的 `cancel()` 会阻塞探针 | `probeError.ts` `readBoundedErrorBodyText` 改为非阻塞取消；`probeError.test.ts` 覆盖挂起 `cancel()` 两条路径 |
| P2-02 | HTTP 200 未找到目标模型被误报为合成 HTTP 404 | `openaiProvider.ts:123`、`compatibleProvider.ts:145` 改为 `providerStatus: undefined` + `probeCode: 'model_unavailable'`（`httpStatus: null`）；`openaiProvider.test.ts` + `compatibleProvider.test.ts` + `admin-ai-settings.test.ts` 回归 |
| P2-03 | 单个双引号 `"` 差异及非字符串 JSON Cookie 边界未明示/测覆盖 | `cookies.ts` 对齐 `cookie.parse` 单引号剥离并明示非字符串 JSON 拒绝语义；`cookies.test.ts` + `refresh-token-wiring.test.ts` 单双引号与 `/refresh` 401 + `/logout` 200 回归 |

5. **红线守卫**
   - 未触碰 `AiDisclosureBanner.tsx`、已读回执/800ms dwell/水印逻辑、支付/充值开关、`prisma/schema.prisma`、迁移、CI workflow、Dockerfile 或依赖版本。

## 待完成

- 提交 R2 修复快照并发起 Astra R3（`gpt-6.3-astra` `high+priority`）独立复审至 `APPROVE`。
- 补充终态交付段，清理本地临时 PG16 容器，推送分支并创建带 `run-e2e` 标签的独立 PR（`base: develop`）。
- 核对 GitHub Actions CI（含 CodeQL 确认 Alert #24 消除与全量 E2E）逐项全绿后，停等 Owner 批准合入 `develop`。

## 已批准的设计决策

- 全部范围、红线与验收见 [`docs/handoffs/fix-debt-disclosure-probe-codeql.contract.md`](fix-debt-disclosure-probe-codeql.contract.md)。

## 风险与阻断

- 当前无阻断；CodeQL Alert #24 消除状态与全量 E2E 回归将在带 `run-e2e` 标签的 PR CI 中以 GitHub Actions / Code Scanning 结果做最终核实。

## 验证记录（R2 修复提交前，基于 `8f44d338` + 全部 R2 修复）

| 命令 | 结果（exit code） | 备注 |
|---|---|---|
| `NODE_OPTIONS="--max-old-space-size=4096" npm run build` | PASS (0) | 前端 `tsc -b` + `vite build` |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | PASS (0) | 后端 `tsc` + `check:build` |
| `npm run lint` | PASS (0) | 0 errors，64 warnings（<= 65 上限） |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | PASS (0) | 23/23 架构单测、Compose/边界/OpenAPI 与迁移安全全过 |
| `NODE_OPTIONS="--max-old-space-size=4096" npm test` | PASS (0) | **335/335 测试文件，3,089/3,089 用例全通过**（零 jsdom 告警） |
| `CI=1 E2E_BASE_URL=http://127.0.0.1:5194 npx playwright test e2e/support-disclosure-occlusion.spec.ts --reporter=list` | PASS (0) | 真实 Chromium 端到端验证实体顶层遮挡、`pointer-events:none` 遮挡、`::before` 不透明遮挡与移除恢复（5.7s 通过） |
| 实机 Chromium 13 用例伪元素/堆叠/裁剪诊断脚本 | PASS (0) | 13/13 全通过（含 Astra R2 原 `::before` 复现、`::after`、0 高裁剪容器、`container-type:size`、`z-index:-1`、透明、缩放为 0、局部角标、宿主自身 `::after`） |
| 15 套受影响后端单元与 PG16 集成套件（隔离 tmpfs PG16） | PASS (0) | 14 套（`probeError`, `openaiProvider`, `compatibleProvider`, `endpoint`, `ai-model-channel-registry`, `admin-ai-settings`, `auth`, `auth-sessions`, `auth-tokens`, `auth-mfa`, `auth-identity-foundation`, `registration-auth-flow`, `support-after-sales-ai`, `cookies`）208/208 通过 + 修正测试用 UUID 后重跑 `cookies.test.ts` + `refresh-token-wiring.test.ts` 2/2 文件 9/9 通过（合计 15/15 文件、215/215 用例全通过） |

## 未运行 / 无法验证

- 全量 Playwright E2E 套件、全量 6-shard 后端套件、真实 Redis/MinIO 集成与 GitHub CodeQL 扫描将在带 `run-e2e` 标签的 PR CI 中完整执行并逐项核实。

## 下一步

- 提交当前快照，发起 Astra R3 独立代码复审。
