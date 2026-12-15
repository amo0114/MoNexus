# Handoff: add-account-browsing-history

- Spec: 本目录 proposal / design / specs；Owner 2026-12-15 先批准实施并补明确本轮包含 Redis 与消息队列。
- 单写者：实施 Agent。分支 `feat/account-browsing-history`，来自 `origin/develop@98da111de35233d62b5417a067f0564570925e57`。本地工作树独立。
- 边界：只开草稿 PR → develop，未合并/发版/连接生产。Compose 文件只透传默认关闭的新配置，无服务创建、无现有 Redis / 网络 / CI 工作流变更；不混 #481、收藏、付款。
- 测试隔离：两套仅环回可丢弃 PostgreSQL 16.16 数据库（`monexus_test_history`、`monexus_test_history_browser`），Redis 7.2.12 专用 AOF 测试实例，不使用生产凭据、用户或订单。
- 独立审查：待 Owner 指定非实施者按 PR 固定 SHA 审查。完成提交、CI 和审查均以 PR 为准。

## 已有本地证据

- OpenSpec strict、迁移/index 检查、Compose 变量覆盖、架构/契约检查。在两套独立 PG 库完整运行项目 migration deployment，已建历史表及索引。
- 后端加入 `browsing-history.test.ts`；真库测试覆盖同账号不同会话、不可见性/账户隔离、游标、30 天和物理上限、删除和真实锁竞态、Redis 断开、满队列不裁剪、PEL 接管及同一事件重试。Redis 集成仅在显式环回地址时跑，默认 CI 没提供专用 AOF 实例时跳过相关场景。
- 浏览器真实链路：Chromium / Linux WebKit 分别用 390×844 模拟手机和 1440×900 桌面，实际登录、显示商品、202 入队、同账户桌面展示并清空，无真实付款。默认 CI 同一场景由独立历史接口夹具覆盖 UI（不等价真队列）。
- 实际杀掉本地 Redis 后用同一 AOF 卷重启，准确恢复 2 条 pending；旧 consumer ACK 0；已提交未 ACK 的保持一行/原时间；另一账号已清空的旧事件重投不回填；队列清空。也验证 `everysec` 模式拒绝入队。此项不是跨节点故障转移或真实掉盘测试。
- 小负载样本，不代表生产：480 个请求中 360 被去重、120 入队且落库；另 400 个唯一键均消费，空闲前总耗时约 3 秒。测量边界是隔离 Redis/PG 阶段，不含 HTTP、登录或真实交易。设备是真实浏览器引擎，不是 iPhone Safari/安卓真机。
- 早期发现兼容问题：测试夹具只改 Offer 不更新产品投影不符合现有价改流程，修正夹具；在现有注册表中加入默认关闭开关，避免关闭时探测干扰积分流水；本地内存限制下并跑编译会被杀，独立复跑可过。最终命令/退出码与 CI 链接随草稿 PR/验收报告。

## 下一步

1. 对草稿 PR 复核版本签发、队列重投/清空、浏览器账号切换和权限边界，再由非实施者给固定 SHA 审查结论。
2. 若将来单独授权上线，先配置独立持久 Redis 并验证演练，指标/告警见 `docs/operations/browsing-history.md`；默认 `off` 不连接或新建 Redis。

## PR #482 Astra 独立审查与修复记录（2026-12-15）

