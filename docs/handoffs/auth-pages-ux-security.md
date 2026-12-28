# Handoff: auth-pages-ux-security

- **Spec / 契约**: `docs/handoffs/auth-pages-ux-security.contract.md`（关联修订：`docs/specs/registration-gate-and-mail-operations.md`、`docs/specs/invite-code-normalization.md`、`docs/specs/legal-pages-and-consent.md`、`docs/superpowers/specs/2026-08-01-registration-abuse-prevention/spec.md`、`docs/superpowers/specs/monexus-api-openapi.json`、`server/src/modules/auth/README.md`、`docs/operations/background-alerts.rules.yml`、`docs/operations/background-alerts.md`）
- **审查记录**:
  - 方案独立复审（Astra Round 3）— `APPROVE`
  - 代码独立复审 Round 1 (`704154a2..fae8eed0`) — `REQUEST_CHANGES`（3×P1、5×P2、2×P3）
  - 代码独立复审 Round 2（含全部 10 项修复与回归）— 待复审结论
- **写入负责人**: `neon`（更新日期 2026-12-28）
- **分支 / worktree**: `feat/auth-pages-ux-security` / `/root/.t3/worktrees/MoNexus-new/feat-auth-pages-ux-secu-d342ec5a615f7726`
- **Base**: `origin/develop@704154a2eeb4fda523698a011d6a2de342add776`；R1 提交：`fae8eed023581a859d613823b06233d0163c5bba`；R2 修复提交见最新 `HEAD`（工作区干净）
- **隔离资源**:
  - 独立可丢弃测试库：`monexus_test_auth_ux_sec`（本机 PostgreSQL，不触碰 `/monexus_test`）
  - 真实隔离 Redis：本机 Redis `127.0.0.1:6379` + 每次运行唯一 `CACHE_KEY_PREFIX`（测试结束后删除所有自建 key）
  - E2E 独立端口：`e2e:auth-registration`（SMTP `3112` / Capture `3113` / API `3107` / Web `5181`）；`e2e:legal`（SMTP `3110` / Capture `3111` / API `3104` / Web `5179`）；默认 E2E（SMTP `3108` / Capture `3109` / API `3000` / Web `5173`）

## 已完成（附证据）

- 全站 17 项认证页问题修复及关联界面升级 — `fae8eed023581a859d613823b06233d0163c5bba`
- Astra R1 全部 10 项 finding 关闭（R2 修复提交）：
  - `P1-01`：`RegisterCompletePage` 统一联合检查本地 Zustand 会话、`readPersistedAuthSnapshot()`（`monexus-auth`）、`readPendingAuthSessionCommit()` 及存储异常 `uncertain` 状态，监听 `storage`/`focus`/`visibilitychange` 并在 cookie 变更锁内复核；补齐真实 `subscribeToAuthSessionChanges()` + `StorageEvent` 双标签失效与锁内竞争单测。
  - `P1-02`：`errorReporter.ts` 联合解析 `baseURL + url` 并匹配相对 `/(auth|portable-restore|ban-appeal)`，补齐真实 `src/api/client.ts` Axios + 内存 adapter 回归断言。
  - `P1-03`：`registration-two-phase-and-worker.test.ts` 补齐 5 组真实 PostgreSQL 并发/生命周期测试（SMTP 在途乱序单调激活、重发激活 vs 旧链接完成竞争、非末次租约过期重领与陈旧 worker 延迟返回、SMTP 在途关闭注册与过期抑制、真实 `startRegistrationMailWorker`/`stopRegistrationMailWorker` 优雅排水）。
  - `P2-01`：`RegisterCompletePage` 区分永久失效（400/404）与暂时异常（5xx/429/网络），后者保留内存 token 并提供 `register-complete-retry` 原地重试；预检 Promise 按 token+attempt 复用，StrictMode 仅发 1 次 `inspectRegistration`。
  - `P2-02`：`RecoveryCodeConfirmation` 接入 `AuthFormAlert` 展示 `LoginPage` 恢复码确认失败错误并支持重试。
  - `P2-03`：`MfaVerification` / `MfaEnrollment` / `RecoveryCodeConfirmation` 统一补齐空提交与 6 位数字校验、错误聚焦与语义 `<h1>`（新增 `src/components/auth/MfaForms.test.tsx` 含 `vitest-axe`）。
  - `P2-04`：新增 `server/src/modules/auth/registrationMailMetrics.ts`（15 秒缓存 DB-backed `/api/metrics` scrape 采集，API 角色同样可观测积压/最老到期年龄/预期 worker），登记 3 条告警规则与人工处理步骤并通过 `background-alerts.test.ts`。
  - `P2-05`：`e2e/auth-registration.spec.ts` 扩展至四主题 × 7 路由（含真实 `/register/complete`、显式暗色主题 `html.dark` 与 `#4F46E5` 白字断言）、6 视口（含 `844×390` 手机横屏与 Phase 1/2 移动端主按钮首屏可见）；`e2e/browsing-history.spec.ts` 在 `useRealQueue` 模式禁用 trace/screenshot/video。
  - `P3-01`：`src/styles/86-auth-shell.css` 将 `[aria-invalid="true"]` 严格限定于 `.auth-shell` 内，并使用 `.auth-shell .input:not(.pr-12)` 保留 `PasswordInput` 的 `48px` 右侧内边距（E2E 实测 `paddingRight >= 48`）。
  - `P3-02`：补齐仓库内任务契约 `docs/handoffs/auth-pages-ux-security.contract.md` 与本交接文件。

