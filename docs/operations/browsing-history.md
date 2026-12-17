# 最近浏览：PostgreSQL 与专用 Redis Stream

本能力默认关闭，不改现有缓存、支付和仓库 CI；Compose 仅透传默认关闭的配置，不创建或连接新服务。业务规格见 `openspec/changes/add-account-browsing-history/`。

## 初次启用与暂停

1. 用既有 `npm --prefix server run db:migrate:deploy` 正向迁移，新增两张空表。先用隔离库做双端验收。
2. 准备独立 Redis 7+ 单节点端点（不采集资料时可不部署）。专用内网、存储持久卷与 Redis ACL；生产有跨节点连接时采用受信任的 `rediss://`。不使用公共缓存同一实例、换个编号数据库也不行。运行时只读检查安全持久配置，不自动修配置。
3. Redis 最低要求：`appendonly yes`、`appendfsync always`、`no-appendfsync-on-rewrite no`、`maxmemory-policy noeviction`，确认持久盘健康和剩余空间。AOF 的当前写状态须为 ok。Redis 客户端权限应最小化，限定所属 key 前缀，只允许发队列读写、Lua 调用及其子命令、`CONFIG GET`（不是 `CONFIG SET`）和必要的 `INFO`。其余公网、管理员指令关闭。现有连接器是单端点客户端，不假设 Redis Cluster/Sentinel 已验证。
4. 同一环境所有 API 与 worker 节点配置相同的独立随机 `HISTORY_TOKEN_KEY`（32 字节十六进制）、专用 `HISTORY_QUEUE_URL`、唯一 `HISTORY_QUEUE_PREFIX`（推荐按环境隔离）、`HISTORY_QUEUE_MAX_ENTRIES`（默认 5000）。密钥不要写进仓库或日志。共享 Redis 是否已经启用不决定此功能。队列动态策略最多 5 秒重查，不应在运行期间把实例改成缓存。
5. `HISTORY_MODE=queued` 启用记录。在 split 部署，API 进程只入队，worker 进程消费；单进程 `all` 两者都负责。没有 worker 仍可能短期接收 202，达到积压上限后拒绝；监控必须盯最老消息而不只看 HTTP 请求成功。
6. 暂停：所有节点切成 `read-only`，保留队列地址时 worker 继续排空；已有历史可读、可删。移除地址仅停止消费，不删除原队列。完全关闭 `off` 后，登录态配置注册表下次加载时隐藏入口并停止上下文探测，HTTP 404，消费者和过期作业也暂停。回滚到旧代码保留表；若长期停用，评审后另制定到期数据与专用卷处置流程。密钥轮换使旧凭证/分页游标失效，但不清空 PG，也不影响已签发并入队的旧消息按版本判断。若从旧时间点恢复 PostgreSQL，须先暂停并换新队列前缀再启用；旧队列不能重投到恢复后的旧 generation。

## 负载、耐久和隐私边界

- Redis Lua：账号固定窗口最多 20 次/60 秒；账号＋商品＋generation 去重 60 秒；队列达到硬上限不裁未处理条目。入口单独做每副本/来源 IP 限流，不占订单/兑换共用的 API 配额。每副本的 2 读＋2 写入请求＋1 删除仅是已验证会话/数据库预算，不能当全局限额。删除独立于遥测；实际容量需以部署连接池、磁盘和生产负载演练衡量。
- Redis worker：16 条/批，按账号分为短事务；租约从 PEL 的 idle 计算，60000 ms 后可接管；首先验证账号、匹配版本、商品可见性，PG UPSERT 幂等，随后 ACK＋删除 Stream entry。有一方在 ACK 前退出，接手 worker 可以重做。
- 只有一组消费者；不要把其他消费者直接订到会主动 XDEL 的 Stream。不可用时拒绝新写但不改商品、交易等。普通缓存实例不用于本功能。单节点 AOF 不是跨故障域复制；卷/磁盘丢失可能丢掉未消费的历史，不应用于交易或审计。
- Redis 暂存账号 ID、商品 ID、版本和时间。在 PG 存 30 天：历史读路径滚动过滤；定时任务每分钟每轮至多 500 条，按到期索引和 CronLease；每账号保留最新最多 100 物理条，前 50 原始记录再与实时可见商品匹配。删除后**旧队列不回填**；Redis AOF 旧片段要等重写、备份按环境隐私政策滚动，不承诺立即物理擦除。Redis 死信只保留最多 200 条匿名原因，不保存事件；旧历史不可重放。
- 使用现有认证跟踪账号；跨端不是实时广播。新进入时读取 PG；历史隐藏标签页打开不算浏览；上下文慢于详情时主动丢弃首个事件，不给旧事件套新版本。
- 凭证、请求体、商品 ID 不进入历史端点 URL/日志。分页 token 经 AEAD 隐藏游标内部标识。监测按结果类汇总，不带用户/商品 label。不要因为调试导出 XRANGE/JSON 原始内容。

