# Tasks

## 1. 数据与权限

- [ ] 1.1 新增 `SupportTicket`、`SupportTicketMessage`、`SupportTicketAttachment` 模型与增量迁移；执行 `npm --prefix server run db:generate`。
- [ ] 1.2 `PERMISSIONS` 增加 `support.read`、`support.handle`；`routesPolicy.ts` 增加 `support-tickets` 映射；`businessNumber` 增加 `MNTK` 前缀；新增错误码登记到 `ErrorCode`。

## 2. 后端

- [ ] 2.1 新建 `server/src/modules/support/`（routes → controller → 用例服务，Zod DTO 在 `schema.ts`）：提交、列表、详情、回复、确认解决、撤回；`requestKey` 幂等与未关闭上限。
- [ ] 2.2 管理端路由：列表筛选与排序、详情（含内部备注与订单摘要）、分派、公开回复、内部备注、标记解决、关闭、优先级、角标计数；全部经 `commandInTx` 与 `AdminLog`。
- [ ] 2.3 私有图片附件：校验、`support-attachments/` 键、`StoredObject` 登记、签名下载、失败删除；`fileCleanup.ts` 未引用扫描增加本前缀。
- [ ] 2.4 `NotificationDispatcher.emitSupport` 与四类模板；不广播新工单。
- [ ] 2.5 自动关闭任务（`defineLeasedCron`，非 api 角色启动，15 分钟、每批 200）。

## 3. 前端

- [ ] 3.1 `/support`、`/support/new`、`/support/:ticketNo` 页面；个人中心、订单详情、充值页、商家后台入口。
- [ ] 3.2 `AdminNav`「客服工单」与角标、列表 + 详情抽屉、内部备注样式；`AdminPage` 读取 `tab`/`ticket` 查询参数。

## 4. 验证

- [ ] 4.1 后端集成测试（`server` Vitest + 真实 PG，隔离测试库）：创建与 404 归属、商家身份校验、上限并发、`requestKey` 重放、状态表全分支、内部备注查询过滤、权限映射（仅工单权限的 operator 访问订单详情被拒）、分派校验、附件伪造/越权、通知开关与不广播、自动关闭与并发回复。执行：
  `DATABASE_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy`
  `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/support-tickets.test.ts`
- [ ] 4.2 前端单元/组件测试：发起表单校验、详情只渲染 public 消息、管理员面板筛选与角标、`AdminPage` 查询参数深链。执行 `npm test -- src/components/support src/components/admin`。
- [ ] 4.3 E2E：新的跨端旅程，按 `docs/testing-policy.md` 只加 1 条 happy path（用户提交 → 管理员回复 → 用户确认关闭），执行 `DATABASE_URL="$TEST_DATABASE_URL" npm run e2e -- e2e/support-tickets.spec.ts`；PR 创建时带 `run-e2e`。
- [ ] 4.4 `npm --prefix server run build`、`npm run build`、`npm run test:architecture`、`npm run check:architecture`、`npm run check:migrations`、`git diff --check`；在交接记录命令、SHA 与退出码。
