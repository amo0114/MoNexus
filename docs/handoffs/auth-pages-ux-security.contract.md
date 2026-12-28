# Task Contract: MoNexus 认证页全站升级与安全修复 (`auth-pages-ux-security`)

- **批准来源与日期**：仓库 Owner 于 2026-12-27 批准经独立方案复审（Astra Round 3 `APPROVE`）收敛后的 v3 方案及 6 项边界决策。
- **目标分支**：`feat/auth-pages-ux-security`（基于 `origin/develop@704154a2eeb4fda523698a011d6a2de342add776`，独立 worktree）。

## 1. 任务目标与范围

覆盖认证页问题清单全部 17 项（`#1`–`#17`，含 5×P1、6×P2、6×P3）及全站关联认证界面：

- **后端与安全（`#1`、`#2`）**：
  - `#1` 公开注册升级为两阶段邮箱持有证明（改良版 B）：`POST /api/auth/register/start`（统一 `202`，不查 `User`/`InviteCode`，不同步等待 SMTP）→ 基于 `PgRowLeaseWorker` 的后台异步发信与单调最新获胜激活 → `POST /api/auth/register/inspect` 与 `POST /api/auth/register/complete`（建号即 `emailVerified = now`，成长奖励立即转入标准 `held` 冷静期）。
  - 旧 `POST /api/auth/register` 关闭态保持优先返回 `403 REGISTRATION_DISABLED`（REG-03），开放态返回 `410 REGISTRATION_FLOW_UPGRADED`。
  - 新增 `GET /api/auth/forgot-password-verification`，使找回密码人机验证独立于公开注册可用状态。
  - 新增 `PendingRegistration` 增量 Prisma 迁移（`20261227120000_add_pending_registration`）、`abuseLimiter` 经 HMAC 隔离的 `token` 维度、24h 过期留存清理、便携备份数据排除与旧归档兼容、以及基于 `/api/metrics` 的数据库积压采集与告警规则（`docs/operations/background-alerts.rules.yml`、`docs/operations/background-alerts.md`）。
  - `#2` 重置密码邮件链接迁至 `/reset-password#token=<raw>`；前端过渡兼容 `/reset-password/:token` 并立即 `history.replaceState` 清屏（下一次发布且超过 30 分钟 TTL 后退出）。
- **前端共享原语与全站界面（`#3`–`#17`）**：
  - 抽取统一共享原语：`AuthShell`（统一网格底纹、品牌头、单 `<main>` 地标、移动端紧凑品牌头 `<72px`、显式「返回首页」入口）、`AuthField`、`AuthFormAlert`、`PasswordStrengthMeter`（零依赖前端建议型强度条）、`authNavigation`（统一 `resolvePostAuthDestination`）。
  - 全站接入：`/login`、`/register`、`/register/complete`、`/forgot-password`、`/reset-password`、`/verify-email`（本次正式下线遗留 `?token=` query 兼容）、`/restore-setup`、MFA 绑定/验证/恢复码确认组件、个人中心改密表单（`ProfileIdentityCard`）及三处验证邮件重发冷却文案统一。
  - 范围边界：`BanAppealPage` 保持独立 `max-w-2xl` 宽版布局；`PurchaseModal` 仅做回归核查不改写。
  - 样式隔离：`src/styles/86-auth-shell.css` 严格限定在 `.auth-shell` 作用域内，确保 `>=768px` 与触屏输入框 `>=16px` / `>=44px`、暗色主按钮 `#4F46E5` 白字（AA/AAA 对比度），且不覆盖 `PasswordInput` 的 `pr-12` 与非认证页样式。
  - 遥测脱敏：`src/lib/errorReporter.ts` 覆盖绝对/相对及 Axios `baseURL + url` 形式的认证、恢复引导、封禁申诉请求体整体脱敏，以及 `/i/:code` 与 `#token=` 脱敏。

## 2. Owner 明确批准的 6 项边界决策

1. 批准 `#1` 采用两阶段邮箱持有证明注册（建号即 `emailVerified = now` 并进入 `held` 冷静期），存量未验证账号维持既有登录与 `POST /api/auth/verify-email` 流程。
2. 批准 `PendingRegistration` 增量迁移及新端点契约；旧 `POST /api/auth/register` 关闭态 `403`、开放态 `410`。
3. 生产 SMTP 未就绪（`console` 或加密运行时配置无法解密）时公开注册 fail-closed；`ConsoleMailer` 脱敏邮箱且绝不输出明文 token。
4. **授权范围限制**：仅授权受控调整 `.github/workflows/ci.yml` 与 `scripts/verify-local.sh` 以接入回环 SMTP 捕获器与 `e2e:auth-registration`；**未授权修改 `docker-compose.prod.yml`**。因 `scripts/check-compose-env.mjs` 强制 `envSchema` 键与 `docker-compose.prod.yml` 对齐，实施阶段不新增 `REGISTRATION_MAIL_WORKER_ENABLED` 环境变量，改为 `createPgRowLeaseWorker({ skipInTest: false })` 并仅在 `server/src/main.ts`（`config.processRole !== 'api'`）中启动（注：仅以子进程拉起真实入口的集成测试如 `http-fulfillment-v1.test.ts` 会按进程角色正常启动 worker，常规导入 `app.ts` 的 Vitest 套件通过 `runRegistrationMailWorkerOnce` / `drainRegistrationMailWorker` 确定性驱动）。
5. 登记 `SPEC-RAP-001`、`SPEC-INVITE-001`、`SPEC-LEGAL-001`、`SPEC-OPS-REGMAIL-001` 修订；下线 `VerifyEmailPage` `?token=` query 兼容；`/reset-password/:token` 下次发布后退出。
6. 将 `/restore-setup`、`ProfileIdentityCard` 改密、MFA 组件及验证邮件重发冷却文案纳入改造；`BanAppealPage` 保持宽版，`PurchaseModal` 仅回归核查。

## 3. 禁止修改与停点约束

- 严禁修改 `docker-compose.prod.yml` 或生产部署配置；严禁新增后端测试认证绕过端点。
- 严禁 `git push`、创建/合并 PR、操作 `develop`/`master` 或执行部署。
- 本阶段停点：独立代码复审（Astra）给出 `APPROVE` 且本地全量门禁全绿、提交本地固定 SHA 后立即停止，等待 Owner 拍板下一步。
