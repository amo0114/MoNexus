# Handoff: auth-pages-ux-security

- **Spec / 契约**: `docs/handoffs/auth-pages-ux-security.contract.md`（关联修订：`docs/specs/registration-gate-and-mail-operations.md`、`docs/specs/invite-code-normalization.md`、`docs/specs/legal-pages-and-consent.md`、`docs/superpowers/specs/2026-08-01-registration-abuse-prevention/spec.md`、`docs/superpowers/specs/monexus-api-openapi.json`、`server/src/modules/auth/README.md`、`docs/operations/background-alerts.rules.yml`、`docs/operations/background-alerts.md`）
- **审查记录**:
  - 方案独立复审（Astra Round 3）— `APPROVE`
  - 代码独立复审 Round 1 (`704154a2..fae8eed0`) — `REQUEST_CHANGES`（3×P1、5×P2、2×P3；接受不新增环境变量的 worker 启动设计）
  - 代码独立复审 Round 2 (`704154a2..26c253fc`) — `REQUEST_CHANGES`（R1 全部 3 项 P1 及 8/10 项关闭；新增 2×P1 `P1-R2-01`/`P1-R2-02`、遗留 1×P2 `P2-03` 异步焦点、新增 1×P3 `P3-R2-01`；再次确认接受 worker 启动设计）
  - 代码独立复审 Round 3 (`704154a2..affd0422`) — `REQUEST_CHANGES`（R2 全部 4 项关闭，P0/P2/P3 归零；仅余 1×P1 `P1-R3-01`，按 `docs/agent-workflow.md §7` 3 轮上限交 Owner 决策）
  - 代码独立复审 Round 4（Owner 拍板选项 A 授权关闭 `P1-R3-01`）— 待复审结论
- **写入负责人**: `neon`（更新日期 2026-12-28）
- **分支 / worktree**: `feat/auth-pages-ux-security` / `/root/.t3/worktrees/MoNexus-new/feat-auth-pages-ux-secu-d342ec5a615f7726`
- **Base**: `origin/develop@704154a2eeb4fda523698a011d6a2de342add776`；R1：`fae8eed023581a859d613823b06233d0163c5bba`；R2：`26c253fc6063bfe2c47ce4c42654db2a009486dd`；R3：`affd0422e830fd9cfa46d8cb75f0d1ecf5f75cbb`；R4 修复提交见最新 `HEAD`（工作区干净）
- **隔离资源**:
  - 独立可丢弃测试库：`monexus_test_auth_ux_sec`（本机 PostgreSQL，不触碰 `/monexus_test`）
  - 真实隔离 Redis：本机 Redis `127.0.0.1:6379` + 每次运行唯一 `CACHE_KEY_PREFIX`（测试结束后删除所有自建 key）
  - E2E 独立端口：`e2e:auth-registration`（SMTP `3112` / Capture `3113` / API `3107` / Web `5181`）；`e2e:legal`（SMTP `3110` / Capture `3111` / API `3104` / Web `5179`）；默认 E2E（SMTP `3108` / Capture `3109` / API `3000` / Web `5173`）

## 已完成（附证据）

- 全站 17 项认证页问题修复及关联界面升级 — `fae8eed023581a859d613823b06233d0163c5bba`
- Astra R1 全部 10 项 finding 关闭 — `26c253fc6063bfe2c47ce4c42654db2a009486dd`：
  - `P1-01`：`RegisterCompletePage` 统一联合检查本地 Zustand 会话、`readPersistedAuthSnapshot()`（`monexus-auth`）、`readPendingAuthSessionCommit()` 及存储异常 `uncertain` 状态，监听 `storage`/`focus`/`visibilitychange` 并在 cookie 变更锁内复核；补齐真实 `subscribeToAuthSessionChanges()` + `StorageEvent` 双标签失效与锁内竞争单测。
  - `P1-02`：`errorReporter.ts` 联合解析 `baseURL + url` 并匹配相对 `/(auth|portable-restore|ban-appeal)`，补齐真实 `src/api/client.ts` Axios + 内存 adapter 回归断言。
  - `P1-03`：`registration-two-phase-and-worker.test.ts` 补齐 5 组真实 PostgreSQL 并发/生命周期测试（SMTP 在途乱序单调激活、重发激活 vs 旧链接完成竞争、非末次租约过期重领与陈旧 worker 延迟返回、SMTP 在途关闭注册与过期抑制、真实 `startRegistrationMailWorker`/`stopRegistrationMailWorker` 优雅排水）。
  - `P2-01`：`RegisterCompletePage` 区分永久失效（400/404）与暂时异常（5xx/429/网络），后者保留内存 token 并提供 `register-complete-retry` 原地重试；StrictMode 仅发 1 次 `inspectRegistration`。
  - `P2-02`：`RecoveryCodeConfirmation` 接入 `AuthFormAlert` 展示 `LoginPage` 恢复码确认失败错误并支持重试。
  - `P2-03`：`MfaVerification` / `MfaEnrollment` / `RecoveryCodeConfirmation` 统一补齐空提交与 6 位数字校验、同步错误聚焦与语义 `<h1>`（新增 `src/components/auth/MfaForms.test.tsx` 含 `vitest-axe`）。
  - `P2-04`：新增 `server/src/modules/auth/registrationMailMetrics.ts`（15 秒缓存 DB-backed `/api/metrics` scrape 采集，API 角色同样可观测积压/最老到期年龄/预期 worker），登记 3 条告警规则与人工处理步骤并通过 `background-alerts.test.ts`。
  - `P2-05`：`e2e/auth-registration.spec.ts` 扩展至四主题 × 7 路由（含真实 `/register/complete`、显式暗色主题 `html.dark` 与 `#4F46E5` 白字断言）、6 视口（含 `844×390` 手机横屏与 Phase 1/2 移动端主按钮首屏可见）；`e2e/browsing-history.spec.ts` 在 `useRealQueue` 模式禁用 trace/screenshot/video。
  - `P3-01`：`src/styles/86-auth-shell.css` 将 `[aria-invalid="true"]` 严格限定于 `.auth-shell` 内，并使用 `.auth-shell .input:not(.pr-12)` 保留 `PasswordInput` 的 `48px` 右侧内边距（E2E 实测 `paddingRight >= 48`）。
  - `P3-02`：补齐仓库内任务契约 `docs/handoffs/auth-pages-ux-security.contract.md` 与本交接文件。
