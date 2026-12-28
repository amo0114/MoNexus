# Handoff: fix-debt-disclosure-probe-codeql

- **Spec / 契约**: [`docs/handoffs/fix-debt-disclosure-probe-codeql.contract.md`](fix-debt-disclosure-probe-codeql.contract.md)
- **审查记录**:
  - **R1 (`053d897c..7e6a230e`)**: `REQUEST_CHANGES`（1 P0 / 4 P1 / 3 P2）— [Astra 代码 R1 独立复审（053d897c..7e6a230e）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ace32ac2d-c3cb-46db-b3e1-795b5ccd30d1%3Adelegate-task%3Aastra-code-review-r1-7e6a230e)
  - **R2 (`053d897c..8f44d338`)**: `REQUEST_CHANGES`（1 P0 / 3 P1 / 3 P2）— [Astra 代码 R2 独立复审（053d897c..8f44d338）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ace32ac2d-c3cb-46db-b3e1-795b5ccd30d1%3Adelegate-task%3Aastra-code-review-r2-8f44d338)
  - **R3 (`053d897c..3ca33385`)**: `REQUEST_CHANGES`（0 P0 / 3 P1 / 1 P2）— [Astra 代码 R3 独立复审（053d897c..3ca33385）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ace32ac2d-c3cb-46db-b3e1-795b5ccd30d1%3Adelegate-task%3Aastra-code-review-r3-3ca33385)
  - **R4 (`053d897c..198db004`)**: `REQUEST_CHANGES`（1 P0 / 2 P1 / 3 P2）— [Astra 代码 R4 独立复审（053d897c..198db004）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ace32ac2d-c3cb-46db-b3e1-795b5ccd30d1%3Adelegate-task%3Aastra-code-review-r4-198db004)
  - **R5 (`053d897c..76cfbb98`)**: `REQUEST_CHANGES`（1 P0 / 2 P1 / 2 P2）— [Astra 代码 R5 独立复审（053d897c..76cfbb98）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Abbfaa461-105e-41b2-9c7c-9cb4d08025f0%3Adelegate-task%3Aastra-code-review-r5-76cfbb98)
- **当前状态**: **已停等 Owner 决策**（Owner 授权追加的 1 轮修复 + Astra R5 已完成，R5 仍为 `REQUEST_CHANGES`，按规程停止自动循环；未推送、未创建 PR、未合并）
- **写入负责人**: Antigravity（更新时间 2026-12-28）
- **分支 / worktree**: `fix/debt-disclosure-probe-codeql` / `/root/projects/worktrees/fix-debt-disclosure-probe-codeql`
- **Base**: `origin/develop@053d897cbb0c418acf355ea2edbb77e4278c86e7`
- **代码最新固定 SHA**: `76cfbb983809c20fc476430c4bc23fed4c1c1825`
- **隔离资源**: 临时 PG16 容器 `monexus-test-debt-cleanup` 已清理

## 已完成（附证据）

1. **小债 1：售后工单页 `aiDisclosureVersion` 2D 可视区门禁补齐**
   - [`src/utils/viewportVisibility.ts`](../../src/utils/viewportVisibility.ts) 的 `isDisclosureBannerActuallyVisible` 统一负责售前（[`PreSalesChatPanel.tsx`](../../src/components/preSales/PreSalesChatPanel.tsx)）与售后（[`SupportTicketPage.tsx`](../../src/pages/SupportTicketPage.tsx) 双布局、[`SupportNewPage.tsx`](../../src/pages/SupportNewPage.tsx)）真实可见性判定，并严格保持 `getElement2DVisibilityState`（商家已读门禁）与 `origin/develop` 基线完全一致。
   - [`SupportTicketPage.tsx`](../../src/pages/SupportTicketPage.tsx) 与 [`SupportNewPage.tsx`](../../src/pages/SupportNewPage.tsx) 完善未知结果幂等协调：跨非致命重试保留原 `Idempotency-Key`/原告知快照/初始水位；AI 关闭时不换键；`SupportNewPage` 文本 GET 核对严格仅核验首条创建消息 `detail.messages[0]`；区分 `409` 已确认冲突（锁定 `confirmedConflictTicketNos` 不重放不误认）与仅由 GET 发现的带附件会话（恢复原告知条件后允许原键 + 原附件重放由服务端 SHA-256 `requestHash` 权威裁定）。
   - 回归覆盖：[`viewportVisibility.test.ts`](../../src/utils/viewportVisibility.test.ts)、[`SupportTicketPage.test.tsx`](../../src/pages/SupportTicketPage.test.tsx)、[`SupportNewPage.test.tsx`](../../src/pages/SupportNewPage.test.tsx) 与真实 Chromium Playwright 回归 [`e2e/support-disclosure-occlusion.spec.ts`](../../e2e/support-disclosure-occlusion.spec.ts)。

