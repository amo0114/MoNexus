# Handoff: fix-debt-disclosure-probe-codeql

- **Spec / 契约**: [`docs/handoffs/fix-debt-disclosure-probe-codeql.contract.md`](fix-debt-disclosure-probe-codeql.contract.md)
- **审查记录**:
  - **R1 (`053d897c..7e6a230e`)**: `REQUEST_CHANGES`（1 P0 / 4 P1 / 3 P2）— [Astra 代码 R1 独立复审（053d897c..7e6a230e）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ace32ac2d-c3cb-46db-b3e1-795b5ccd30d1%3Adelegate-task%3Aastra-code-review-r1-7e6a230e)
  - **R2 (`053d897c..8f44d338`)**: `REQUEST_CHANGES`（1 P0 / 3 P1 / 3 P2）— [Astra 代码 R2 独立复审（053d897c..8f44d338）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ace32ac2d-c3cb-46db-b3e1-795b5ccd30d1%3Adelegate-task%3Aastra-code-review-r2-8f44d338)
  - **R3 (`053d897c..3ca33385`)**: `REQUEST_CHANGES`（0 P0 / 3 P1 / 1 P2）— [Astra 代码 R3 独立复审（053d897c..3ca33385）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ace32ac2d-c3cb-46db-b3e1-795b5ccd30d1%3Adelegate-task%3Aastra-code-review-r3-3ca33385)
  - **R4 (`053d897c..198db004`)**: `REQUEST_CHANGES`（1 P0 / 2 P1 / 3 P2）— [Astra 代码 R4 独立复审（053d897c..198db004）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ace32ac2d-c3cb-46db-b3e1-795b5ccd30d1%3Adelegate-task%3Aastra-code-review-r4-198db004)
  - **R5 (`053d897c..76cfbb98`)**: `REQUEST_CHANGES`（1 P0 / 2 P1 / 2 P2）— [Astra 代码 R5 独立复审（053d897c..76cfbb98）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Abbfaa461-105e-41b2-9c7c-9cb4d08025f0%3Adelegate-task%3Aastra-code-review-r5-76cfbb98)
  - **R6 (`053d897c..a3911c24`)**: `REQUEST_CHANGES`（2 P0 / 2 P1 / 0 P2）— [Astra 代码 R6 独立复审（053d897c..a3911c24）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Abbfaa461-105e-41b2-9c7c-9cb4d08025f0%3Adelegate-task%3Aastra-code-review-r6-a3911c24)
  - **R7 (`053d897c..bc20875b`)**: `REQUEST_CHANGES`（0 P0 / 2 P1 / 0 P2）— [Astra 代码 R7 独立复审（053d897c..bc20875b）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Abbfaa461-105e-41b2-9c7c-9cb4d08025f0%3Adelegate-task%3Aastra-code-review-r7-bc20875b)
  - **R8 (`053d897c..539eeda0`)**: `REQUEST_CHANGES`（0 P0 / 2 P1 / 0 P2）— [Astra 代码 R8 独立复审（053d897c..539eeda0）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Abbfaa461-105e-41b2-9c7c-9cb4d08025f0%3Adelegate-task%3Aastra-code-review-r8-539eeda0)
  - **R9 (`053d897c..93166da0`)**: `REQUEST_CHANGES`（0 P0 / 2 P1 / 0 P2）— [Astra 代码 R9 独立复审（053d897c..93166da0）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Abbfaa461-105e-41b2-9c7c-9cb4d08025f0%3Adelegate-task%3Aastra-code-review-r9-93166da0)
  - **R10 (`053d897c..40014fc0`)**: `REQUEST_CHANGES`（0 P0 / 2 P1 / 0 P2）— [Astra 代码 R10 独立复审（053d897c..40014fc0）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Abbfaa461-105e-41b2-9c7c-9cb4d08025f0%3Adelegate-task%3Aastra-code-review-r10-40014fc0)
- **当前状态**: **待 Astra R11 独立复审**（Owner 已明确授权持续修复-复审至 Astra `APPROVE`，不限轮次；R10 全部 2 项 P1 发现已根因闭环并完成本地验证；尚未推送、未创建 PR、未合并）
- **写入负责人**: Antigravity（更新时间 2026-12-28）
- **分支 / worktree**: `fix/debt-disclosure-probe-codeql` / `/root/projects/worktrees/fix-debt-disclosure-probe-codeql`
- **Base**: `053d897cbb0c418acf355ea2edbb77e4278c86e7`
- **隔离资源**: 临时 PG16 容器 `monexus-test-debt-cleanup`（`127.0.0.1:55439`，`monexus_test_debt`，tmpfs；待 PR 推送前清理）