- Astra R2 全部 4 项遗留/新增 finding 关闭 — `affd0422e830fd9cfa46d8cb75f0d1ecf5f75cbb`：
  - `P1-R2-01`：`RegisterCompletePage.tsx` 从 `preflightRef` 移除原始 `token` 字段（仅保留 `{ attempt, promise }`），预检 Promise 一旦 settle 即释放 `preflightRef.current = null`，并通过 `clearInMemoryCredentials()` 在所有终态（`invalid` / `disabled` / `created_relogin` 及 201 建号提交后）统一清空 `tokenRef` 与 `preflightRef`；保留 StrictMode 单次预检及 503/429 原地重试；在 `RegisterCompletePage.test.tsx` 补齐基于 React fiber hook 遍历的终态零残留回归（覆盖 StrictMode + 503 重试 + `created_relogin` / 400 `invalid` / `disabled` / 预检永久失败）。
  - `P1-R2-02`：`e2e/support/authRegistration.ts` 新增 `formatRouteLabel()` 剥离 `#fragment` 与 `?query` 并从超时错误中移除原始邮箱；`e2e/auth-registration.spec.ts` 全量将导航 URL 与断言展示名称解耦（断言消息绝不插值 `#token=` 或 `?invite=`），并新增合成标记失败消息脱敏回归测试。
  - `P2-03`：`MfaVerification.tsx` 与 `MfaEnrollment.tsx` 将异步可重试失败后的聚焦改为 `focusNonce` + `useEffect`（仅在 `!submitting && !challengeExpired` 即 React 解除 `disabled` 提交 DOM 后触发 `.focus()`）；`MfaForms.test.tsx` 补齐两组件「主动聚焦提交按钮 → 延迟 Promise 拒绝 → 校验 `disabled` 解除且 `document.activeElement === input`」回归。
  - `P3-R2-01`：`e2e/auth-registration.spec.ts` 四主题审计改为每轮独立 `browser.newContext()` + `newPage()`（避免 `addInitScript` 叠写），并在每轮运行 `axe-core` 前通过 `assertActiveDomTheme()` 显式校验 `light` / `dark` / `soft` / `ink` 四种主题的 `html.dark` class 与 `data-theme` 属性。
- Astra R3 唯一遗留 finding 关闭（Owner 拍板选项 A 授权，R4 修复提交）：
  - `P1-R3-01`：`RegisterCompletePage.tsx` 新增 `clearTerminalFormState()`（`useCallback` 包装，调用 `clearInMemoryCredentials()` 并清空 `password`、`confirmPassword`、`nickname`、`inviteCode`、`inviteExpanded`、`agreementsChecked`、`confirmedSwitchSessionKey`、`fieldErrors`、`formError`、`networkUncertain`），统一接入全部终态路径（预检/提交直接 `REGISTRATION_DISABLED`、`409 LEGAL_AGREEMENT_STALE` → `refreshLegalRequirementAfterStale()` 刷新发现 `registrationEnabled === false` 或 `REGISTRATION_DISABLED`、链接失效 `invalid`、`created_relogin`、201 成功及 `[phase]` 兜底 effect）；「协议更新且仍开放」时仍保留重试输入并聚焦协议勾选框。在 `RegisterCompletePage.test.tsx` 新增 2 项基于 React fiber 的回归测试，覆盖直接 `REGISTRATION_DISABLED`、协议刷新触发关闭及协议刷新仍开放重试路径。

