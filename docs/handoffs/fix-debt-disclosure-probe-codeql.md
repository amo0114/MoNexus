# Handoff: fix-debt-disclosure-probe-codeql

- **Spec / 契约**: [`docs/handoffs/fix-debt-disclosure-probe-codeql.contract.md`](fix-debt-disclosure-probe-codeql.contract.md)
- **审查记录**:
  - **R1 (`053d897c..7e6a230e`)**: `REQUEST_CHANGES`（1 P0 / 4 P1 / 3 P2）— [Astra 代码 R1 独立复审（053d897c..7e6a230e）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ace32ac2d-c3cb-46db-b3e1-795b5ccd30d1%3Adelegate-task%3Aastra-code-review-r1-7e6a230e)
  - **R2 (`053d897c..8f44d338`)**: `REQUEST_CHANGES`（1 P0 / 3 P1 / 3 P2）— [Astra 代码 R2 独立复审（053d897c..8f44d338）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ace32ac2d-c3cb-46db-b3e1-795b5ccd30d1%3Adelegate-task%3Aastra-code-review-r2-8f44d338)
  - **R3 (`053d897c..3ca33385`)**: `REQUEST_CHANGES`（0 P0 / 3 P1 / 1 P2）— [Astra 代码 R3 独立复审（053d897c..3ca33385）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ace32ac2d-c3cb-46db-b3e1-795b5ccd30d1%3Adelegate-task%3Aastra-code-review-r3-3ca33385)
  - **R4 (`053d897c..198db004`)**: `REQUEST_CHANGES`（1 P0 / 2 P1 / 3 P2）— [Astra 代码 R4 独立复审（053d897c..198db004）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ace32ac2d-c3cb-46db-b3e1-795b5ccd30d1%3Adelegate-task%3Aastra-code-review-r4-198db004)
- **当前状态**: **已停等 Owner 决策**（已达 `docs/agent-workflow.md` §7 默认 3 轮“审查→修复→复审”上限；未推送、未创建 PR、未合并）
- **写入负责人**: Antigravity（更新时间 2026-12-28）
- **分支 / worktree**: `fix/debt-disclosure-probe-codeql` / `/root/projects/worktrees/fix-debt-disclosure-probe-codeql`
- **Base**: `origin/develop@053d897cbb0c418acf355ea2edbb77e4278c86e7`
- **代码最新固定 SHA**: `198db004c32c52245834c825780b2fa91555c449`
- **隔离资源**: 临时 PG16 容器 `monexus-test-debt-cleanup` 已清理

## 已完成（附证据）

1. **小债 1：售后工单页 `aiDisclosureVersion` 2D 可视区门禁补齐**
   - 将售前已有 2D 可见性门禁抽至 [`src/utils/viewportVisibility.ts`](../../src/utils/viewportVisibility.ts) 的 `isDisclosureBannerActuallyVisible`（涵盖 `occludedByModal`、后台标签页 `document.visibilityState === 'hidden'`、CSS 可见性、真实布局下 `visualViewport` + 全部裁剪祖先的正面积 2D 交集、9 点 `elementsFromPoint`/`elementFromPoint`、视觉不透明 `pointer-events: none` 实体元素，以及外部、宿主自身与告知条后代节点生成的 `::before`/`::after` 伪元素遮挡检测）。
   - **严格守卫商家已读红线**：`getElement2DVisibilityState` 保持 `includePseudoElements = false` 默认参数，与 `origin/develop` 基线 100% 行为一致（已在实机 Chromium 基线-HEAD 对照与 `viewportVisibility.test.ts` 中双重断言）。
   - 补齐售后回复（[`SupportTicketPage.tsx`](../../src/pages/SupportTicketPage.tsx)）与新建订单会话（[`SupportNewPage.tsx`](../../src/pages/SupportNewPage.tsx)）的结果未知重试幂等协调：跨非致命重试（如 `429`）保留原 `Idempotency-Key`、原始告知快照与初始消息水位并置 `requiresReconcileBeforeReplay`；AI 关闭时保持原键与原告知快照重放绝不换键；收到 `409 existingConversation` 时锁定已知冲突工单号（`confirmedConflictTicketNos`）；携带附件（`attachmentCount > 0`）时因 `GET` 不含文件 SHA-256 摘要，绝不仅凭 `GET` 误报已发送或清空草稿/附件。
   - 新增/扩充单测及真实浏览器回归：[`src/utils/viewportVisibility.test.ts`](../../src/utils/viewportVisibility.test.ts)、[`src/pages/SupportTicketPage.test.tsx`](../../src/pages/SupportTicketPage.test.tsx)、[`src/pages/SupportNewPage.test.tsx`](../../src/pages/SupportNewPage.test.tsx) 与真实 Chromium Playwright 回归 [`e2e/support-disclosure-occlusion.spec.ts`](../../e2e/support-disclosure-occlusion.spec.ts)。