## 已完成（附证据）

1. **小债 1：售后工单页 `aiDisclosureVersion` 2D 可视区门禁补齐**
   - [`src/utils/viewportVisibility.ts`](../../src/utils/viewportVisibility.ts) 的 `isDisclosureBannerActuallyVisible` 统一负责售前与售后真实可见性门禁：覆盖 `occludedByModal`、后台页签、CSS 隐藏、必显正文子树渲染与完整有效裁切区校验（区分精确轴对齐无圆角矩形 `exact: true` 与非矩形/圆角/未解析 `clip-path`，在 `pointer-events: auto` 下走 Blink 按必显正文文本叶节点行盒绑定的原生命中测试，在 `pointer-events: none` 下仅接受无裁切或精确矩形并对其余所有非矩形/未解析裁切 fail-closed；同时保留纯 `pointer-events: none` 正例与全部遮挡检测）；**严格保持**商家已读门禁 `getElement2DVisibilityState` 与 `053d897c` 基线一致。
   - [`SupportTicketPage.tsx`](../../src/pages/SupportTicketPage.tsx) 与 [`SupportNewPage.tsx`](../../src/pages/SupportNewPage.tsx) 完善未知结果幂等协调（跨非致命重试保键、AI 关闭不换键、首条创建消息核对、409 冲突锁定与带附件原键重放）。
   - 回归覆盖：[`viewportVisibility.test.ts`](../../src/utils/viewportVisibility.test.ts)、[`SupportTicketPage.test.tsx`](../../src/pages/SupportTicketPage.test.tsx)、[`SupportNewPage.test.tsx`](../../src/pages/SupportNewPage.test.tsx) 与 25 步真实 Chromium Playwright 回归 [`e2e/support-disclosure-occlusion.spec.ts`](../../e2e/support-disclosure-occlusion.spec.ts)。

2. **小债 2：AI 模型探针结构化错误诊断（保留状态码与脱敏上游摘要）**
   - [`server/src/lib/ai/probeError.ts`](../../server/src/lib/ai/probeError.ts) 与 [`openaiProvider.ts`](../../server/src/lib/ai/openaiProvider.ts) 完整覆盖多层脱敏（含 `%HH`/双编码/转义/Base64/Hex/空格分隔掩码与终态多视图 fail-closed 复核）、严格 JSON 解析边界、跨嵌套/顶层/`detail` 字段的展示摘要与分类信号分离、明确协议码与结构化非 `model` `upstream.param` 优先级，以及精确区分真实模型不可用（含带引号模型 ID）与模型参数不兼容（含无 `param` 与单/双/反引号参数名及 `for/on/with/in this model` 介词短语）。
   - `StructuredProbeError.upstreamCode` 与 `AdminLog.probeUpstreamCode` 走封闭白名单；业务 AI 默认 `captureUpstreamError = false` 与 `LlmError.message === code` 保持不变。

3. **小债 3：CodeQL Alert #24 存量误报根治**
   - 移除 [`server/src/app.ts`](../../server/src/app.ts) 全局 `app.use(cookieParser())`，全部 4 处认证 Cookie 读取替换为 [`server/src/lib/cookies.ts`](../../server/src/lib/cookies.ts) 的 `readRefreshTokenCookie(req)`，行为对齐旧解析器字符串语义并干净拒绝非字符串真值 JSON（`/refresh` 401、`/logout` 200）。

4. **Astra R10 剩余 2 项 P1 根治闭环（2/2 全部修复并补回归测试）**

| 级别 | R10 发现 | 修复位置与回归测试 |
|---|---|---|
| P1-01 | 非矩形裁切（`circle(140px at -100px -100px)`、`polygon(-100% -100%, 80% -100%, -100% 80%)`）在 `pointer-events: none` 下因外接矩形与正文重叠仍提交 `1.2` | `viewportVisibility.ts` 在 `getDisclosureClipPathRect` 返回 `{ rect, exact }` 明确区分精确轴对齐无圆角矩形与非矩形/圆角外接框；当目标禁用指针事件无法走 Blink 原生命中时，对全部非矩形（`exact: false`）与未解析（`'unverified'`）裁切保守 fail-closed，保留无裁切 `pointer-events: none` 对照正例（商家已读 `getElement2DVisibilityState` 零改动）；`viewportVisibility.test.ts` + `e2e/support-disclosure-occlusion.spec.ts` 25 步真实 Chromium 回归 |
| P1-02 | 参数名负向前瞻位于可选引号之前，导致无 `param` 时 `"For this model \"max_tokens\" is not supported."`（18 组引号 × 参数 × 400/422）误归为 `model_unavailable` | `probeError.ts` 将可选引号移至参数名负向前瞻之前并补充 `(?<!\b(?:for|on|with|in)\s+(?:this|that)\s+)` 介词主语排除，同时保留带引号真实模型 ID、结构化非 `model` `param` 与显式协议码优先级；`probeError.test.ts`（18 组矩阵 + 引号模型正例）+ `ai-model-channel-registry.test.ts` PG16 真实路由与 `AdminLog` 回归 |