- **Round 1（`98da111d..7715b156`，Astra `gpt-6.3-astra` `high+priority`）**：`REQUEST_CHANGES`（0 P0 / 4 P1 / 5 P2 / 1 Note）。
- **本轮已全部修复**：
  - **P1-01**：`src/pages/BrowsingHistoryPage.tsx` 打开清空/单删确认框时固定绑定 `{ productId, context, generation }`，提交仅使用确认时凭证，焦点刷新检测到换代立即关闭确认框并提示重新核对。
  - **P1-02**：`server/src/modules/portable-backups/service.ts` 在单事务旧备份恢复前缀按子表优先顺序（`BrowsingHistoryItem` → `BrowsingHistoryState` → `AuthNetworkSnapshot`）条件清理仅目标库存在的表，随后沿用正向迁移重建；已补充旧备份直恢复、v3 恢复及失败原子回滚真库测试。
  - **P1-03**：`src/api/browsingHistory.ts` 拆分已知最高 `latest` 上下文与 `writesEnabled` 能力状态，`rememberHistoryContext` 与 `warmHistoryContext` 统一执行单调版本合并，迟到预热不再降级已确认的新 generation；新增 `src/api/browsingHistory.test.ts` 真实 API 模块乱序单测。
  - **P1-04**：服务端 `rejectWhenHistoryOff` 挂载于 `noStoreHistory` 后、限流/JSON 解析/JWT 鉴权前，关闭态统一 404 且零 `UserActiveDay` 写副作用；前端 `BrowsingHistoryPage` 等待 `registryStatus` 确认 `capabilities.browsingHistory === true` 后才挂载请求，关闭态/管理员展示带返回入口的不可用卡片且零探测请求。
  - **P2-01**：`BrowsingHistoryPage` 在 401/403/404 时立即清空展示列表、确认框与上下文缓存并停止焦点自动重试，临时 503 保留既有列表与错误提示；补充 `pageshow` BFCache 刷新。
  - **P2-02**：`server/src/modules/browsingHistory/persistence.ts` 在合理时钟偏差（`<= 60s`）内保留 Redis 分配的不可变 `event.viewedAt`，不再按移动的 PG `clock_timestamp()` 截断，确保同一事件重投严格幂等；超出 60s 的异常未来时间直接丢弃。
  - **P2-03**：`server/src/modules/browsingHistory/worker.ts` 向 `processHistoryMessages` 传递 `AbortSignal`，停机后在每个账号事务前中断，不再启动批次内其余账号事务。
  - **P2-04**：`server/src/modules/browsingHistory/metrics.ts` 新增 `initHistoryMetrics()` 预热全部有界 `outcome` 计数序列并在 `main.ts` 启动前调用；新增 `monexus_history_worker_last_success_timestamp_seconds` 与 `MoNexusHistoryWorkerAbsent` 告警规则，并修正 `docs/operations/browsing-history.md` 指标名。
  - **P2-05**：`e2e/browsing-history.spec.ts` 真实队列模式在记录前清理基线、202 后轮询真实 GET、清空后切回另一设备重读验证；默认模拟夹具改为共享单调递增 generation 并校验 409。
  - **Note + CodeQL 佐证**：`server/src/__tests__/browsing-history.test.ts` 补齐 30 天读侧未清理前过滤、全不可见空页翻页、同代并发双删 409、仅带 Cookie 无 Bearer 拒访 401、真实 Redis 第 21 次 429 限流与匿名死信/PEL 保留回归。CodeQL `server/src/app.ts:116` 已核实系 `develop` 基线既有开放告警 #24（原 115 行 `app.use(cookieParser())` 因新增导入顺移一行），历史接口全部走 Bearer + generation 凭证，未触及认证 Cookie 路径。
- **本地验证（独立 worktree `/root/projects/worktrees/monexus-pr482`，Node v22.23.1 / npm 10.9.8，隔离 PG + 独立环回 AOF Redis 7.2.5）**：
  - `npm --prefix server run build`、`npm run build`、`npm run lint`（0 错误 / 63 警告）、`npm run test:architecture`（22/22）、`npm run check:architecture`、`npm run check:migrations`（2/2）：均 exit 0。
  - `npm test -- --maxWorkers=3`：296/296 文件，2508/2508 用例通过（exit 0）。
  - 后端真库 + 专用 AOF Redis 集成：`browsing-history.test.ts`（14/14）、`auth-session-retention-and-backup.test.ts`（9/9）、`background-alerts.test.ts`（1/1）全部通过（24/24，exit 0）。