2. **小债 2：AI 模型探针结构化错误诊断（保留状态码与脱敏上游摘要）**
   - 纯基础设施模块 [`server/src/lib/ai/probeError.ts`](../../server/src/lib/ai/probeError.ts) 及单测 [`server/src/lib/ai/probeError.test.ts`](../../server/src/lib/ai/probeError.test.ts)：
     - 16 KiB 有界流式读取（`readBoundedErrorBodyText`）支持在途 `AbortSignal` 立即唤醒，预中止/达上限/异常时采用非阻塞流取消；
     - 全链路凭据脱敏覆盖完整 Key、URL 编码、步长 1 全偏移 6/7/8+ 字符连续片段（及含数字/标点 5 字符片段）、4 字符前后缀掩码回显、Bearer/`x-api-key`、常见前缀、JWT、URL 凭据与敏感查询参数、PEM、高熵长令牌、HTML 剔除、控制字符剥离与 240 字封顶；
     - `StructuredProbeError.upstreamCode` 与持久化 `AdminLog.probeUpstreamCode` 统一执行封闭白名单 `SAFE_AUDIT_UPSTREAM_CODES`，并为全部明确白名单协议错误码建立显式分类集合（无 `message` 文本时仍能准确区分 `quota_not_enough`/`billing_not_active` -> `insufficient_balance`、`model_not_available`/`invalid_model` -> `model_unavailable`、`invalid_parameters` -> `invalid_parameters` 等）。
   - [`server/src/lib/ai/endpoint.ts`](../../server/src/lib/ai/endpoint.ts) 新增探针专用 `createBoundedErrorAiFetch()`，在 OpenAI SDK 调用 `response.text()` 前实施 16 KiB 流式上限并立即取消上游流。
   - [`server/src/lib/ai/provider.ts`](../../server/src/lib/ai/provider.ts)、[`openaiProvider.ts`](../../server/src/lib/ai/openaiProvider.ts)、[`compatibleProvider.ts`](../../server/src/lib/ai/compatibleProvider.ts) 保持业务调用默认 `captureUpstreamError = false` 且 `Error.message === code`（严守 `docs/specs/ai-foundation.md` §6.2）；连接探针内部有界分类后丢弃自由文本，且 HTTP 200 未找到目标模型时报告 `model_unavailable` + `httpStatus: null`。
   - [`docs/superpowers/specs/monexus-api-openapi.json`](../superpowers/specs/monexus-api-openapi.json) 完整覆盖 `POST /api/admin/ai/model-registry/:id/verify` 与 `POST /api/admin/ai/test` 严格响应契约；管理端共用 [`src/components/admin/aiProbeErrorLabels.ts`](../../src/components/admin/aiProbeErrorLabels.ts)，在 [`AdminAiModelRegistrySection.tsx`](../../src/components/admin/AdminAiModelRegistrySection.tsx) 与 [`AdminAiSettingsPanel.tsx`](../../src/components/admin/AdminAiSettingsPanel.tsx) 展示分类标签、HTTP 状态码与排障指引。

3. **小债 3：CodeQL Alert #24 存量误报根治**
   - 在 [`server/src/lib/cookies.ts`](../../server/src/lib/cookies.ts) 实现与原 `cookie.parse` + `cookie-parser` `JSONCookies` 字符串语义（含单个双引号 `refreshToken="`、`j:` 字符串与假值/非法 JSON）一致的无正则单遍历 `readRefreshTokenCookie(req)`，替换 [`server/src/modules/auth/routes.ts`](../../server/src/modules/auth/routes.ts) 与 [`server/src/modules/auth/controller.ts`](../../server/src/modules/auth/controller.ts) 全部 4 处 `req.cookies` 读取，并移除 [`server/src/app.ts`](../../server/src/app.ts) 全局 `app.use(cookieParser())`。
   - 非字符串真值 JSON Cookie（`j:{"a":1}`、`j:123`、`j:true`）统一规范化为 `undefined`（`/api/auth/refresh` 返回 `401`、`/api/auth/logout` 返回 `200`），已于 [`cookies.test.ts`](../../server/src/lib/cookies.test.ts) 与 [`refresh-token-wiring.test.ts`](../../server/src/__tests__/refresh-token-wiring.test.ts) 回归覆盖。

