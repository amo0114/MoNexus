# Task Contract: fix-debt-disclosure-probe-codeql

- **Task ID**: `fix-debt-disclosure-probe-codeql`
- **Branch**: `fix/debt-disclosure-probe-codeql` (base `origin/develop@053d897cbb0c418acf355ea2edbb77e4278c86e7`)
- **Owner 批准来源与日期**: 仓库 Owner 2026-12-28 明确指令（单 PR `base: develop`，带 `run-e2e` 标签，Astra `gpt-6.3-astra` `reasoningEffort: high`, `serviceTier: priority` 独立复审至 `APPROVE`，CI 逐项全绿后停等 Owner 批准合入 `develop`；不自行合入、发版或部署；撞 limit 只报告停下）。

## 1. 目标与三项已登记小债

1. **售后工单页 `aiDisclosureVersion` 2D 可视区门禁补齐**
   - 将售前已有 `isDisclosureBannerActuallyVisible` 抽取至共享模块 [`src/utils/viewportVisibility.ts`](../../src/utils/viewportVisibility.ts)，确保售前（[`PreSalesChatPanel.tsx`](../../src/components/preSales/PreSalesChatPanel.tsx)）与售后工单页（[`SupportTicketPage.tsx`](../../src/pages/SupportTicketPage.tsx)、[`SupportNewPage.tsx`](../../src/pages/SupportNewPage.tsx)）共用同一套真实可见性判定逻辑（非隐藏页签、DOM 已挂载、CSS 可见、在真实布局下与 `visualViewport` 及全部裁剪祖先存在正面积 2D 交集）。
   - `SupportTicketPage.tsx`（独立布局 `<1024px` 与桌面工作区 `>=1024px` 双分支）及 `SupportNewPage.tsx` 均绑定 `bannerRef` 至 `AiDisclosureBanner` 必显合规节点，并在发送/提交时刻即时判定可见性；不可见时省略 `aiDisclosureVersion` 以走人工路径，绝不静默伪造告知送达。
   - 补齐覆盖可见、垂直离屏、水平 `visualViewport` 偏移、祖先滚动/裁剪容器裁切、真实布局零宽高、CSS 隐藏、后台页签及桌面工作区模式的单元测试回归。

2. **AI 模型探针结构化错误诊断（防 400/402/422 折叠，严格脱敏不泄 Key）**
   - 在 `server/src/lib/ai/probeError.ts` 提供受限错误体解析、全链路凭据脱敏（完整 Key、URL 编码 Key、前后缀/子串截断回显、Bearer/`x-api-key`/常见 `sk-`/`pk-`/`AIza` 前缀、JWT、URL 凭据与敏感查询参数、PEM、超长高熵令牌、HTML 页面剔除、控制字符剥离与长度封顶）及结构化错误分类器。
   - `server/src/lib/ai/provider.ts`、`openaiProvider.ts`、`compatibleProvider.ts` 保持默认业务调用 `captureUpstreamError = false`（零改动业务调用错误剥离与 `Error.message === code` 红线，遵循 `docs/specs/ai-foundation.md` §6.2）；仅对零业务数据的管理员模型探针开启 `captureUpstreamError: true`（流式最多读 16 KiB 即取消流并遵守 `AbortSignal`）。
   - `server/src/modules/admin/aiModelRegistry.ts`（`POST /api/admin/ai/model-registry/:id/verify`）使用结构化分类，保留上游 HTTP 状态码、分类维度（`auth` / `balance` / `parameters` / `model` / `rate_limit` / `output` / `network` / `policy`）、封闭错误码（新增 `insufficient_balance`、`invalid_parameters`）及脱敏后的上游错误码与摘要（响应返回 `probeError`，数据库仅持久化封闭 `probeErrorCode`，`AdminLog` 仅记结构化无自由文本元数据），并同步更新 OpenAPI 契约（`docs/superpowers/specs/monexus-api-openapi.json`）。
   - `server/src/modules/admin/aiSettings.ts`（`POST /api/admin/ai/test`）同步区分 `402` 余额不足与 `400/422` 参数问题并返回状态码/分类。
   - 管理员前端 [`AdminAiModelRegistrySection.tsx`](../../src/components/admin/AdminAiModelRegistrySection.tsx) 与 [`AdminAiSettingsPanel.tsx`](../../src/components/admin/AdminAiSettingsPanel.tsx) 清晰呈现分类标签、HTTP 状态码、中文排障指引与脱敏上游摘要，并让表格行探针状态可读区分鉴权/余额/参数问题。