## 待完成

- 在同一条 Astra 代码复审线完成 Round 2 复审并取得 `APPROVE`，随后立即停下向 Owner 汇报（不 push、不开 PR）。

## 已批准的设计决策

- 见 `docs/handoffs/auth-pages-ux-security.contract.md` §2；Astra R1 专项已确认接受不新增环境变量的 worker 启动方式（不改动 `docker-compose.prod.yml`）。

## 风险与阻断

- 无未解决阻断项。`config/frontend-bundle-budget.json` 的历史全量阈值（150 KiB）在基线 `origin/develop`（1241.57 KiB gzip）已超限；R2 实测总包 `1256.82 KiB gzip`（`+15.25 KiB` 含懒加载 `RegisterCompletePage` `6.64 KiB`），主入口 `index-*.js` `239.48 KiB gzip`（基线 `236.57 KiB`，`+2.91 KiB`），主样式 `index-*.css` `40.19 KiB gzip`（基线 `39.45 KiB`，`+0.74 KiB`），零新增 npm 依赖。

## 验证记录（R2 最终代码状态）

| 命令 | 结果（exit code） | 范围与结论 |
| --- | --- | --- |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | exit 0 | 后端 TypeScript 编译 + `check:build` |
| `npm run lint` | exit 0 | 0 errors，64 warnings（阈值 65） |
| `npm run build` | exit 0 | `dist/assets` 201 files，`1256.82 KiB gzip`（`index.js` `+2.91 KiB`） |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | exit 0 | 23/23 架构测试、Compose env、OpenAPI 引用、迁移安全全绿 |
| `npm test` | exit 0 | **339/339 文件、3064/3064 用例全绿**（含 `MfaForms`、跨标签 `RegisterCompletePage`、真实 Axios `errorReporter`、`vitest-axe`、`tailwindVarOpacity`） |
| `REDIS_ENABLED=false ... npm --prefix server test -- src/__tests__/background-alerts.test.ts src/__tests__/registration-two-phase-and-worker.test.ts` | exit 0 | **2/2 文件、15/15 非跳过用例全绿**（含全部 5 组 P1-03 并发/租约/停机测试与 P2-04 告警测试） |
| `REDIS_ENABLED=true ... npm --prefix server test -- src/__tests__/registration-two-phase-and-worker.test.ts -t "live Redis"` | exit 0 | **1/1 全绿**（真实 Redis Lua 原子 TTL + `token` 维度 HMAC 隔离） |
| 其余 18 个相关后端集成测试套件（R1 `fae8eed0` 上验证，R2 未改其被测路径） | exit 0 | 227/227 用例全绿（其中 `auth-session-retention-and-backup.test.ts` 旧归档恢复用例以 `--testTimeout=300000` 单独跑过 138.9s） |
| `npm run e2e:auth-registration` | exit 0 | **6/6 全绿**（28 组四主题×7 路由 Chromium `axe-core` 零违规、6 视口含横屏、暗色 CTA `#4F46E5` 白字、`PasswordInput` `pr >= 48px`） |
| `npm run e2e:legal` | exit 0 | **10/10 全绿** |
| `npx playwright test e2e/m3-identity-security-hardening.spec.ts e2e/auth-session-completion.spec.ts e2e/browsing-history.spec.ts` | exit 0 | **10/10 全绿** |
| `npm run e2e:mobile-island`（R1 `fae8eed0`）+ 其余 6 个受影响默认 E2E（`auth`/`checkin`/`registration-abuse-prevention`/`toast-interactions`/`auth-session`/`theme-default`） | exit 0 | **53/53** + **16/16** 全绿 |
| `git diff --check` | exit 0 | 无空白/冲突标记 |

## 未运行 / 无法验证

- `e2e/support-ban-appeal.spec.ts`、`e2e/registration-mail-operations.spec.ts`、`e2e/product-exchange.spec.ts`：依赖管理员 MFA 预置种子，受 `server/src/prisma/e2eSeedGuard.ts` 白名单限制仅允许在 `/monexus_test` 上执行；为避免触碰其他并行 worktree 共享的 `/monexus_test`，本地未运行，由 CI 门禁执行。
- 真实 iOS Safari 设备物理缩放实测：本地以 Chromium `isMobile + hasTouch` 768×1024 / 844×390 计算样式（`>=16px`、`>=44px`）替代验证。

## 下一步

- 在现有 Astra 独立代码复审线程发起 Round 2 复审，取得 `APPROVE` 后立即停下并向 Owner 汇总。