## 待完成

- 在同一条 Astra 代码复审线完成 Round 4 复审并取得最终 `APPROVE`，随后立即停下向 Owner 汇报（不 push、不开 PR、不 rebase）。

## 已批准的设计决策

- 见 `docs/handoffs/auth-pages-ux-security.contract.md` §2；Astra R1/R2/R3 专项均已确认接受不新增环境变量的 worker 启动方式（不改动 `docker-compose.prod.yml`）；Owner 于 2026-12-28 明确拍板选项 A 授权本次 Round 4 微修。

## 风险与阻断

- 无未解决阻断项。
- **前端 Bundle Budget 门禁状态（显式保留失败记录，未调整阈值）**：`node scripts/check-frontend-bundle-budget.mjs` 当前 **exit 1**（`1254.21 KiB gzip > 150 KiB`，`dist/assets` 共 201 个文件，gzip level 9）。该 `150 KiB` 全量阈值在干净的 `origin/develop@704154a2` 基线已超限（基线 `199` 文件、`1241.57 KiB` gzip-6）；本分支按 `AGENTS.md` 范围约束未擅自修改 `config/frontend-bundle-budget.json`。R4 最终增量对比基线（均以 gzip-6 同口径）：总包 `1256.92 KiB` vs `1241.57 KiB`（`+15.35 KiB`，含懒加载 `RegisterCompletePage` `6.71 KiB`）、主入口 `index-*.js` `239.51 KiB` vs `236.57 KiB`（`+2.94 KiB`）、主样式 `index-*.css` `40.19 KiB` vs `39.45 KiB`（`+0.74 KiB`），零新增 npm 依赖。

## 验证记录（R4 最终代码状态）

| 命令 | 结果（exit code） | 范围与结论 |
| --- | --- | --- |
| `npx vitest run src/pages/RegisterCompletePage.test.tsx` | exit 0 | **12/12 全绿**（含新增 2 项 `P1-R3-01` 回归） |
| `npm run lint` | exit 0 | 0 errors，≤65 warnings |
| `npm run build` | exit 0 | `dist/assets` 201 files，`1256.92 KiB gzip-6`（`index-*.js` `+2.94 KiB`，`RegisterCompletePage` `6.71 KiB`） |
| `node scripts/check-frontend-bundle-budget.mjs` | **exit 1**（预期存量超限） | `1254.21 KiB gzip-9 > 150 KiB`；基线 `origin/develop` 已超限，按规范未修改阈值 |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | exit 0 | 23/23 架构测试、2/2 迁移安全测试、Compose env、OpenAPI 引用、迁移安全全绿 |
| `npm test` | exit 0 | **339/339 文件、3069/3069 用例全绿** |
| `npm run e2e:auth-registration` | exit 0 | **7/7 全绿**（首次冷启动 Vite 预打包抖动重跑后 7/7 一次全过，1.2m） |
| `git diff --check` | exit 0 | 无空白/冲突标记 |
| 后端构建与集成测试（R2 `26c253fc` 上验证；R3/R4 未修改任何 `server/` 文件） | exit 0 | `server build`、`background-alerts` + `registration-two-phase-and-worker`（15/15）、真实隔离 Redis（1/1）、其余 18 个相关后端测试套件（227/227，R1 `fae8eed0`） |
| 其余受影响 E2E（R2 `26c253fc` / R1 `fae8eed0` 上验证；R3/R4 未修改其被测路径） | exit 0 | `e2e:legal`（10/10）、`m3-identity-security-hardening` + `auth-session-completion` + `browsing-history`（10/10）、`e2e:mobile-island`（53/53）、其余 6 个默认认证/主题/Toast/签到 E2E（16/16） |

## 未运行 / 无法验证

- `e2e/support-ban-appeal.spec.ts`、`e2e/registration-mail-operations.spec.ts`、`e2e/product-exchange.spec.ts`：依赖管理员 MFA 预置种子，受 `server/src/prisma/e2eSeedGuard.ts` 白名单限制仅允许在 `/monexus_test` 上执行；为避免触碰其他并行 worktree 共享的 `/monexus_test`，本地未运行，由 CI 门禁执行。
- 真实 iOS Safari 设备物理缩放实测：本地以 Chromium `isMobile + hasTouch` 768×1024 / 844×390 计算样式（`>=16px`、`>=44px`）替代验证。
- `promtool check rules`：本机未安装 `promtool`，告警规则通过 `background-alerts.test.ts` 与 YAML 结构检查验证。

## 下一步

- 在现有 Astra 独立代码复审线程发起 Round 4 复审，取得 `APPROVE` 后立即停下并向 Owner 汇总。