4. **Astra R3 审查意见闭环（4/4 全部修复并补回归测试）**

| 级别 | R3 发现 | 修复位置与回归测试 |
|---|---|---|
| P1-01 | `getElement2DVisibilityState` 误传入 `includePseudoElements = true` 改变商家已读门禁行为 | `viewportVisibility.ts:967` 恢复默认 `false`（`getElement2DVisibilityState` 与 `053d897c` 基线完全一致）；`viewportVisibility.test.ts` + 实机 Chromium 基线-HEAD 对照回归 |
| P1-02 | 告知条内部子节点（如 `cs-ai-disclosure-notice`）的伪元素遮罩被 `if (isTarget) return` 跳过 | `viewportVisibility.ts` 在 `checkPseudos` 路径下继续遍历目标后代并在 `isPseudoPaintedAbove` 中处理后代伪元素（商家已读路径保持原 `if (isTarget && !checkPseudos) return`）；`viewportVisibility.test.ts` + `e2e/support-disclosure-occlusion.spec.ts` 新增 `cs-ai-disclosure-notice::before` / `::after` 真实 Chromium 回归 |
| P1-03 | 带附件请求在另一设备发送同正文不同附件（或新建已收 409 冲突）时仍凭 GET 误判已发送 | `SupportNewPage.tsx` 锁定 `confirmedConflictTicketNos` 且 `attachmentCount > 0` 时不凭 GET 宣告送达；`SupportTicketPage.tsx` 在 `attachmentCount > 0` 时不凭 GET 清空草稿/附件；`SupportNewPage.test.tsx` + `SupportTicketPage.test.tsx` 双页面反例回归 |
| P2-01 | 白名单明确协议错误码（如 `quota_not_enough`、`billing_not_active`、`model_not_available`、`invalid_model`）在无英文 message 时归类错误 | `probeError.ts` 增加 `EXPLICIT_BALANCE_CODES`/`EXPLICIT_AUTH_CODES`/`EXPLICIT_RATE_LIMIT_CODES`/`EXPLICIT_MODEL_UNAVAILABLE_CODES`/`EXPLICIT_PARAMETER_CODES` 显式分类集合；`probeError.test.ts` 补齐 17 项无 message 码值回归 |

5. **红线守卫**
   - 未触碰 `AiDisclosureBanner.tsx`、单向已读回执/800ms dwell/商家已读水印逻辑（`getElement2DVisibilityState` 与 `origin/develop` 基线完全等价）、支付/充值开关、`prisma/schema.prisma`、迁移、CI workflow、Dockerfile 或依赖版本。

## 待完成（已暂停，等待 Owner 决策）

- R3 全部 4 项核心项中：R3 P1-01（商家已读基线还原）、R3 P1-02（后代伪元素遮挡）、R3 P1-03 原反例已关闭；R4 新增/相邻检出 1 P0、2 P1、3 P2：
  1. **[R4 P0-01]** `server/src/lib/ai/probeError.ts:236-239, 274-276`：掩码密钥前后 4 位若紧邻赋值符号/句末标点（如 `key=abcd****wxyz.`）或使用圆点掩码（`••••`），因依赖整 token 首尾匹配仍会渗出 `probeError.upstreamSummary`（未写入 `AdminLog`）。
  2. **[R4 P1-01]** `server/src/lib/ai/endpoint.ts:76-95`、`openaiProvider.ts:26-33`、`probeError.ts:470-485`：OpenAI SDK 路径对扁平错误体（字符串 `error` + 顶层 `code`/`message`）在 SDK 有损转换时丢失同级 `code`，导致 400 `quota_not_enough`/`invalid_api_key`/`billing_not_active` 与 422 `invalid_model` 分类丢失。
  3. **[R4 P1-02]** `src/pages/SupportNewPage.tsx:232-253`：新建会话 GET 核对使用 `detail.messages.some()`，可能将其他客户端所建会话的后续同正文回复误判为本次创建已送达（后端创建正文必为首条消息）。
  4. **[R4 P2-01]** `src/pages/SupportNewPage.tsx:220-265`：带附件新建首次成功但响应丢失后，离屏重试触发 GET 发现会话，恢复可见再次重试未区分 409 已确认冲突与 GET 未确认会话，阻断了原键重放确认。
  5. **[R4 P2-02]** `server/src/lib/ai/probeError.ts:694-708`：HTTP 403 通用 `model_unavailable` 兜底位于 `EXPLICIT_PARAMETER_CODES` 之前，会覆盖 `403 + invalid_parameters`。
  6. **[R4 P2-03]** `src/components/admin/AdminAiModelRegistrySection.tsx:109, 1117-1128`：限流提示文案硬编码 `（429）`，当上游以 HTTP 400 返回 `rate_limit_exceeded` 时与真实 `httpStatus` 冲突。
