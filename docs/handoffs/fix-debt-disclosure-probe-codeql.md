# Handoff: fix-debt-disclosure-probe-codeql

- **Spec / 契约**: [`docs/handoffs/fix-debt-disclosure-probe-codeql.contract.md`](fix-debt-disclosure-probe-codeql.contract.md)
- **审查记录**:
  - **R1 (`053d897c..7e6a230e`)**: `REQUEST_CHANGES`（1 P0 / 4 P1 / 3 P2）— [Astra 代码 R1 独立复审（053d897c..7e6a230e）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ace32ac2d-c3cb-46db-b3e1-795b5ccd30d1%3Adelegate-task%3Aastra-code-review-r1-7e6a230e)
  - **R2 (`053d897c..8f44d338`)**: `REQUEST_CHANGES`（1 P0 / 3 P1 / 3 P2）— [Astra 代码 R2 独立复审（053d897c..8f44d338）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ace32ac2d-c3cb-46db-b3e1-795b5ccd30d1%3Adelegate-task%3Aastra-code-review-r2-8f44d338)
  - **R3 (`053d897c..3ca33385`)**: `REQUEST_CHANGES`（0 P0 / 3 P1 / 1 P2）— [Astra 代码 R3 独立复审（053d897c..3ca33385）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ace32ac2d-c3cb-46db-b3e1-795b5ccd30d1%3Adelegate-task%3Aastra-code-review-r3-3ca33385)
  - **R4 (`053d897c..198db004`)**: `REQUEST_CHANGES`（1 P0 / 2 P1 / 3 P2）— [Astra 代码 R4 独立复审（053d897c..198db004）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ace32ac2d-c3cb-46db-b3e1-795b5ccd30d1%3Adelegate-task%3Aastra-code-review-r4-198db004)
  - **R5 (`053d897c..76cfbb98`)**: `REQUEST_CHANGES`（1 P0 / 2 P1 / 2 P2）— [Astra 代码 R5 独立复审（053d897c..76cfbb98）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Abbfaa461-105e-41b2-9c7c-9cb4d08025f0%3Adelegate-task%3Aastra-code-review-r5-76cfbb98)
  - **R6 (`053d897c..a3911c24`)**: `REQUEST_CHANGES`（2 P0 / 2 P1 / 0 P2）— [Astra 代码 R6 独立复审（053d897c..a3911c24）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Abbfaa461-105e-41b2-9c7c-9cb4d08025f0%3Adelegate-task%3Aastra-code-review-r6-a3911c24)
- **当前状态**: **待 Astra R7 独立复审**（Owner 已明确授权持续修复-复审至 Astra `APPROVE`，不限轮次；R6 全部 4 项发现已根因闭环并完成本地验证；尚未推送、未创建 PR、未合并）
- **写入负责人**: Antigravity（更新时间 2026-12-28）
- **分支 / worktree**: `fix/debt-disclosure-probe-codeql` / `/root/projects/worktrees/fix-debt-disclosure-probe-codeql`
- **Base**: `origin/develop@053d897cbb0c418acf355ea2edbb77e4278c86e7`
- **隔离资源**: 临时 PG16 容器 `monexus-test-debt-cleanup`（`127.0.0.1:55439`，`monexus_test_debt`，tmpfs；待 PR 推送前清理）

## 已完成（附证据）

1. **小债 1：售后工单页 `aiDisclosureVersion` 2D 可视区门禁补齐**
   - [`src/utils/viewportVisibility.ts`](../../src/utils/viewportVisibility.ts) 的 `isDisclosureBannerActuallyVisible` 统一负责售前与售后真实可见性门禁：覆盖 `occludedByModal`、后台页签、CSS 隐藏、必显正文子树渲染校验（`cs-ai-disclosure-notice` / `cs-ai-disclosure-sensitive` / `a[href*="/privacy"]` 及文本后代节点的 `display`/`visibility`/`content-visibility: hidden`、累积 `opacity` 与 `filter: opacity/contrast`、透明 `mask-image`/`mask-size: 0`/SVG `<mask>`、零面积 `clip-path`/`clip`、透明字体色与 `font-size: 0`、真实布局下内部裁切盒正面积检查）、真实布局 2D 交集、9 点命中测试、外部不透明 `pointer-events: none` 遮罩、告知条内部定位不透明实体子节点遮罩及外部/宿主/后代 `::before`/`::after` 伪元素遮挡；同时**严格保持**商家已读门禁 `getElement2DVisibilityState` 与 `origin/develop` 基线 100% 一致。
   - [`SupportTicketPage.tsx`](../../src/pages/SupportTicketPage.tsx) 与 [`SupportNewPage.tsx`](../../src/pages/SupportNewPage.tsx) 完善未知结果幂等协调（跨非致命重试保键、AI 关闭不换键、首条创建消息核对、409 冲突锁定与带附件原键重放）。
   - 回归覆盖：[`viewportVisibility.test.ts`](../../src/utils/viewportVisibility.test.ts)、[`SupportTicketPage.test.tsx`](../../src/pages/SupportTicketPage.test.tsx)、[`SupportNewPage.test.tsx`](../../src/pages/SupportNewPage.test.tsx) 与 12 步真实 Chromium Playwright 回归 [`e2e/support-disclosure-occlusion.spec.ts`](../../e2e/support-disclosure-occlusion.spec.ts)。

