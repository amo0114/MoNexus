# Tasks

前置：`add-support-tickets-platform` 已合并。

## 1. 数据

- [ ] 1.1 新增 `BanAppealToken` 模型；`SupportTicket` 增加 `accountBanId`（唯一）与 `appealOutcome`；增量迁移；`npm --prefix server run db:generate`。
- [ ] 1.2 `ErrorCode` 增加 `ACCOUNT_BANNED`、`BAN_NOT_EFFECTIVE`。

## 2. 后端

- [ ] 2.1 登录被封分支改为事务返回 `banned`，事务外签发令牌并抛出 `ACCOUNT_BANNED`（HTTP 400、原文案）。
- [ ] 2.2 `/api/ban-appeal` 路由与 `requireBanAppealToken` 中间件：封禁说明、提交申诉、补充（≤5）、撤回、附件读取。
- [ ] 2.3 管理员解决接口对 `ban_appeal` 校验 `appealOutcome`（工单 → `AccountBan FOR SHARE`）；管理员详情追加封禁摘要。
- [ ] 2.4 邮件模板 `support_ban_appeal_update`，提交后发送，失败只记日志。

## 3. 前端

- [ ] 3.1 `banReasonLabel` 移为共享工具；登录页处理 `ACCOUNT_BANNED` 并跳转 `/ban-appeal`。
- [ ] 3.2 `/ban-appeal` 页面（说明、表单、进度、补充、令牌失效与已解封提示）；管理员工单详情的封禁摘要与"建议换人复核"提示。

## 4. 验证

- [ ] 4.1 后端集成测试：被封正确密码签发令牌且无 refresh cookie、错误密码响应不变、换发作废旧令牌、令牌访问普通接口 401、解封后 `BAN_NOT_EFFECTIVE`、他人资源 404、一次封禁一次申诉（含并发与驳回后）、新封禁可再申诉、终审后拒绝发言、`released`/`upheld` 结论校验（含与解封并发）、普通提交拒绝 `ban_appeal`、邮件失败不回滚。执行：
  `DATABASE_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy`
  `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/support-ban-appeals.test.ts src/__tests__/auth.test.ts src/__tests__/auth-active-user.test.ts`
- [ ] 4.2 前端单元/组件测试：登录页 `ACCOUNT_BANNED` 跳转、申诉页状态分支、`banReasonLabel` 共享映射。执行 `npm test -- src/pages/LoginPage.test.tsx src/components/support`。
- [ ] 4.3 E2E（认证关键旅程）：被封用户登录 → 申诉页提交申诉 → 管理员维持结论 → 用户再次登录看到终审结果；普通登录回归。执行 `DATABASE_URL="$TEST_DATABASE_URL" npm run e2e -- e2e/support-ban-appeal.spec.ts`；PR 创建时带 `run-e2e`，并申请独立安全审查。
- [ ] 4.4 `npm --prefix server run build`、`npm run build`、`npm run test:architecture`、`npm run check:architecture`、`npm run check:migrations`、`git diff --check`；在交接记录命令、SHA 与退出码。