2. **小债 2：AI 模型探针结构化错误诊断（保留状态码与脱敏上游摘要）**
   - [`server/src/lib/ai/probeError.ts`](../../server/src/lib/ai/probeError.ts) 补齐独立于整词首尾匹配的掩码凭据回显脱敏规则（覆盖 `key=abcd****wxyz.`、圆点掩码 `••••`/`●`/`·`/`∗`/`‧`/`∙`、括号/句末标点、仅前缀/仅后缀掩码及严格有界量词），叠加完整 Key、URL 编码、步长 1 全偏移 6/7/8+ 字符连续片段（及含数字/标点 5 字符片段）、Bearer/Header/JWT/URL/PEM/长令牌脱敏，以及 `StructuredProbeError.upstreamCode` / `AdminLog.probeUpstreamCode` 封闭白名单。
   - [`server/src/lib/ai/endpoint.ts`](../../server/src/lib/ai/endpoint.ts) 与 [`openaiProvider.ts`](../../server/src/lib/ai/openaiProvider.ts) 在 OpenAI SDK 有损转换前直接从已受 16 KiB 上限约束的响应体提取脱敏结构化字段（仅在探针路径开启，业务 AI 默认 `captureUpstreamError = false` 与 `LlmError.message === code` 边界不变），确保扁平 `{ error: "string", code, message }` 在生成探针与连接探针中均不丢分类。
   - 调整 `classifyProbeError` 优先级：明确协议参数码（`EXPLICIT_PARAMETER_CODES`）先于通用 `403 -> model_unavailable` 兜底；前端 [`AdminAiModelRegistrySection.tsx`](../../src/components/admin/AdminAiModelRegistrySection.tsx) 去除 `rate_limited` 文案硬编码 `（429）`，仅显示真实 `httpStatus`。

3. **小债 3：CodeQL Alert #24 存量误报根治**
   - 移除 [`server/src/app.ts`](../../server/src/app.ts) 全局 `app.use(cookieParser())`，4 处认证 Cookie 读取替换为 [`server/src/lib/cookies.ts`](../../server/src/lib/cookies.ts) 的 `readRefreshTokenCookie(req)`；字符串语义（含单双引号、`j:` 字符串/假值/非法 JSON）与旧解析器对照通过，非字符串真值 JSON 统一拒绝为 `undefined`（`/refresh` 401、`/logout` 200）。

4. **Astra R4 剩余 6 项闭环（6/6 全部修复并补回归测试）**

| 级别 | R4 发现 | 修复位置与回归测试 |
|---|---|---|
| P0-01 | 紧邻 `=`/标点或使用圆点掩码 `••••` 的前后 4 位密钥回显渗出 `upstreamSummary` | `probeError.ts` 在分词前直接按有界量词匹配掩码前缀/后缀（含 `**`/`...`/`…`/`•`/`●`/`·`/`∗`/`‧`/`∙`/`#`/`---`/`___`/`xxx`）；`probeError.test.ts` + `ai-model-channel-registry.test.ts` 真实 Express/PG16 路由双重回归 |
| P1-01 | OpenAI SDK 路径对扁平错误体（字符串 `error` + 顶层 `code`/`message`）丢失分类 | `endpoint.ts` `createBoundedErrorAiFetch` 新增 `onErrorBody` 回调 + `openaiProvider.ts` 在 SDK 转换前提取并合并脱敏结构化字段（覆盖生成探针与连接探针）；`openaiProvider.test.ts` 真实 SDK 5 场景双路径回归 |
| P1-02 | `SupportNewPage` GET 核对 `detail.messages.some()` 误将其他客户端后续回复认作本次创建成功 | `SupportNewPage.tsx` 仅核对首条消息 `detail.messages[0]`；`SupportNewPage.test.tsx` 后续同正文回复反例回归 |
| P2-01 | 带附件新建首次成功但响应丢失后，恢复可见时被 GET 发现的会话阻断原键重放 | `SupportNewPage.tsx` 区分 409 已确认冲突（`confirmedConflictTicketNos`）与 GET 发现的带附件会话，满足告知条件时允许原键 + 原附件重放确认；`SupportNewPage.test.tsx` 完整时序回归 |
| P2-02 | HTTP 403 通用 `model_unavailable` 兜底覆盖明确 `invalid_parameters` 错误码 | `probeError.ts` 将通用 403 兜底移至参数码与参数信号判定之后；`probeError.test.ts` + `openaiProvider.test.ts` `403 + invalid_parameters` 回归 |
| P2-03 | `AdminAiModelRegistrySection.tsx` 限流提示硬编码 `（429）` 与 HTTP 400 限流冲突 | `AdminAiModelRegistrySection.tsx:109` 去除硬编码 `（429）`；`AdminAiModelRegistrySection.test.tsx` `400 + rate_limit_exceeded` UI 回归 |

5. **红线守卫**
   - 未触碰 `AiDisclosureBanner.tsx`、单向已读回执/800ms dwell/商家已读水印逻辑（`getElement2DVisibilityState` 与 `origin/develop` 基线一致）、业务 AI 默认脱敏边界、支付/充值开关、`prisma/schema.prisma`、迁移、CI workflow、Dockerfile 或依赖版本。

## 待完成（已暂停，等待 Owner 决策）