2. **小债 2：AI 模型探针结构化错误诊断（保留状态码与脱敏上游摘要）**
   - [`server/src/lib/ai/probeError.ts`](../../server/src/lib/ai/probeError.ts)：
     - 多层防泄密与编码规范化管道：NFKC 归一化 + 零宽剥离 → 完整/URL 编码/Base64/Base64URL/Hex Key 替换 → 逐字节 `%HH` / 双重 `%25HH` / 混合非法 `%ZZ` / `\uXXXX` / `\xHH` / HTML 实体编码令牌解码扫描 → 连续及空格分隔单字符通用掩码（`• • • •`、`* * * *`、`****`、`••••`、`＊＊＊＊`、`★★★★`）单/双侧脱敏 + 步长 1 全偏移 6 字符切片扫描 → 引号及无引号凭据键值脱敏 → 终态多视图 fail-closed 复核（跨原始、一次/二次百分号解码、转义解码、内嵌 Base64/Hex 解码视图检查，任何 6 字符切片、前后 4 字符同现或上下文单侧残留均保守丢弃返回 `null`）。
     - 严格 JSON 解析边界：合法 JSON 响应仅从白名单诊断字段提取，无识别字段时直接返回 `undefined`，绝不回退原始 JSON 纯文本；OpenAI SDK `err.error` 已是对象且无识别字段时同样禁止回退刮取 `err.message`。
     - 分离展示摘要与全字段分类信号：`extractSummaryFromParsedJson` 统一合并嵌套 `error`、顶层字段与 `detail`（不再提前返回），优先以含明确业务诊断信号的文本作为 `summary` 并将剩余脱敏文本存入内部 `extraSignals` 供 `classifyProbeError` 分类；`openaiProvider.ts` 的 `mergeUpstreamErrors` 同样保留 `extraSignals` 与显式协议码优先级。
     - `StructuredProbeError.upstreamCode` 与 `AdminLog.probeUpstreamCode` 统一走封闭白名单；业务 AI 默认 `captureUpstreamError = false` 与 `LlmError.message === code` 保持不变。

3. **小债 3：CodeQL Alert #24 存量误报根治**
   - 移除 [`server/src/app.ts`](../../server/src/app.ts) 全局 `app.use(cookieParser())`，全部 4 处认证 Cookie 读取替换为 [`server/src/lib/cookies.ts`](../../server/src/lib/cookies.ts) 的 `readRefreshTokenCookie(req)`，行为对齐旧解析器字符串语义并干净拒绝非字符串真值 JSON（`/refresh` 401、`/logout` 200）。

4. **Astra R6 剩余 4 项根治闭环（4/4 全部修复并补回归测试）**

| 级别 | R6 发现 | 修复位置与回归测试 |
|---|---|---|
| P0-01 | 逐字节 `%HH` 百分号编码完整密钥与空格分隔单字符掩码（`Rejected <p4> • • • •`）泄露 | `probeError.ts` 增加有损安全 `%HH`/双编码/转义/内嵌 Base64+Hex 解码视图、编码令牌脱敏、空格分隔单字符 `MASK_RUN_PATTERN` 及多视图终态 fail-closed 兜底；`probeError.test.ts` + `ai-model-channel-registry.test.ts` 真实 PG16 路由回归 |
| P0-02 | 未识别合法 JSON 回退为原始纯文本，嵌套 `debug["x-api-key"]` 绕过无引号赋值正则泄露 | `probeError.ts` 实施严格 JSON 边界（合法 JSON 无白名单诊断字段时返回 `undefined`，SDK 对象载荷无诊断字段时不回退 `err.message`）+ 引号键名凭据赋值脱敏；`probeError.test.ts` + `openaiProvider.test.ts` + `ai-model-channel-registry.test.ts` 真实路由回归 |
| P1-01 | 内容子节点 `filter: opacity(0)`、宿主 `content-visibility: hidden`、宿主透明 `mask-image` 下仍提交 `1.2` | `viewportVisibility.ts` 告知专用 `isDisclosureContentVisiblyRendered` 全面校验宿主/祖先与必显内容节点（`content-visibility`、透明 `mask-image`/`mask-size: 0`/SVG `<mask>`、零面积 `clip-path`/`clip`、累积 `opacity`/`filter`、透明字体色/`font-size: 0`、真实布局内部裁切盒），商家已读 `getElement2DVisibilityState` 保持原样零改动；`viewportVisibility.test.ts` + `e2e/support-disclosure-occlusion.spec.ts` 12 步真实 Chromium 回归 |
| P1-02 | 通用 `invalid_request_error` + 余额不足 `message` + 无意义 `detail`（或嵌套 `error.type` + 顶层余额 `message`）丢失余额分类 | `probeError.ts` 统一合并嵌套 `error`/顶层/`detail` 字段并分离展示 `summary` 与内部 `extraSignals` 分类信号，`openaiProvider.ts` 同步合并 `extraSignals` 与显式协议码；`probeError.test.ts` + `openaiProvider.test.ts` + `ai-model-channel-registry.test.ts` 双路径及真实路由回归 |