- **Round 2（`7715b156..02d99c76`，Astra `gpt-6.3-astra` `high+priority`）**：`REQUEST_CHANGES`（0 P0 / 1 P1 / 3 P2 / 1 Note）；Round 1 全部 4 P1 与核心 P2 业务实现均关闭，并提前命中后端 CI（`Backend build and test (3)`）的 `?schema=public` 测试辅助参数缺陷。
- **Round 2 复核修复（已全部关闭）**：
  - **P1-R2-01**：`server/src/__tests__/browsing-history.test.ts` 的 `makeDbUrl` 新增 `next.searchParams.delete('schema')`，与 `auth-session-retention-and-backup.test.ts` 一致，避免把 Prisma 专用 `?schema=public` 传给 `psql`/`pg_dump`。本地使用显式含 `?schema=public` 的独立测试库实跑 14/14 通过。
  - **P2-R2-01**：`e2e/browsing-history.spec.ts` 真实队列模式优先注册独立测试账号（若注册关闭再回退 seed），并无条件携当前 `context` 清空一次、断言 `generation` 递增且 `items=[]` 与 `nextCursor=null`，杜绝空首页跳过清空导致既有在途事件残留。
  - **P2-R2-02**：`server/src/__tests__/browsing-history.test.ts` 死信隐私断言仅检查 payload 字段数组 `dead[0][1]`，避免误匹配 Redis 自动生成 Stream ID 毫秒时间戳中的 `999`。
  - **P2-R2-03**：`server/src/modules/browsingHistory/metrics.ts` 新增低基数 `monexus_history_worker_expected` gauge 与 `isHistoryWorkerExpected()`（`queued` 或保留 `queueUrl` 的 `read-only` 排空模式为 1，其余为 0），在 `initHistoryMetrics()` 初始化；`MoNexusHistoryWorkerAbsent` 改由 `max(monexus_history_worker_expected) == 1` 判定是否应有健康 worker 心跳，消除 `queued → off / read-only` 切换后 5 分钟窗口误报，并同步更新 `docs/operations/browsing-history.md` 与 5 场景规则测试。
  - **Note（测试断言加固）**：`browsing-history.test.ts` 改用真实登录返回的 `refreshToken` Cookie 验证无 Bearer 的 GET/POST/DELETE 全拒 401；`HISTORY_MODE=off` 零 `UserActiveDay` 写入测试增加 `__resetActiveDayMemoForTests()` 与非历史鉴权路由正对照；并发同代删除显式断言拒绝原因为 `{ status: 409, code: 'HISTORY_CONTEXT_CHANGED' }`；`src/pages/BrowsingHistoryPage.test.tsx` 参数化覆盖 401/403/404 权限撤销与 `pageshow.persisted` BFCache 回归。
- **Round 2 本地实跑验证（独立 worktree `/root/projects/worktrees/monexus-pr482`，Node v22.23.1 / npm 10.9.8）**：
  - `npm --prefix server run build`、`npm run build`、`npm run lint`、`npm run test:architecture`、`npm run check:architecture`、`npm run check:migrations`、`git diff --check origin/develop`：均 exit 0。
  - 前端历史单测：`src/pages/BrowsingHistoryPage.test.tsx`（9/9）+ `src/api/browsingHistory.test.ts`（2/2）= 11/11 通过（exit 0）。
  - 后端真库（`TEST_DATABASE_URL` 显式携带 `?schema=public`）+ 专用环回 AOF Redis 7.2.5：`browsing-history.test.ts`（14/14）、`auth-session-retention-and-backup.test.ts`（9/9）、`background-alerts.test.ts`（1/1）= 24/24 通过（exit 0）。
- **状态**：保持草稿 PR，未合并、未部署，推送 Round 2 修复提交后等待 Astra Round 3 最终增量复核与 GitHub CI 全量结果。
