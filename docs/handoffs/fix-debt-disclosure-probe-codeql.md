# Handoff: fix-debt-disclosure-probe-codeql

- **Spec / 契约**: [`docs/handoffs/fix-debt-disclosure-probe-codeql.contract.md`](fix-debt-disclosure-probe-codeql.contract.md)
- **审查记录**:
  - **R1 (`053d897c..7e6a230e`)**: `REQUEST_CHANGES`（1 P0 / 4 P1 / 3 P2）— [Astra 代码 R1 独立复审（053d897c..7e6a230e）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ace32ac2d-c3cb-46db-b3e1-795b5ccd30d1%3Adelegate-task%3Aastra-code-review-r1-7e6a230e)
  - **R2 (`053d897c..8f44d338`)**: `REQUEST_CHANGES`（1 P0 / 3 P1 / 3 P2）— [Astra 代码 R2 独立复审（053d897c..8f44d338）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ace32ac2d-c3cb-46db-b3e1-795b5ccd30d1%3Adelegate-task%3Aastra-code-review-r2-8f44d338)
  - **R3 (`053d897c..3ca33385`)**: `REQUEST_CHANGES`（0 P0 / 3 P1 / 1 P2）— [Astra 代码 R3 独立复审（053d897c..3ca33385）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ace32ac2d-c3cb-46db-b3e1-795b5ccd30d1%3Adelegate-task%3Aastra-code-review-r3-3ca33385)
  - **R4 (`053d897c..198db004`)**: `REQUEST_CHANGES`（1 P0 / 2 P1 / 3 P2）— [Astra 代码 R4 独立复审（053d897c..198db004）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ace32ac2d-c3cb-46db-b3e1-795b5ccd30d1%3Adelegate-task%3Aastra-code-review-r4-198db004)
  - **R5 (`053d897c..76cfbb98`)**: `REQUEST_CHANGES`（1 P0 / 2 P1 / 2 P2）— [Astra 代码 R5 独立复审（053d897c..76cfbb98）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Abbfaa461-105e-41b2-9c7c-9cb4d08025f0%3Adelegate-task%3Aastra-code-review-r5-76cfbb98)
  - **R6 (`053d897c..a3911c24`)**: `REQUEST_CHANGES`（2 P0 / 2 P1 / 0 P2）— [Astra 代码 R6 独立复审（053d897c..a3911c24）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Abbfaa461-105e-41b2-9c7c-9cb4d08025f0%3Adelegate-task%3Aastra-code-review-r6-a3911c24)
- **当前状态**: **已停等 Owner 决策**（Owner 授权追加的 R6 复审已完成，结果为 `REQUEST_CHANGES`，按授权边界停止自动循环；未推送、未创建 PR、未合并）
- **写入负责人**: Antigravity（更新时间 2026-12-28）
- **分支 / worktree**: `fix/debt-disclosure-probe-codeql` / `/root/projects/worktrees/fix-debt-disclosure-probe-codeql`
- **Base**: `origin/develop@053d897cbb0c418acf355ea2edbb77e4278c86e7`
- **代码最新固定 SHA**: `a3911c247f15dcc2af30f0be747dd78e7677137a`
- **隔离资源**: 临时 PG16 容器 `monexus-test-debt-cleanup` 已清理

## 已完成（附证据）

1. **小债 1：售后工单页 `aiDisclosureVersion` 2D 可视区门禁补齐**
   - [`src/utils/viewportVisibility.ts`](../../src/utils/viewportVisibility.ts) 的 `isDisclosureBannerActuallyVisible` 统一负责售前与售后真实可见性门禁：覆盖 `occludedByModal`、后台页签、CSS 隐藏、`filter: opacity(0)` 与累积透明滤镜、真实布局 2D 交集、9 点命中测试、外部不透明 `pointer-events: none` 遮罩、告知条内部定位不透明实体子节点遮罩及外部/宿主/后代 `::before`/`::after` 伪元素遮挡；同时**严格保持**商家已读门禁 `getElement2DVisibilityState` 与 `origin/develop` 基线 100% 一致。
   - [`SupportTicketPage.tsx`](../../src/pages/SupportTicketPage.tsx) 与 [`SupportNewPage.tsx`](../../src/pages/SupportNewPage.tsx) 完善未知结果幂等协调（跨非致命重试保键、AI 关闭不换键、首条创建消息核对、409 冲突锁定与带附件原键重放）。
   - 回归覆盖：[`viewportVisibility.test.ts`](../../src/utils/viewportVisibility.test.ts)、[`SupportTicketPage.test.tsx`](../../src/pages/SupportTicketPage.test.tsx)、[`SupportNewPage.test.tsx`](../../src/pages/SupportNewPage.test.tsx) 与 9 步真实 Chromium Playwright 回归 [`e2e/support-disclosure-occlusion.spec.ts`](../../e2e/support-disclosure-occlusion.spec.ts)。

