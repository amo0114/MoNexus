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
- **当前状态**: **待 Astra R10 独立复审**（Owner 已明确授权持续修复-复审至 Astra `APPROVE`，不限轮次；R9 全部 2 项 P1 发现已根因闭环并完成本地验证；尚未推送、未创建 PR、未合并）
- **写入负责人**: Antigravity（更新时间 2026-12-28）
- **分支 / worktree**: `fix/debt-disclosure-probe-codeql` / `/root/projects/worktrees/fix-debt-disclosure-probe-codeql`
- **Base**: `053d897cbb0c418acf355ea2edbb77e4278c86e7`
- **隔离资源**: 临时 PG16 容器 `monexus-test-debt-cleanup`（`127.0.0.1:55439`，`monexus_test_debt`，tmpfs；待 PR 推送前清理）

## 已完成（附证据）

1. **小债 1：售后工单页 `aiDisclosureVersion` 2D 可视区门禁补齐**
   - [`src/utils/viewportVisibility.ts`](../../src/utils/viewportVisibility.ts) 的 `isDisclosureBannerActuallyVisible` 统一负责售前与售后真实可见性门禁：覆盖 `occludedByModal`、后台页签、CSS 隐藏、必显正文子树渲染与完整有效裁切区校验（含嵌套 `calc()` 的 `inset`/`xywh`/`rect`/`circle`/`ellipse`/`polygon` 解析、未解析非 `none` `clip-path` 在 `pointer-events: none` 无法走原生命中时保守 fail-closed、仅 `pointer-events: none` 正例保持可见、真实浏览器按正文文本叶节点行盒绑定原生命中测试 `top === target || target.contains(top)`，以及不透明 `pointer-events: none` / 内部实体子节点 / 外部与后代 `::before`/`::after` 伪元素遮挡）；同时**严格保持**商家已读门禁 `getElement2DVisibilityState` 与 `053d897c` 基线一致。
   - [`SupportTicketPage.tsx`](../../src/pages/SupportTicketPage.tsx) 与 [`SupportNewPage.tsx`](../../src/pages/SupportNewPage.tsx) 完善未知结果幂等协调（跨非致命重试保键、AI 关闭不换键、首条创建消息核对、409 冲突锁定与带附件原键重放）。
   - 回归覆盖：[`viewportVisibility.test.ts`](../../src/utils/viewportVisibility.test.ts)、[`SupportTicketPage.test.tsx`](../../src/pages/SupportTicketPage.test.tsx)、[`SupportNewPage.test.tsx`](../../src/pages/SupportNewPage.test.tsx) 与 21 步真实 Chromium Playwright 回归 [`e2e/support-disclosure-occlusion.spec.ts`](../../e2e/support-disclosure-occlusion.spec.ts)。

2. **小债 2：AI 模型探针结构化错误诊断（保留状态码与脱敏上游摘要）**
   - [`server/src/lib/ai/probeError.ts`](../../server/src/lib/ai/probeError.ts) 与 [`openaiProvider.ts`](../../server/src/lib/ai/openaiProvider.ts) 完整覆盖多层脱敏（含 `%HH`/双编码/转义/Base64/Hex/空格分隔掩码与终态多视图 fail-closed 复核）、严格 JSON 解析边界、跨嵌套/顶层/`detail` 字段的展示摘要与分类信号分离、明确协议码与结构化非 `model` `upstream.param` 优先级，以及精确区分真实模型不可用（`The model is not supported.`、`Model gpt-4o not found`）与模型参数不兼容（`For this model, max_tokens/temperature/response_format is not supported`）。
   - `StructuredProbeError.upstreamCode` 与 `AdminLog.probeUpstreamCode` 走封闭白名单；业务 AI 默认 `captureUpstreamError = false` 与 `LlmError.message === code` 保持不变。

3. **小债 3：CodeQL Alert #24 存量误报根治**
   - 移除 [`server/src/app.ts`](../../server/src/app.ts) 全局 `app.use(cookieParser())`，全部 4 处认证 Cookie 读取替换为 [`server/src/lib/cookies.ts`](../../server/src/lib/cookies.ts) 的 `readRefreshTokenCookie(req)`，行为对齐旧解析器字符串语义并干净拒绝非字符串真值 JSON（`/refresh` 401、`/logout` 200）。

4. **Astra R9 剩余 2 项 P1 根治闭环（2/2 全部修复并补回归测试）**