- **需 Owner 决策**：是否授权继续追加第 4 轮修复 + Astra R5 复审（6 项均为定位明确的局部代码修复，预计单轮可闭环）后再推送创建带 `run-e2e` 标签的 PR 并验证 CI/CodeQL。

## 已批准的设计决策

- 全部范围、红线与验收见 [`docs/handoffs/fix-debt-disclosure-probe-codeql.contract.md`](fix-debt-disclosure-probe-codeql.contract.md)。

## 风险与阻断

- **阻断**：Astra R4 返回 `REQUEST_CHANGES`（1 P0 / 2 P1 / 3 P2），且已触达 `docs/agent-workflow.md` §7 默认 3 轮 Review-Fix 上限，自动循环已按规程停止，等待 Owner 授权是否继续下一轮修复复审。
- CodeQL Alert #24 消除状态与全量 E2E 回归待达到 `APPROVE` 并推送 PR 后在 GitHub Actions / Code Scanning 中最终核实。

## 验证记录（R3 修复提交前，基于 `3ca33385` + 全部 R3 修复）

| 命令 | 结果（exit code） | 备注 |
|---|---|---|
| 实机 Chromium 基线（`053d897c`）vs HEAD 可见性对照（复跑 Astra R3 `compare.cjs` 场景） | PASS (0) | `none`/`cover`/`notice`/`none` 四场景：`base` 与 `head` 的 `getElement2DVisibilityState` 均为 `visible`；`isDisclosureBannerActuallyVisible` 为 `true`/`false`/`false`/`true` |
| `npx vitest run src/utils/viewportVisibility.test.ts src/hooks/useMerchantReadReceiptDwell.test.tsx src/pages/SupportTicketPage.test.tsx src/pages/SupportNewPage.test.tsx src/components/preSales/PreSalesAndBuyerSync.test.tsx src/components/admin/AdminAiModelRegistrySection.test.tsx src/components/admin/AdminAiSettingsPanel.test.tsx src/styles/tailwindVarOpacity.test.ts` | PASS (0) | 8/8 测试文件，142/142 用例全通过（零 jsdom 告警） |
| `CI=1 E2E_BASE_URL=http://127.0.0.1:5195 npx playwright test e2e/support-disclosure-occlusion.spec.ts --reporter=list` | PASS (0) | 真实 Chromium 验证 7 步连续提交（正常、实体 auto、实体 `pointer-events:none`、外部 `::before`、内部 `cs-ai-disclosure-notice::before` 与 `::after`、移除恢复，5.3s 通过） |
| `NODE_OPTIONS="--max-old-space-size=4096" npm run build` | PASS (0) | 前端 `tsc -b` + `vite build` |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | PASS (0) | 后端 `tsc` + `check:build` |
| `npm run lint` | PASS (0) | 0 errors，64 warnings（<= 65 上限） |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | PASS (0) | 23/23 架构单测、Compose/边界/OpenAPI 与迁移安全全过 |
| `NODE_OPTIONS="--max-old-space-size=4096" npm test` | PASS (0) | **335/335 测试文件，3,091/3,091 用例全通过** |
| 9 套受影响后端单元与 PG16 集成套件（`probeError`, `openaiProvider`, `compatibleProvider`, `endpoint`, `cookies`, `ai-model-channel-registry`, `admin-ai-settings`, `refresh-token-wiring`, `support-after-sales-ai`，隔离 tmpfs PG16） | PASS (0) | **9/9 测试文件，118/118 用例全通过** |

## 未运行 / 无法验证

- 全量 Playwright E2E 套件、全量 6-shard 后端套件、真实 Redis/MinIO 集成与 GitHub CodeQL 扫描将在带 `run-e2e` 标签的 PR CI 中完整执行并逐项核实。

## 下一步

- 停等 Owner 明确指示：批准追加修复 R4 剩余 6 项（1 P0 / 2 P1 / 3 P2）并发起 Astra R5 复审，或调整验收范围/拆分处理。