2. **小债 2：AI 模型探针结构化错误诊断（保留状态码与脱敏上游摘要）**
   - [`server/src/lib/ai/probeError.ts`](../../server/src/lib/ai/probeError.ts)：
     - 4 层防泄密管道：NFKC 归一化 + 零宽字符剥离 → 完整/URL 编码 Key 替换 → 通用掩码（ASCII + 任意连续非 ASCII 符号/标点）与单/双侧可选空白脱敏 + 步长 1 全偏移 6 字符（及含数字/标点 5 字符）切片扫描 → 终态 fail-closed 复核（若任意 6 字符切片、同时残留前后 4 字符或凭据/掩码上下文中残留前后 4 字符，直接保守丢弃 `upstreamSummary` 返回 `null`）；`StructuredProbeError.upstreamCode` 与 `AdminLog.probeUpstreamCode` 统一走封闭白名单。
     - `extractSummaryFromParsedJson` 合并顶层 `code`/`type`/`param`/`message` 与 `detail`，不再因存在 `detail` 提前返回丢失顶层错误码。
     - `classifyProbeError` 采用两阶段分类：Phase A 明确白名单协议码（余额/鉴权/限流/模型/参数）始终先于 Phase B 模糊自然语言正则与通用状态码兜底。
   - [`server/src/lib/ai/endpoint.ts`](../../server/src/lib/ai/endpoint.ts) 与 [`openaiProvider.ts`](../../server/src/lib/ai/openaiProvider.ts) 保持业务 AI 默认 `captureUpstreamError = false` 与 `LlmError.message === code`；探针路径按单次调用隔离预解析 16 KiB 有界错误体，消除并发串线。

3. **小债 3：CodeQL Alert #24 存量误报根治**
   - 移除 [`server/src/app.ts`](../../server/src/app.ts) 全局 `app.use(cookieParser())`，全部 4 处认证 Cookie 读取替换为 [`server/src/lib/cookies.ts`](../../server/src/lib/cookies.ts) 的 `readRefreshTokenCookie(req)`，行为对齐旧解析器字符串语义并干净拒绝非字符串真值 JSON（`/refresh` 401、`/logout` 200）。

4. **Astra R5 剩余 5 项根治闭环（5/5 全部修复并补回归测试）**

| 级别 | R5 发现 | 修复位置与回归测试 |
|---|---|---|
| P0-01 | 单侧空格分隔掩码（`key=<p4> ****.`、`key=•••• <s4>.`）与全角星号（`＊＊＊＊`）泄露片段 | `probeError.ts` 增加 NFKC 归一化 + 零宽剥离 + 通用非 ASCII 符号掩码与单/双侧可选空白匹配 + 终态 `hasResidualKnownKeyLeak` 保守丢弃兜底；`probeError.test.ts` + `ai-model-channel-registry.test.ts` 真实 PG16 路由回归 |
| P1-01 | 扁平错误体含 `detail` 时提前返回丢失顶层 `code`（如 `quota_not_enough`） | `probeError.ts` `extractSummaryFromParsedJson` 合并顶层字段与 `detail`；`probeError.test.ts` + `openaiProvider.test.ts` 双路径回归 |
| P1-02 | 测试注入的告知条内部实体子节点遮挡与 `filter: opacity(0)` 未拦截 | `viewportVisibility.ts` 在告知专用路径增加 `isDisclosureFilterVisible` 及 `insideTarget` 定位不透明实体子节点检测（商家已读 `getElement2DVisibilityState` 保持 `includePseudoElements = false` 不变）；`viewportVisibility.test.ts` + `e2e/support-disclosure-occlusion.spec.ts` 9 步真实 Chromium 回归 |
| P2-01 | 模糊模型文本正则 `invalid_model` 覆盖 `403 + code=invalid_parameters + message="Invalid model parameters"` | `probeError.ts` 两阶段分类（明确协议码全部优先于模糊文本正则）+ 收紧 `invalid_model` 负向前瞻；`probeError.test.ts` + `openaiProvider.test.ts` 双路径回归 |
| P2-02 | 同一 OpenAI 探针实例并发调用时 `lastPreSdkUpstream` 串线 | `openaiProvider.ts` 对 `captureUpstreamError: true` 改为单次调用隔离的局部预解析捕获，移除实例共享状态；`openaiProvider.test.ts` 并发重叠调用零串线回归 |

5. **红线守卫**
   - 未触碰 `AiDisclosureBanner.tsx`、单向已读回执/800ms dwell/商家已读水印逻辑（`getElement2DVisibilityState` 与 `origin/develop` 基线一致）、业务 AI 默认脱敏边界、支付/充值开关、`prisma/schema.prisma`、迁移、CI workflow、Dockerfile 或依赖版本。

## 待完成（已暂停，等待 Owner 决策）