5. **红线守卫**
   - 未触碰 `AiDisclosureBanner.tsx`、单向已读回执/800ms dwell/商家已读水印逻辑（`getElement2DVisibilityState` 与 `origin/develop` 基线一致）、业务 AI 默认脱敏边界、支付/充值开关、`prisma/schema.prisma`、迁移、CI workflow、Dockerfile 或依赖版本。

## 待完成

- 提交本次 R6 修复快照并交由 **Astra（gpt-6.3-astra high + priority）** 进行 R7 独立复审，直至 `APPROVE`。
- Astra `APPROVE` 后：追加终态交接段落、清理临时 PG16 容器、推送分支并创建独立 PR（`base: develop`，创建即带 `run-e2e` 标签），逐项核对 GitHub Actions CI 与 CodeQL Alert #24 全绿后停等 Owner 批准合入。

## 已批准的设计决策

- 全部范围、红线与验收见 [`docs/handoffs/fix-debt-disclosure-probe-codeql.contract.md`](fix-debt-disclosure-probe-codeql.contract.md)。
- Owner 已于 2026-12-28 明确授权持续修复-复审直至 Astra `APPROVE`（不限轮次），撞 limit 只报告停下、不换渠道。

## 风险与阻断

- 当前无本地阻断；待 Astra R7 独立复审确认。
- CodeQL Alert #24 消除状态与全量 E2E 回归将在带 `run-e2e` 标签的 PR CI 中逐项核实。

## 验证记录（R6 修复提交前，基于 `88020b79` + 全部 R6 修复）

| 命令 | 结果（exit code） | 备注 |
|---|---|---|
| `npx vitest run`（8 套受影响前端单测：`viewportVisibility`, `useMerchantReadReceiptDwell`, `SupportTicketPage`, `SupportNewPage`, `PreSalesAndBuyerSync`, `AdminAiModelRegistrySection`, `AdminAiSettingsPanel`, `tailwindVarOpacity`） | PASS (0) | 8/8 测试文件，143/143 用例全通过 |
| `NODE_OPTIONS="--max-old-space-size=4096" npm run build` | PASS (0) | 前端 `tsc -b` + `vite build` |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | PASS (0) | 后端 `tsc` + `check:build` |
| `npm run lint` | PASS (0) | 0 errors，64 warnings（<= 65 上限） |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | PASS (0) | 23/23 架构单测、Compose/边界/OpenAPI 与迁移安全全过 |
| `NODE_OPTIONS="--max-old-space-size=4096" npm test` | PASS (0) | **335/335 测试文件，3,092/3,092 用例全通过** |
| `CI=1 E2E_BASE_URL=http://127.0.0.1:5197 npx playwright test e2e/support-disclosure-occlusion.spec.ts --reporter=list` | PASS (0) | 真实 Chromium 12 步连续遮挡/滤镜/内容隐藏/透明蒙版与恢复回归通过（7.8s） |
| 9 套受影响后端单元与 PG16 集成套件（隔离 tmpfs PG16，`probeError`, `openaiProvider`, `compatibleProvider`, `endpoint`, `cookies`, `ai-model-channel-registry`, `admin-ai-settings`, `refresh-token-wiring`, `support-after-sales-ai`） | PASS (0) | **9/9 测试文件，120/120 用例全通过**（123.9s） |

## 未运行 / 无法验证

- 全量 Playwright E2E 套件、全量 6-shard 后端套件、真实 Redis/MinIO 集成与 GitHub CodeQL 扫描将在 Astra `APPROVE` 后推送带 `run-e2e` 标签的 PR CI 中完整执行并逐项核实。

## 下一步

- 启动 Astra R7 独立复审。