## 看什么指标，出事怎么办

本 PR 把规则放入已有挂载的 `background-alerts.rules.yml`（`monexus-browsing-history` 组）。本次未运行生产部署；默认关闭时不会产生历史入队或消费异常信号。队列监控只见于跑 worker 的实例；其余源可按部署既有 scrape 标签过滤。

- 有 HTTP 请求但 `monexus_history_enqueue_total{outcome="unavailable|full"}` 不断增长：确认队列端点/ACL、网络、AOF、持久卷、队列达到上限。不要临时关闭持久化或骤增池上限。入队模式可切只读，等 worker 恢复。
- `monexus_history_queue_oldest_seconds` 超 30 秒或 `monexus_history_queue_entries` 上升，或触发 `MoNexusHistoryWorkerAbsent`（当前配置 `monexus_history_worker_expected == 1`，即 `queued` 模式或保留队列地址的 `read-only` 排空模式，但超过 120 秒无健康 worker 心跳 `monexus_history_worker_last_success_timestamp_seconds`）：检查 worker 副本是否运行、数据库池/死锁/慢查询、盘 fsync。只查看 `XLEN`、`XPENDING stream group` 摘要、`XINFO GROUPS`、`INFO persistence`，不要打印 payload。出现重试 / 过期告警先保商城，不擅自重放，恢复制品后观察队列最老时间回落。
- 死信 `:dead-v1` 仅有匿名原因；不做重放。报警可检查配置或恢复 worker；必要时先切只读，再另行审批有损处置。禁止通过 `XTRIM`、`XGROUP SETID`、`DELCONSUMER` 手动甩掉未完成消息。
- 数据库检查参照现有 Commerce API P95/P99、pool wait、锁等待、`monexus_history_delivery_seconds` 和 retention job staleness。先确认瓶颈实际在等待、刷盘还是每秒独特账号，而不是依据业务假定升级。

## 复验（仅可丢弃的测试库和环回 Redis）

- 迁移：`DATABASE_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy`。
- 真实集成：`TEST_HISTORY_REDIS_URL=redis://127.0.0.1:56465 npm --prefix server test -- src/__tests__/browsing-history.test.ts`。未配置时仅跳过 Redis 集成场景，PG 仍运行。
- 跨端浏览器：默认仓库 E2E 源 Redis 不启用，所以此一条旅程只 mock 历史接口，登录与商品仍走本地后端。专用隔离栈配上述 env，并用 `E2E_HISTORY_REAL_QUEUE=true npm run e2e -- e2e/browsing-history.spec.ts` 强制真实后端和队列，不用 mock。Chromium / WebKit 分别验；这并不等于 iPhone 真机。
- 负载不能跑生产。先记录服务端假数据下 PostgreSQL 查询/队列长度与消费年龄，再以重复视图（同商品 × 同账号）和高基数（不同账号/商品）各打短峰，观察 P95。重跑前后对比一个与历史无关的轻量产品读路径，区分本地数据与生产预算。

## 审查后的启用证据

- 最近浏览仍保持现有默认 off。需要暂缓记新浏览、又让用户保留可读可删和 30 天老化时，使用 read-only。别把 off 当成擦除历史；它同时隐藏入口并暂停任务。
- 切换供读的 PostgreSQL 恢复点前，先暂停写入并退役旧 Stream 前缀。在隔离库验证已删除项不会回放、新事件能进专用队列、原有商品与支付退化不受影响，才另行审批启用。不承诺备份立即物理抹除；加密备份留存、隐私告知和恢复目标由出品方评审。
- CI 的专用 Redis 实例把故障窗口从共享缓存分开；有持久卷规格、未读/待确认恢复、清空代际、拒绝裁掉积压及只读降级的证据，仍不能代替真实异常告警送达或恢复演练。

## 采样先于扩容

按入口记录可用率和 p95，并分别看订单久待入账、Redis 老化/拒绝率、商品缓存回源与 PG 连接池等待。使用现有低基数标签（路径分组、阶段和结果），禁止用户、商品、订单 ID 作指标标签。平稳和峰值分别采样；先明确值班接收人并演练一次，之后才设生产阈值或添加跨进程同键合并。没有生产观测时不承诺容量、SLA 或 RPO/RTO。