- R5 的 5 项发现中，R5 P2-01（明确参数码先于模糊文本正则）与 R5 P2-02（OpenAI 探针并发局部捕获隔离）已关闭，R5 全部原始复现样例均通过；R6 扩大输入与合成 CSS 场景后检出 2 P0 / 2 P1：
  1. **[R6 P0-01]** `server/src/lib/ai/probeError.ts:255-318`：逐字节 `%HH` 百分号编码完整密钥及单字符空格分隔掩码（`Rejected <p4> • • • •`）绕过当前规则，进入 `probeError.upstreamSummary`。
  2. **[R6 P0-02]** `server/src/lib/ai/probeError.ts:490-511, 363-369`：合法 JSON 不含已识别诊断字段时回退为原始纯文本，导致嵌套 `debug["x-api-key"]`（引号键名）绕过赋值脱敏正则泄露。
  3. **[R6 P1-01]** `src/utils/viewportVisibility.ts:182-282`：测试注入的合成 CSS（内容子节点 `filter: opacity(0)`、宿主 `content-visibility: hidden`、宿主透明 `mask-image`）仍提交 `1.2`。
  4. **[R6 P1-02]** `server/src/lib/ai/probeError.ts:438-475`：通用类型（如 `invalid_request_error`）与余额不足 `message`、无意义 `detail` 并存（或嵌套 `error.type` + 顶层余额不足 `message`）时，仅保留单一优先摘要导致余额诊断信号丢失。
- **结构性收敛建议（需 Owner 裁定边界，避免无限对抗枚举）**：
  - `P0-02`（JSON 解析成功但无识别字段时绝不回退原始 JSON 纯文本）与 `P1-02`（分离展示摘要与全字段分类信号）均为明确代码缺陷，修复清晰直接；
  - `P0-01`（自由文本 `upstreamSummary` 对抗任意编码/掩码变形）与 `P1-01`（合成 CSS 如 `mask-image`/`color:transparent`/`clip-path` 的无限样式枚举）建议在契约中由 Owner 明确闭环边界（例如：自由文本 `upstreamSummary` 改为严格封闭模板或明确非对抗编码边界 + 补 `%HH` 解码与分隔掩码检查；告知可见性契约锁定售前对等 + 真实布局/遮挡范围，不无限追逐测试注入的任意 GPU 视觉属性）。

## 已批准的设计决策

- 全部范围、红线与验收见 [`docs/handoffs/fix-debt-disclosure-probe-codeql.contract.md`](fix-debt-disclosure-probe-codeql.contract.md)。

## 风险与阻断

- **阻断**：Astra R6 返回 `REQUEST_CHANGES`（2 P0 / 2 P1），本次追加授权轮次已结束，自动循环已停止，等待 Owner 明确边界裁定与下一步指示。
- CodeQL Alert #24 消除状态与全量 E2E 回归待 Owner 决策并推送 PR 后在 GitHub Actions / Code Scanning 中最终核实。

## 验证记录（R5 修复提交前，基于 `fce2095f` + 全部 R5 修复）

| 命令 | 结果（exit code） | 备注 |
|---|---|---|
| 8 套受影响前端单测（`viewportVisibility`, `useMerchantReadReceiptDwell`, `SupportTicketPage`, `SupportNewPage`, `PreSalesAndBuyerSync`, `AdminAiModelRegistrySection`, `AdminAiSettingsPanel`, `tailwindVarOpacity`） | PASS (0) | 8/8 测试文件，143/143 用例全通过（零 jsdom 告警） |
| `NODE_OPTIONS="--max-old-space-size=4096" npm run build` | PASS (0) | 前端 `tsc -b` + `vite build` |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | PASS (0) | 后端 `tsc` + `check:build` |
| `npm run lint` | PASS (0) | 0 errors，64 warnings（<= 65 上限） |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | PASS (0) | 23/23 架构单测、Compose/边界/OpenAPI 与迁移安全全过 |
| `NODE_OPTIONS="--max-old-space-size=4096" npm test` | PASS (0) | **335/335 测试文件，3,092/3,092 用例全通过** |
| `CI=1 E2E_BASE_URL=http://127.0.0.1:5197 npx playwright test e2e/support-disclosure-occlusion.spec.ts --reporter=list` | PASS (0) | 真实 Chromium 9 步连续遮挡/滤镜与恢复回归通过（5.4s） |
| 9 套受影响后端单元与 PG16 集成套件（隔离 tmpfs PG16） | PASS (0) | 其余 8 套（`probeError`, `compatibleProvider`, `endpoint`, `cookies`, `ai-model-channel-registry`, `admin-ai-settings`, `refresh-token-wiring`, `support-after-sales-ai`）95/95 通过 + 修正并发测试起始屏障后重跑 `openaiProvider.test.ts` + `probeError.test.ts` 34/34 通过（合计 9/9 文件、120/120 用例全通过） |

## 未运行 / 无法验证

- 全量 Playwright E2E 套件、全量 6-shard 后端套件、真实 Redis/MinIO 集成与 GitHub CodeQL 扫描将在带 `run-e2e` 标签的 PR CI 中完整执行并逐项核实。

## 下一步

- 停等 Owner 决策：锁定 `upstreamSummary` 脱敏/封闭边界与告知可见性合成 CSS 边界后，再决定是否做最后一次收敛修复并复审，或调整验收范围直接推进。