- R4 的 6 项发现中，R4 P1-02（首条消息核对）、R4 P2-01（带附件原键重放）、R4 P2-03（限流文案去硬编码 429）已关闭；R5 检出剩余/相邻 5 项（1 P0 / 2 P1 / 2 P2）：
  1. **[R5 P0-01]** `server/src/lib/ai/probeError.ts:275-297`：单侧空格分隔掩码（`key=<前4> ****.` / `key=•••• <后4>.`）及全角星号（`＊＊＊＊`）仍可渗出 `probeError.upstreamSummary`（未入 `AdminLog`）。建议做 NFKC 归一化 + 统一单/双侧可选空白与泛化掩码符，或对含可疑密钥前/后缀的自由文本直接保守降级丢弃。
  2. **[R5 P1-01]** `server/src/lib/ai/probeError.ts:420-438`：扁平错误体同时含 `detail` 与顶层 `code`/`message` 时，`extractFastApiDetail()` 提前返回导致顶层 `code`（如 `quota_not_enough`）丢失。
  3. **[R5 P1-02]** `src/utils/viewportVisibility.ts:195, 233-249, 851`：测试注入的告知条内部固定不透明 `pointer-events:none` 实体子节点，或告知节点 `filter: opacity(0)` 时仍提交 `aiDisclosureVersion`（Astra 备注：上述样式由测试注入，未确认现有正常页面操作会主动生成）。
  4. **[R5 P2-01]** `server/src/lib/ai/probeError.ts:207, 715-729`：HTTP 403 `code=invalid_parameters` 且 `message="Invalid model parameters"` 时，模糊文本正则 `invalid[_\s-]?model` 抢先命中覆盖明确参数码。
  5. **[R5 P2-02]** `server/src/lib/ai/openaiProvider.ts:111-144`：同一开启 `captureUpstreamError` 的 provider 实例并发调用时，共享 `lastPreSdkUpstream` 会串线（当前 `aiModelRegistry.ts` 每次验证均新建单次实例，实际路由未触发）。

## 已批准的设计决策

- 全部范围、红线与验收见 [`docs/handoffs/fix-debt-disclosure-probe-codeql.contract.md`](fix-debt-disclosure-probe-codeql.contract.md)。

## 风险与阻断

- **阻断**：Owner 授权追加的 1 轮修复 + Astra R5 复审结果为 `REQUEST_CHANGES`（1 P0 / 2 P1 / 2 P2），已按规程停止自动修复循环，等待 Owner 决策。
- CodeQL Alert #24 消除状态与全量 E2E 回归待 Owner 决策并推送 PR 后在 GitHub Actions / Code Scanning 中最终核实。

## 验证记录（R4 修复提交前，基于 `89622912` + 全部 R4 修复）

| 命令 | 结果（exit code） | 备注 |
|---|---|---|
| 8 套受影响前端单测（`viewportVisibility`, `useMerchantReadReceiptDwell`, `SupportTicketPage`, `SupportNewPage`, `PreSalesAndBuyerSync`, `AdminAiModelRegistrySection`, `AdminAiSettingsPanel`, `tailwindVarOpacity`） | PASS (0) | 8/8 测试文件，143/143 用例全通过（零 jsdom 告警） |
| `NODE_OPTIONS="--max-old-space-size=4096" npm run build` | PASS (0) | 前端 `tsc -b` + `vite build` |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | PASS (0) | 后端 `tsc` + `check:build` |
| `npm run lint` | PASS (0) | 0 errors，64 warnings（<= 65 上限） |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | PASS (0) | 23/23 架构单测、Compose/边界/OpenAPI 与迁移安全全过 |
| `NODE_OPTIONS="--max-old-space-size=4096" npm test` | PASS (0) | **335/335 测试文件，3,092/3,092 用例全通过** |
| `CI=1 E2E_BASE_URL=http://127.0.0.1:5196 npx playwright test e2e/support-disclosure-occlusion.spec.ts --reporter=list` | PASS (0) | 真实 Chromium 7 步连续遮挡与恢复回归通过（5.1s） |
| 9 套受影响后端单元与 PG16 集成套件（`probeError`, `openaiProvider`, `compatibleProvider`, `endpoint`, `cookies`, `ai-model-channel-registry`, `admin-ai-settings`, `refresh-token-wiring`, `support-after-sales-ai`，隔离 tmpfs PG16） | PASS (0) | **9/9 测试文件，119/119 用例全通过** |

## 未运行 / 无法验证

- 全量 Playwright E2E 套件、全量 6-shard 后端套件、真实 Redis/MinIO 集成与 GitHub CodeQL 扫描将在带 `run-e2e` 标签的 PR CI 中完整执行并逐项核实。

## 下一步

- 停等 Owner 决策：是否批准再追加一轮针对 R5 剩余 5 项（尤其确定 P0-01 脱敏策略：继续收紧 NFKC/泛化掩码匹配，或对任何命中已知 Key 4 字符前后缀+掩码/非字母符号的自由文本直接保守清空 `upstreamSummary`；以及是否补齐 P1-02 两类测试注入 CSS 边角）并复审至 `APPROVE`。
