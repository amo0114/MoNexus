# Design

## Context

- 登录：`auth/service.ts` 在 `enforceLoginVerification`（人机验证）与 bcrypt 校验之后，于登录事务内 `if (await isAccountBanned(user.id, tx)) throw badRequest('账号已被封禁')`。注释明确"只有证明了密码的人才能得知账号被封"。管理员不能被封禁（`createBan` 拒绝），因此被封账号都走非管理员登录分支，没有 MFA 步骤。
- 封禁：`AccountBan` 有 `reasonCode`（管理端从固定选项选择，见 `BanDialogs.tsx` 的 `BAN_REASONS`，服务端只校验长度）、`reason`（内部描述）、`expiresAt`、`releasedAt`、`releaseReason`（到期自动解除为 `expired`）、`createdByUserId`。解封命令 `releaseBan` 需要 `users.ban`，并撤销该用户全部 refresh 会话。
- 令牌先例：`PasswordResetToken`、`EmailVerificationToken` 都只存 `tokenHash`。
- 邮件：`lib/mailer`（`getMailer()` + `templates/kinds`）。
- 工单：由 `add-support-tickets-platform` 提供模型、管理员队列、权限与附件。

## Goals / Non-Goals

**Goals:** 证明所有权后的受限申诉入口、一次封禁一次申诉、管理员复核结论与封禁记录一致、邮件告知。

**Non-Goals:** 修改封禁期限的治理命令、免登录申诉、被封期间的其他功能。

## Decisions

### 1. 登录分支

登录事务内的被封判断不再 `throw`，而是返回 `{ kind: 'banned', userId }`，让事务正常结束（不写会话、不迁移密码哈希、不更新 `lastLoginAt`）。事务外调用 `issueBanAppealToken(userId)`：在一个新事务内作废该用户未过期的令牌并插入新令牌，然后由登录 controller 直接返回 400 `{ error: { code: 'ACCOUNT_BANNED', message: '账号已被封禁', details: { appealToken, appealTokenExpiresAt } } }`（`HttpError.details` 的类型是字段错误数组，不适合承载令牌）。保持 400 与原有文案，旧前端仍能显示提示。

`clearLoginFailures` 的位置不变（密码正确即清零），登录限流 `loginLimiter` 与人机验证照常生效，因此令牌签发频率受既有登录防护约束。

### 2. 令牌模型与中间件

```prisma
model BanAppealToken {
  id        Int       @id @default(autoincrement())
  userId    Int
  tokenHash String    @unique
  expiresAt DateTime
  revokedAt DateTime?
  createdAt DateTime  @default(now())

  user User @relation(fields: [userId], references: [id], onDelete: Restrict)

  @@index([userId, expiresAt])
}
```

令牌复用 `credentialPrimitives.generateAuthToken()`（32 字节随机数的 hex），库内存 SHA-256；签发在用户级 advisory lock 内，并发登录不会留下两枚有效令牌。只有存在结构化 `AccountBan` 记录时才签发；仅有旧 `status` 字段的历史封禁返回 `ACCOUNT_BANNED` 且 `appealToken` 为 null。中间件 `requireBanAppealToken` 只挂在独立路由 `/api/ban-appeal`（不放在 `/api/support` 下，避免与该路由器的 `authenticate` 链交织）：读取 `X-Ban-Appeal-Token` → 查哈希 → 校验未过期未作废 → 用 `effectiveBanWhere()` 查该用户当前生效封禁（多条时取最新 `startsAt`）→ 写入 `res.locals.banAppeal = { userId, banId }`。令牌行记录签发时的 `accountBanId`，校验只认这一次封禁仍生效（安全审查 2026-12-01）：解封后即使同一账号很快被再次封禁，旧令牌也一直返回 `BAN_NOT_EFFECTIVE`，需重新登录。接口不接受工单号，只操作该封禁对应的申诉。`authenticate()` 只解析 `Authorization` 头的 JWT，天然不认识该令牌。前端调用经 `src/api/client.ts` 并设 `skipAuthRefresh`，不注入 access token。

### 3. 申诉即工单

`SupportTicket` 新增：

```prisma
accountBanId  String? @unique @db.Uuid   // 仅 ban_appeal
appealOutcome String?                    // upheld | released
```

`@unique` 允许多个 NULL，非申诉工单不受影响；唯一约束本身保证"一次封禁一次申诉"，并发提交由数据库冲突拒绝（转为 409）。创建与补充复用 P1 的消息、附件、`requestKey` 实现；补充条数在工单行锁内计数。`category=ban_appeal` 不在 P1 的封闭词表里，普通提交接口自然拒绝。

用户端状态限制放在 P1 的 `replyAsRequester` / 撤回逻辑里按 `category=ban_appeal` 分支检查：`resolved`/`closed` 拒绝发言与撤回，补充条数在工单行锁内计数。这样解封后用户经 `/api/support` 访问同一工单也受同样约束。

### 4. 复核结论

管理员解决接口对 `ban_appeal` 要求 `appealOutcome`。锁序为 工单行 `FOR UPDATE` → 关联 `AccountBan` 行 `FOR SHARE`，然后校验：

- `released`：`releasedAt != null && releaseReason != 'expired'`
- `upheld`：`releasedAt == null || releaseReason == 'expired'`

不满足返回 409 `STATE_CONFLICT`。`releaseBan` 的锁序是用户会话 advisory lock → `AccountBan` 行，不碰工单行，因此不会与本操作形成环。`FOR SHARE` 保证校验与正在进行的解封不交错：解封未提交时本操作等待，提交后读到最新状态。先以 `upheld` 解决、之后另一位管理员再解封，属于新的决定而非竞态；此时工单保持原结论，管理员可在工单里补内部备注。

管理员详情为申诉追加封禁摘要：原因类别、`reason`、起止时间、执行人、当前是否生效。分派人等于 `createdByUserId` 时前端展示提示条。

### 5. 邮件

新增邮件模板 `support_ban_appeal_update`，正文固定文案 + 工单号 + 登录链接。在管理员回复或解决的事务提交后发送；`getMailer()` 失败或发送异常只 `logger.warn`，不重试、不回滚。P1 的站内通知照常写入，用户解封后登录即可看到。

### 6. 前端

- 登录页：捕获 `ACCOUNT_BANNED`，若 `details.appealToken` 存在则带着令牌（仅放在路由 state，不写 localStorage/sessionStorage）跳转 `/ban-appeal`。
- `/ban-appeal`：封禁说明、申诉表单或申诉进度、补充消息；刷新或令牌过期时提示重新登录。收到 `BAN_NOT_EFFECTIVE` 时提示"账号已解封，请重新登录"。
- 原因文案：把 `banReasonLabel` 从 `BanDialogs.tsx` 移到共享工具，管理端与申诉页共用。

## Risks / Trade-offs

- **令牌泄露**：有效期 30 分钟、只能访问本人的申诉接口、换发即作废、解封即失效；泄露的最大影响是他人替该用户提交或补充申诉。
- **登录契约变化**：错误码从通用 `BAD_REQUEST` 改为 `ACCOUNT_BANNED`，HTTP 状态与文案不变；关键旅程 E2E 覆盖登录成功、错误密码与被封三种情况。
- **申诉骚扰**：一次封禁一次申诉、补充最多 5 条、令牌签发受登录限流与人机验证约束。
- **回滚**：撤下 `/api/ban-appeal` 路由并恢复登录分支即可；已提交的申诉保留为普通工单数据。