5. **红线守卫**
   - 未触碰 `AiDisclosureBanner.tsx`、单向已读回执/800ms dwell/商家已读水印逻辑（`getElement2DVisibilityState` 与基线一致）、业务 AI 默认脱敏边界、支付/充值开关、`prisma/schema.prisma`、迁移、CI workflow、Dockerfile 或依赖版本。

## 待完成

- 提交本次 R10 修复快照并交由 **Astra（gpt-6.3-astra high + priority）** 进行 R11 独立复审，直至 `APPROVE`。
- Astra `APPROVE` 后：追加终态交接段落、清理临时 PG16 容器、推送分支并创建独立 PR（`base: develop`，创建即带 `run-e2e` 标签），逐项核对 GitHub Actions CI 与 CodeQL Alert #24 全绿后停等 Owner 批准合入。

## 已批准的设计决策

- 全部范围、红线与验收见 [`docs/handoffs/fix-debt-disclosure-probe-codeql.contract.md`](fix-debt-disclosure-probe-codeql.contract.md)。
- Owner 已于 2026-12-28 明确授权持续修复-复审直至 Astra `APPROVE`（不限轮次），撞 limit 只报告停下、不换渠道。

## 风险与阻断

- 当前无本地阻断；待 Astra R11 独立复审确认。
- CodeQL Alert #24 消除状态与全量 E2E 回归将在带 `run-e2e` 标签的 PR CI 中逐项核实。

## 验证记录（R10 修复提交前，基于 `40014fc0` + 全部 R10 修复）

| 命令 | 结果（exit code） | 备注 |
|---|---|---|
| `npx vitest run`（8 套受影响前端单测：`viewportVisibility`, `useMerchantReadReceiptDwell`, `SupportTicketPage`, `SupportNewPage`, `PreSalesAndBuyerSync`, `AdminAiModelRegistrySection`, `AdminAiSettingsPanel`, `tailwindVarOpacity`） | PASS (0) | 8/8 测试文件，143/143 用例全通过 |
| `NODE_OPTIONS="--max-old-space-size=4096" npm run build` | PASS (0) | 前端 `tsc -b` + `vite build` |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | PASS (0) | 后端 `tsc` + `check:build` |
| `npm run lint` | PASS (0) | 0 errors，64 warnings（<= 65 上限） |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | PASS (0) | 23/23 架构单测、Compose/边界/OpenAPI 与迁移安全全过 |
| `NODE_OPTIONS="--max-old-space-size=4096" npm test` | PASS (0) | **335/335 测试文件，3,092/3,092 用例全通过** |
| `CI=1 E2E_BASE_URL=http://127.0.0.1:5197 npx playwright test e2e/support-disclosure-occlusion.spec.ts --reporter=list` | PASS (0) | 真实 Chromium 25 步连续遮挡/滤镜/蒙版/外层裁切/非矩形裁切（`circle`/`polygon`/`path` × `auto`/`none`）/纯 `pointer-events:none` 与恢复回归通过（10.7s） |
| 9 套受影响后端单元与 PG16 集成套件（隔离 tmpfs PG16，`probeError`, `openaiProvider`, `compatibleProvider`, `endpoint`, `cookies`, `ai-model-channel-registry`, `admin-ai-settings`, `refresh-token-wiring`, `support-after-sales-ai`） | PASS (0) | **9/9 测试文件，121/121 用例全通过**（123.7s） |

## 未运行 / 无法验证

- 全量 Playwright E2E 套件、全量 6-shard 后端套件、真实 Redis/MinIO 集成与 GitHub CodeQL 扫描将在 Astra `APPROVE` 后推送带 `run-e2e` 标签的 PR CI 中完整执行并逐项核实。

## 下一步

- 启动 Astra R11 独立复审。