3. **CodeQL Alert #24 存量误报根治**
   - 根因：[`server/src/app.ts`](../../server/src/app.ts) 全局挂载 `app.use(cookieParser())` 使 CodeQL `js/missing-token-validation`（CWE-352）将所有访问 `req.user`（实际来自 Bearer JWT）的写路由误报为无 CSRF 保护的 Cookie 鉴权路由；实际服务端仅 `/api/auth` 下的刷新令牌流读取单一未签名 `refreshToken` Cookie。
   - 根治：在 [`server/src/lib/cookies.ts`](../../server/src/lib/cookies.ts) 实现与 `cookie.parse` 等价（RFC 6265 首次匹配、引号剥离、安全 `decodeURIComponent` 回退、零正则防 ReDoS、零对象构建防原型污染）的 `readRefreshTokenCookie(req)`，替换 `server/src/modules/auth/routes.ts` 与 `server/src/modules/auth/controller.ts` 中全部 4 处 `req.cookies?.[refreshTokenCookieName]` 读取，并移除 `server/src/app.ts` 的全局 `cookieParser()`，保持全部认证与 Cookie 读写行为完全等价。

## 2. 红线与非目标

- **告知条常驻语义不变**：不改变 `AiDisclosureBanner` 不可关闭、不可默认折叠必显项、不在滚动消息流内的约束。
- **已读规则不变**：不改动单向已读回执、800ms 2D dwell 门禁与商家已读水印逻辑。
- **不碰支付/充值开关**：不修改支付、充值、钱包、结算、计费或商业开关相关逻辑。
- **基础设施冻结**：不修改 `prisma/schema.prisma`、数据库迁移、`.github/workflows/*`、Dockerfile 或 npm 依赖版本。

## 3. 允许修改范围

- 前端与浏览器回归：`src/utils/viewportVisibility.ts`、`src/utils/viewportVisibility.test.ts`、`src/components/preSales/PreSalesChatPanel.tsx`、`src/pages/SupportTicketPage.tsx`、`src/pages/SupportTicketPage.test.tsx`、`src/pages/SupportNewPage.tsx`、`src/pages/SupportNewPage.test.tsx`、`src/api/adminAi.ts`、`src/components/admin/aiProbeErrorLabels.ts`、`src/components/admin/AdminAiModelRegistrySection.tsx`、`src/components/admin/AdminAiModelRegistrySection.test.tsx`、`src/components/admin/AdminAiSettingsPanel.tsx`、`src/components/admin/AdminAiSettingsPanel.test.tsx`、`e2e/support-disclosure-occlusion.spec.ts`
- 后端：`server/src/app.ts`、`server/src/lib/cookies.ts`、`server/src/lib/cookies.test.ts`、`server/src/modules/auth/routes.ts`、`server/src/modules/auth/controller.ts`、`server/src/lib/ai/probeError.ts`、`server/src/lib/ai/probeError.test.ts`、`server/src/lib/ai/endpoint.ts`、`server/src/lib/ai/provider.ts`、`server/src/lib/ai/openaiProvider.ts`、`server/src/lib/ai/openaiProvider.test.ts`、`server/src/lib/ai/compatibleProvider.ts`、`server/src/lib/ai/compatibleProvider.test.ts`、`server/src/modules/admin/aiModelRegistry.ts`、`server/src/modules/admin/aiSettings.ts`、`server/src/__tests__/ai-model-channel-registry.test.ts`、`server/src/__tests__/admin-ai-settings.test.ts`、`server/src/__tests__/refresh-token-wiring.test.ts`
- 契约与交接：`docs/superpowers/specs/monexus-api-openapi.json`、`docs/handoffs/fix-debt-disclosure-probe-codeql.contract.md`、`docs/handoffs/fix-debt-disclosure-probe-codeql.md`

## 4. 验收条件与授权边界

- 本地两端构建、lint、架构/迁移检查、全量前端单测、受影响后端 PG16 集成套件（隔离容器）全通过。
- Astra（`gpt-6.3-astra`，`reasoningEffort: high`, `serviceTier: priority`）独立复审达到 `APPROVE`（0 未关闭 P0/P1）。
- 推送 `fix/debt-disclosure-probe-codeql` 并创建 `base: develop` 独立 PR（创建时即带 `run-e2e` 标签），同 PR 包含终态 handoff 段。
- GitHub Actions CI（含 `CI OK`、全部后端分片、全部 E2E 套件、CodeQL 扫描确认无 Alert #24 / 无新增告警）逐项全绿后停止并等待 Owner 批准合入 `develop`；**严禁自行合入、发版或部署**。
