# Spec Delta

## Purpose

被封禁账号在证明账号所有权后，可以查看封禁说明、提交一次申诉并跟进结果；管理员在工单队列中复核，解封仍走既有治理命令。

## ADDED Requirements

### Requirement: 申诉令牌签发

登录在人机验证与密码校验通过、且账号存在生效封禁时，系统 SHALL 返回 HTTP 400、错误码 `ACCOUNT_BANNED`，并在 `details` 中返回 `appealToken` 与 `appealTokenExpiresAt`（签发后 30 分钟）。系统 MUST NOT 为该账号创建 refresh 会话或签发 access token。令牌 MUST 为至少 256 位熵的随机串，库内只保存哈希。签发新令牌时 SHALL 作废该用户此前未过期的令牌。密码错误或账号不存在时的响应 MUST 与现有行为一致，不泄露封禁状态。

#### Scenario: 被封用户输入正确密码
- **WHEN** 被封用户通过人机验证并输入正确密码
- **THEN** 返回 `ACCOUNT_BANNED` 与申诉令牌，不设置 refresh cookie。

#### Scenario: 被封用户输入错误密码
- **WHEN** 被封用户输入错误密码
- **THEN** 返回与普通用户密码错误相同的响应，不签发令牌。

#### Scenario: 重复登录
- **WHEN** 被封用户在 30 分钟内再次成功登录
- **THEN** 签发新令牌，旧令牌随即失效。

### Requirement: 申诉令牌的作用范围

申诉令牌 SHALL 通过请求头 `X-Ban-Appeal-Token` 传递，只对 `/api/ban-appeal` 下的接口有效；其他接口 MUST 不接受它作为身份凭证。每次请求 SHALL 校验令牌哈希存在、未过期、未作废，且该用户仍有生效封禁；封禁已解除或已到期时 MUST 返回 409 `BAN_NOT_EFFECTIVE`，提示重新登录。

#### Scenario: 用申诉令牌访问普通接口
- **WHEN** 请求携带申诉令牌访问 `/api/orders` 或 `/api/support/tickets`
- **THEN** 按未登录处理，返回 401。

#### Scenario: 申诉期间被解封
- **WHEN** 管理员解封后，用户继续用旧令牌访问申诉页
- **THEN** 返回 409 `BAN_NOT_EFFECTIVE`，前端引导用户重新登录。

### Requirement: 封禁说明

`GET /api/ban-appeal` SHALL 返回当前生效封禁的 `banId`、原因类别文案、开始时间、到期时间（永久为空），以及该封禁下的申诉（如有）及其 `public` 消息。原因文案 SHALL 与管理端 `banReasonLabel` 使用同一映射，未知代码显示"其他"。响应 MUST NOT 包含 `AccountBan.reason`、执行人或任何内部备注。

#### Scenario: 查看封禁说明
- **WHEN** 持有效令牌的用户读取封禁说明
- **THEN** 只看到原因类别、起止时间和自己的申诉进度。

### Requirement: 一次封禁一次申诉

申诉 SHALL 以 `SupportTicket` 表示：`channel=platform`、`category=ban_appeal`、`requesterRole=user`、`accountBanId` 为当前生效封禁的 ID。`accountBanId` MUST 唯一，因此每次封禁最多一个申诉，包括已撤回或已驳回的。普通工单提交接口 MUST NOT 接受 `ban_appeal` 类别。申诉首条正文与附件限制沿用工单规则；用户在同一申诉中的补充消息（不含首条）最多 5 条。

#### Scenario: 重复申诉
- **WHEN** 用户对已有申诉的同一封禁再次提交申诉，包括原申诉已被驳回
- **THEN** 返回 409，提示该封禁的申诉已处理或正在处理。

#### Scenario: 新的封禁
- **WHEN** 用户被解封后又被新的封禁处罚
- **THEN** 可以针对新封禁提交一次新的申诉。

### Requirement: 申诉终审

`ban_appeal` 工单处于 `resolved` 或 `closed` 后，用户 MUST NOT 再追加消息或重新打开；用户只能在 `open`、`waiting_requester` 时补充或撤回。撤回后不能重新提交。

#### Scenario: 驳回后追问
- **WHEN** 申诉被标记为解决（维持封禁）后，用户尝试追加消息
- **THEN** 返回 409，提示申诉结果为终审。

### Requirement: 管理员复核结论

管理员将 `ban_appeal` 工单标记为解决时 MUST 提交 `appealOutcome`：`released` 要求关联封禁已被管理员解除（`releasedAt` 不为空且 `releaseReason` 不是 `expired`），`upheld` 要求关联封禁未被管理员解除；不满足时返回 409。工单接口 MUST NOT 解除或修改封禁；解封通过既有的解封操作完成，需要 `users.ban` 权限。管理员详情 SHALL 展示封禁原因类别、起止时间与执行人；当分派人与封禁执行人相同时，界面 SHALL 提示建议换人复核。

#### Scenario: 只有工单权限的客服处理申诉
- **WHEN** 只持有 `support.read`、`support.handle` 的 operator 认为应解封
- **THEN** 只能回复和分派，解封需由持有 `users.ban` 的管理员执行；在解封前以 `released` 结论标记解决返回 409。

#### Scenario: 维持封禁
- **WHEN** 管理员以 `upheld` 结论标记解决
- **THEN** 工单变为 `resolved`，封禁不变，用户收到邮件通知。

### Requirement: 申诉邮件通知

管理员对 `ban_appeal` 工单公开回复或标记解决后，系统 SHALL 在事务提交后向用户注册邮箱发送通知邮件。邮件 MUST 只包含"申诉有新进展，请登录查看"及工单号，不包含回复正文、封禁原因或结论细节。邮件发送失败 MUST NOT 回滚工单操作，只记录日志。

#### Scenario: 邮件服务不可用
- **WHEN** 管理员回复申诉时邮件发送失败
- **THEN** 回复照常保存，记录发送失败日志，用户重新登录申诉页仍可看到回复。