| 级别 | R9 发现 | 修复位置与回归测试 |
|---|---|---|
| P1-01 | 正文子节点同时设置 `clip-path: path("M -50 -50 h 4 v 4 h -4 Z")` 与 `pointer-events: none` 时，非空 `path()` 返回 `null` 且退回宿主背景命中仍提交 `1.2` | `viewportVisibility.ts` 将所有未解析几何盒的活跃非 `none` `clip-path`（如 `path(...)`/`shape(...)`/`url(#...)`）标记为 `'unverified'`，在目标正文禁用指针事件无法走原生命中时保守 fail-closed 省略版本，同时保留无裁切 `pointer-events: none` 对照正例（商家已读 `getElement2DVisibilityState` 零改动）；`viewportVisibility.test.ts` + `e2e/support-disclosure-occlusion.spec.ts` 21 步真实 Chromium 回归 |
| P1-02 | HTTP 400 `The model is not supported.` 与 HTTP 422 `Model gpt-4o not found`（`param=model`）误判为 `invalid_parameters` | `probeError.ts` 恢复明确模型主语的 `(?:is|was)? not (?:found|available|supported|enabled|accessible)` 匹配并对可选模型 ID 槽增加参数名负向前瞻（同步保留非 `model` `upstream.param` 优先）；`probeError.test.ts`（400/422 带及不带 `param=model` 正例与无逗号参数反例）+ `ai-model-channel-registry.test.ts` PG16 真实路由与 `AdminLog` 回归 |

5. **红线守卫**
   - 未触碰 `AiDisclosureBanner.tsx`、单向已读回执/800ms dwell/商家已读水印逻辑（`getElement2DVisibilityState` 与基线一致）、业务 AI 默认脱敏边界、支付/充值开关、`prisma/schema.prisma`、迁移、CI workflow、Dockerfile 或依赖版本。

## 待完成

- 提交本次 R9 修复快照并交由 **Astra（gpt-6.3-astra high + priority）** 进行 R10 独立复审，直至 `APPROVE`。
- Astra `APPROVE` 后：追加终态交接段落、清理临时 PG16 容器、推送分支并创建独立 PR（`base: develop`，创建即带 `run-e2e` 标签），逐项核对 GitHub Actions CI 与 CodeQL Alert #24 全绿后停等 Owner 批准合入。

## 已批准的设计决策

- 全部范围、红线与验收见 [`docs/handoffs/fix-debt-disclosure-probe-codeql.contract.md`](fix-debt-disclosure-probe-codeql.contract.md)。
- Owner 已于 2026-12-28 明确授权持续修复-复审直至 Astra `APPROVE`（不限轮次），撞 limit 只报告停下、不换渠道。

## 风险与阻断

- 当前无本地阻断；待 Astra R10 独立复审确认。
- CodeQL Alert #24 消除状态与全量 E2E 回归将在带 `run-e2e` 标签的 PR CI 中逐项核实。

## 验证记录（R9 修复提交前，基于 `93166da0` + 全部 R9 修复）

| 命令 | 结果（exit code） | 备注 |
|---|---|---|
| `npx vitest run`（8 套受影响前端单测：`viewportVisibility`, `useMerchantReadReceiptDwell`, `SupportTicketPage`, `SupportNewPage`, `PreSalesAndBuyerSync`, `AdminAiModelRegistrySection`, `AdminAiSettingsPanel`, `tailwindVarOpacity`） | PASS (0) | 8/8 测试文件，143/143 用例全通过 |
| `NODE_OPTIONS="--max-old-space-size=4096" npm run build` | PASS (0) | 前端 `tsc -b` + `vite build` |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | PASS (0) | 后端 `tsc` + `check:build` |
| `npm run lint` | PASS (0) | 0 errors，64 warnings（<= 65 上限） |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | PASS (0) | 23/23 架构单测、Compose/边界/OpenAPI 与迁移安全全过 |
| `NODE_OPTIONS="--max-old-space-size=4096" npm test` | PASS (0) | **335/335 测试文件，3,092/3,092 用例全通过** |
| `CI=1 E2E_BASE_URL=http://127.0.0.1:5197 npx playwright test e2e/support-disclosure-occlusion.spec.ts --reporter=list` | PASS (0) | 真实 Chromium 21 步连续遮挡/滤镜/蒙版/外层裁切/`inset(calc)`/`circle`/`ellipse`/`path+pointer-events:none`/仅 `pointer-events:none` 与恢复回归通过（10.7s） |
| 9 套受影响后端单元与 PG16 集成套件（隔离 tmpfs PG16，`probeError`, `openaiProvider`, `compatibleProvider`, `endpoint`, `cookies`, `ai-model-channel-registry`, `admin-ai-settings`, `refresh-token-wiring`, `support-after-sales-ai`） | PASS (0) | **9/9 测试文件，121/121 用例全通过**（120.4s） |

## 未运行 / 无法验证

- 全量 Playwright E2E 套件、全量 6-shard 后端套件、真实 Redis/MinIO 集成与 GitHub CodeQL 扫描将在 Astra `APPROVE` 后推送带 `run-e2e` 标签的 PR CI 中完整执行并逐项核实。

## 下一步

- 启动 Astra R10 独立复审。
