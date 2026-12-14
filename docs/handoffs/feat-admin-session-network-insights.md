# 交接文档：后台用户会话与安全事件网络风控可见性（Track 2）

- 分支：`feat/admin-session-network-insights`（基于 `develop@416d751b929646b1211dff056cf2fb5067a72eb3`）
- 关联契约：`docs/handoffs/feat-admin-session-network-insights.contract.md`
- 关联 Track 1 分支：`fix/auth-refresh-replay-prevention`（零文件交集）
- 目标合并分支：`develop`（待 Owner 授权推送与 PR 创建，创建 PR 时需带 `run-e2e` 标签并完成独立审查）

## 1. 实施范围与核心变更

1. **数据库与迁移**
   - `server/prisma/schema.prisma` 与 `server/prisma/migrations/20261213090000_auth_network_snapshot/migration.sql`：新增独立短期表 `AuthNetworkSnapshot`（30 天 TTL、`ON DELETE CASCADE`、source/target/ipVersion/expiresAt/nonce/authTag CHECK 约束、`(userId, sessionId, source)` 与 `securityEventId` 唯一约束及新表索引，不触碰存量大表 DDL）。
   - `server/src/modules/auth/sessionRetentionCron.ts`：新增 `cleanupExpiredAuthNetworkSnapshots()`（`FOR UPDATE SKIP LOCKED` + `AT TIME ZONE 'UTC'` 终检 `expiresAt <= now`，200 × 25 批，低基数 Prometheus 指标）。
   - `server/src/modules/portable-backups/service.ts`：`pg_dump` 排除 `AuthNetworkSnapshot` TABLE DATA（保留 DDL），`filterRestoreTocList` 同步过滤，恢复后事务清理。
2. **运行时密钥、采集与加密**
   - `server/src/config/index.ts`：新增只读运行时文件加载器 `loadAuthNetworkRuntimeConfig()`（默认 `/run/secrets/monexus_auth_network_key_v1` 与 `/run/secrets/monexus_auth_network_trusted_edge_geo`），支持 64 hex / 44 canonical base64 / JSON keyring `{ activeKeyVersion, keys }`；禁止复用 `JWT_SECRET` / `MFA_ENCRYPTION_KEY` / `ABUSE_HASH_KEY`；文件缺失时默认关闭原始采集且不阻断认证；未新增 `envSchema` 键，满足 `check-compose-env.mjs` 且不触碰 Compose。
   - `server/src/lib/authNetworkMetadata.ts`：仅从 Express `req.ip` 提取规范 IPv4/IPv6 与 `/56`，按 16 KiB UTF-8 Unicode 边界截断并剔除控制/双向字符的完整 UA，`TrustedEdgeGeoProvider` 严格要求四重信任条件（`cloudflare_openresty_nginx` + `TRUST_PROXY=2` + 显式开关 + 公网 IP），否则 `NullGeoProvider` 返回 `null`。
   - `server/src/modules/auth/networkSnapshotCrypto.ts` & `networkSnapshot.ts`：AES-256-GCM（12B nonce、16B tag、AAD 绑定元数据与毫秒规范化时间戳）、`ipCorrelationHash` 复用 `hashAbuseEventIp`；登录写 `session_login` + `session_latest`，刷新仅 upsert `session_latest`，用户源安全事件写 `security_event`（重放吊销走提交后独立写，快照失败绝不回滚 D4 吊销）；后台封禁/商家停用不传 `network`，避免把管理员 IP 误归因给目标用户。
   - 普通用户端 `/api/auth/sessions` 保持 6 字段最小化契约不变，`RefreshToken.ip`/`userAgent` 继续写 `null`，`SecurityEvent` 封闭词表与 D4 状态机完整保留。
3. **后台授权、查询、按需明细与审计**
   - 新增独立权限 `users.network.read`（仅 `super` 自动拥有，不回填既有 `operator`），路由策略置入 `^users(\/|$)` 之前。
   - `server/src/modules/admin/userQueries.ts`：`sessions` 改为窗口函数 SQL（活跃行优先、同毫秒 `id DESC`、过滤 `refresh_rotation`、兼容老管理员 7 天截断、所有 `$queryRaw` 时间比较采用 `AT TIME ZONE 'UTC'` 规避非 UTC PostgreSQL 时区偏差）；`security-events` 白名单投影；新增 `GET /api/admin/users/:id/sessions/:sessionId/network` 与 `GET /api/admin/users/:id/security-events/:eventId/network`（组合鉴权、404 防跨用户枚举、`Cache-Control: private, no-store`、`Pragma: no-cache`、同事务必写 `AdminLog` `user.session.network.viewed` / `user.security_event.network.viewed`，审计失败禁止返回明文）。
4. **后台前端与契约文档同步**
   - 新增 `src/components/admin/governance/AuthNetworkDetail.tsx`，更新 `UserDetailSheet.tsx`、`AuditDetail.tsx`、`AdminAuthorizationEditor.tsx`、`src/utils/governance.ts`、`src/types/governance.ts`、`src/api/governance.ts`、`src/auth/adminAccess.ts`。
   - 同步 `docs/api/governance-v1/openapi.json`（`1.1.0`）、`docs/superpowers/specs/monexus-api-openapi.json`（`1.11.0`）、`permissions.json`、`admin-navigation.json`、`admin-permissions.md`、`manifest.json`、3 份合成夹具、`src/test/governanceFixtures.ts`、模块 README 及运维文档。

## 2. 独立审查第一轮修复（针对 `ea013f2b` 的 5 P1 + 6 P2 + 1 P3）

1. **独立密钥与 32 位版本边界（P1-1 / P2-2）**：`server/src/config/index.ts` 在 `hmacKeyReusesOtherSecret` 中增加严格 64-hex（含大小写与 hex/base64 跨编码）及 keyring 全历史版本校验；`activeKeyVersion` 与版本键统一限定 PostgreSQL 32-bit `INTEGER` 范围 `1..2147483647`。
2. **组解密失败整体关闭与逐行过期终检（P1-2 / P1-4）**：`server/src/modules/auth/networkSnapshot.ts` 区分 `ok` / `expired` / `failed`，任意未过期行认证解密或密钥解析失败时整组返回 `unavailable`（清空全部明文，保留 `AdminLog` 查看审计）；`userQueries.ts` 在事务内传入 `nowProvider`，查询前与逐行解密前均重新校验 `expiresAt`。
3. **后台会话摘要历史脏数据白名单过滤（P1-3）**：`server/src/lib/clientIp.ts` 新增 `isValidRedactedIpHint` / `normalizeStoredIpHint`，`userQueries.ts` 对 `ipHint`（仅合法公网 IPv4 `/24`、`'IPv6 地址'`、`'未知 IP'`）与 `revokeReason`（SQL 与 JS 双层限制在 `SESSION_REVOCATION_REASONS`）重新校验。
4. **迁移前旧版本可移植备份恢复兼容（P1-5）**：`server/src/modules/portable-backups/service.ts` 在 `restoreDatabase()` 中识别不含 `AuthNetworkSnapshot` DDL 的旧归档，在同一个 `psql --single-transaction` 内先 `DROP TABLE IF EXISTS public."AuthNetworkSnapshot"` 再执行 `pg_restore` 清理与恢复（两条恢复路径均保留敏感表数据排除且失败自动原子回滚，随后 `prisma migrate deploy` 重建新表）。
5. **边缘重复地理头拒绝（P2-1）**：`server/src/lib/authNetworkMetadata.ts` 优先检查 `req.headersDistinct` 与 `req.rawHeaders`，拒绝被 Node `IncomingMessage` 合并成逗号字符串的重复 `X-Monexus-Geo-*` 头。
6. **全路径禁缓存头（P2-3）**：`server/src/app.ts` 在最早的 `/api/admin` 路由之前挂载针对两个网络明细路径的 `Cache-Control: private, no-store` / `Pragma: no-cache` 中间件，覆盖 401/403/400/404/500/200 全部响应。
7. **前端主动感知远程撤权与展示期限（P2-4）**：`src/stores/adminCapabilities.ts` 新增无闪烁 `revalidate()` 与跨标签/窗口变更通知；`src/components/admin/governance/AuthNetworkDetail.tsx` 在窗口聚焦、回前台、权限变更通知及周期轮询时重验权限，权限丢失或重验失败立即销毁明文并收起，同时施加 5 分钟展示 TTL 上限。
8. **OpenAPI 3.0.3 原生可空兼容与非 UTC 安全事件时间（P2-5 / P2-6 / P3-1）**：两份 OpenAPI 改为 OAS 3.0.3 + 原始 Ajv 均直接通过的 `oneOf` 可空引用与含 `null` 枚举；`securityEvents.ts` 与 `service.ts` 改用显式 Node UTC 时间作为事件/重放快照 `capturedAt`；`admin-user-network-access.test.ts` 修复 `SessionListResponse.items` → `ActiveSessionSummary` 解析、补充原始 Ajv（无 `nullable()` 改写）全夹具校验并显式锁定既有基线 `support.read`/`support.handle` 差异。

## 3. 独立审查第二轮修复（针对 `05b427ef` 的 2 P1 + 2 P2 + 1 P3）

1. **旧归档组合恢复 SQL 输出流单次 `pipeline` 接管（R2-P1-1）**：`server/src/modules/portable-backups/service.ts` 将 `writeCombinedRestoreSql` 重构为异步生成器 + 单次 `pipeline(Readable.from(..., { objectMode: false }), createWriteStream(...))`，覆盖打开失败（`ENOSPC`/`EACCES`/`ENOENT`）、前缀首块写入失败与正文写入失败，确保 Promise 正常拒绝且不触发未处理 `error` 事件导致进程退出；新增流失败回归测试（验证零 `uncaughtException` 且读流正常关闭）。
2. **用户端 `GET /api/auth/sessions` 历史脏字段白名单归一化（R2-P1-2）**：`server/src/modules/auth/sessionService.ts` 在 `listActiveSessions`（及防御性在 `createRefreshTokenRecord`）复用 `normalizeStoredIpHint` 与 `normalizeStoredDeviceLabel`，确保活跃行若含历史原始 IP、私网掩码或原始 UA/自由文本，永不透传到用户端响应，同时保持精确 6 字段与 `RefreshToken.ip`/`userAgent` 写 `null` 约束。
3. **隐藏态零轮询与明文即时销毁（R2-P2-1）**：`src/components/admin/governance/AuthNetworkDetail.tsx` 在标签页切入 `hidden` 时立即销毁内存与 DOM 明文、中止在途请求并停止周期轮询（隐藏态下定时/focus/BroadcastChannel/自定义事件零请求）；无明文且无在途明细请求（含 `unavailable`）时不启动周期定时器；回前台时先锁定重新查看按钮并完成前景权限重验（撤权则立即收起，允许后由管理员显式点击重新查看）。补充隐藏态、无快照、回前台重验/撤权及重复挂载卸载回归测试。
4. **早期请求解析与全局限流禁缓存头覆盖（R2-P2-2）**：`server/src/app.ts` 将两个敏感网络明细路径的 `Cache-Control: private, no-store` / `Pragma: no-cache` 中间件提前至 `express.json()` 与 `apiLimiter` 之前（严格保持支付/外部 bot webhook、商品公共货架与交付文件路由既有相对顺序），补充畸形 JSON `400 INVALID_JSON` 与全局限流 `429 RATE_LIMITED` 禁缓存头回归断言。
5. **真实 D4 重放路径非 UTC 时区回归测试（R2-P3-1）**：`server/src/__tests__/auth-network-snapshots.test.ts` 在真实 `POST /api/auth/refresh` 重放事务内注入 `SET LOCAL TIME ZONE 'Asia/Shanghai'`，端到端验证 `handleRefreshReplay` 提交后快照 `capturedAt`/`expiresAt` 严格对齐 Node UTC 时间，不受会话时区偏移影响。

## 4. 独立审查第三轮修复（针对 `1c435f5f` 的 3 P2 及低风险归一化一致性，经 Owner 授权第 4 轮收口）

1. **隐藏前在途权限请求可取消且禁止触发后台续签（R3-P2-1）**：`src/api/governance.ts` 为 `getAdminCapabilities` 增加可选 `{ signal, skipAuthRefresh }`；`src/stores/adminCapabilities.ts` 为 `revalidate` 增加 `{ fresh, signal, skipAuthRefresh }` 隔离请求与取消错误处理；`src/components/admin/governance/AuthNetworkDetail.tsx` 为每次权限重验绑定独立 `AbortController` 并传 `{ fresh: true, signal, skipAuthRefresh: true }`，切入 `hidden` 或组件卸载时立即中止，确保隐藏后绝不进入 Axios 401 自动续签或重试。
2. **回前台强制新一代权限校验、禁止复用隐藏前 Promise（R3-P2-2）**：`src/stores/adminCapabilities.ts` 在 `fresh: true` / 传入 `signal` 时不复用已有 `revalidating.promise`、清空同身份旧槽并推进 `activeSeq`，使隐藏前未结算的旧 Promise 既无法解锁前端按钮、也无法覆盖新版 Store 状态；补充 `AuthNetworkDetail.test.tsx` 快速隐藏→回前台双请求与旧成功结果不解锁回归测试。
3. **无参数解码原始路径正则禁缓存中间件（R3-P2-3）**：`server/src/app.ts` 将早期禁缓存中间件改为匹配原始路径正则 `ADMIN_NETWORK_DETAIL_PATH_PATTERN`（不经 Express `:param` `decodeURIComponent`），确保含非法百分号编码（如 `%ZZ`）的网络明细路径仍先走 `apiLimiter`（返回 429 + 禁缓存头）与鉴权链，任何响应均携带 `Cache-Control: private, no-store` 与 `Pragma: no-cache`；保持三组承重路由顺序不变并补充 `%ZZ` 限流与鉴权回归断言。
4. **`0.1.2.3` 脱敏与白名单自洽（低风险提示）**：`server/src/lib/clientIp.ts` 在 `redactIpHint` 中将 `0.0.0.0/8` 统一归一化为 `'未知 IP'`，确保 `isValidRedactedIpHint(normalizeStoredIpHint(null, ip))` 恒成立，并补充 `clientIp.test.ts` 断言。

## 5. 独立审查第四轮修复（针对 `22b73348` 的 4 项 P2，经 Owner 授权第 5 轮全清零收口）

1. **`skipAuthRefresh` 401 不污染全局后台权限 Store 且令牌续签后自动前景重验（R4-1）**：`src/stores/adminCapabilities.ts` 在 `status === 401 && options?.skipAuthRefresh` 时不把全局 `state` 改写为 `error`（避免 `AdminPage` 陷入“无法读取后台权限”错误页），而是在 Store 记录响应式 `deferredRevalidate: { identity, staleToken }`；调用方 `AuthNetworkDetail` 仍按返回错误立即 fail-closed 收起，随后 `useAdminCapabilities()` 一旦检测到同会话 `accessToken` 更新且页面可见，自动发起一次带 `AbortSignal` 与 `skipAuthRefresh: true` 的新一代重验（切后台即取消）。
2. **React 批处理快速 hidden→visible 同步锁定按钮（R4-2）**：`src/components/admin/governance/AuthNetworkDetail.tsx` 新增 `setHiddenPausedSync()`，在 `hidden` 事件中同步更新 `hiddenPausedRef.current = true`（并在 `clearState` 同步清零 `hasActiveSensitiveStateRef.current`），确保同一次 React 批处理内连续触发 `hidden`→`visible` 时按钮始终处于禁用等待状态直到新权限结果返回；补充同批事件回归测试。
3. **绝对 URL 形式请求禁缓存头覆盖（R4-3）**：`server/src/app.ts` 将早期禁缓存中间件改为匹配 Express 未解码路径 `req.path`（自动剥离 `http://host` 与查询串且不触发动态参数 `decodeURIComponent`），补充真实 HTTP/1.1 absolute-form（含普通路径、查询串与 `%ZZ`）401/429 回归断言。
4. **网络明细 GET 禁止入队后台自动续签（R4-4）**：`src/api/governance.ts` 为 `getAdminUserSessionNetwork` 与 `getAdminUserSecurityEventNetwork` 设置 `skipAuthRefresh: true`，避免明细 401 在 Cookie 锁排队后延至隐藏态触发刷新；`src/components/admin/governance/AuthNetworkDetail.tsx` 对前景 401 展示可重试提示并在同会话 `accessToken` 于前景更新后自动单次重试（切后台即清除等待）。

## 6. 独立审查第五轮修复（针对 `b41e35c4` 的 4 项 P2，经 Owner 授权第 6 轮全清零收口）

1. **明细 401 等待态切后台无条件清除并进入暂停重验（R5-1）**：`src/components/admin/governance/AuthNetworkDetail.tsx` 在切入 `hidden`（及隐藏态权限信号）时无条件清空 `waitingTokenRefreshStaleRef` 与自动重试状态，并将 401 等待/错误态纳入 `hiddenPaused` 暂停条件；同时在令牌变更自动重试 Effect 增加 `!revalidatingResumeRef.current && !pendingResumeRevalidateRef.current` 守卫，确保回前台时先完成权限重验并要求管理员显式点击“重新查看”才可请求明文（覆盖会话明细与安全事件明细）。
2. **多订阅者延迟重验 Store 级单飞去重与提交序保护（R5-2）**：`src/stores/adminCapabilities.ts` 将 `deferredRevalidate` 触发协调收敛为 Store 级单飞协调器（按 `(identity, accessToken)` 去重、跨多 `useAdminCapabilities()` 订阅者仅发 1 次请求，全部订阅卸载或切后台即中止），并将结果提交门禁由 `activeSeq === seq` 改为单调 `latestCommittedSeq` + `minCommitSeq`，防止后发并发请求的瞬时 429/网络失败或取消吞掉先返回的有效撤权结果。
3. **单次显式查看意图自动 401 重试严格限次 1 次（R5-3）**：`src/components/admin/governance/AuthNetworkDetail.tsx` 为每次显式查看意图维护 `autoRetryConsumedRef` 额度（覆盖 401 后令牌变更与请求在途令牌变更两条分支），二次 401 后清空自动等待并仅保留人工点击“重试”入口（点击后重置额度）。
4. **二次快速 hidden→visible 提交前同步锁阻断点击（R5-4）**：`src/components/admin/governance/AuthNetworkDetail.tsx` 新增同步 `revalidatingResumeRef` + `setRevalidatingResumeSync()`，在 `fetchDetail` 入口直接拦截 `revalidatingResumeRef.current || pendingResumeRevalidateRef.current`，即使同一 React 批处理内在提交 `disabled={true}` 之前直接触发已有按钮 `.click()` 亦不会发出明细请求。

## 7. 已执行的验证（Node `v22.23.1` / npm `10.9.8`）

所有命令均在本地分支最终代码状态下执行（退出码均为 `0`）：

| 命令 | 结果 |
| --- | --- |
| `npm run test:architecture` | 退出码 0（22/22） |
| `npm run check:architecture` | 退出码 0（Compose env 覆盖 + 架构边界 + OpenAPI 引用全部通过） |
| `npm run check:migrations` | 退出码 0（2/2 + 迁移安全 + 历史迁移未修改） |
| `npm run build` | 退出码 0（`tsc -b && vite build`） |
| `npm test` | 退出码 0（288/288 文件，2403/2403 用例全部通过，含新增 R5-1/2/3/4 回归用例） |
| `git diff --check` | 退出码 0（无空白/冲突标记） |
| `git diff --exit-code b41e35c4 -- server/` | 退出码 0（本增量零后端改动；`b41e35c4` 已实跑 `db:generate`、`db:migrate:deploy`、`server build`、`admin-user-network-access` 6/6、`auth-network-snapshots` 9/9 及累计 32 个相关后端测试文件通过） |

### 未执行的检查与原因

- **本增量未重复执行 `server build` 与后端集成测试**：原因：`b41e35c4..HEAD` 仅改动前端 Store/组件与测试，`server/` 零差异；全量后端 6-shard 与 `CI OK` 门禁待推分支后由 GitHub Actions 执行。
- **独立 Playwright E2E（主套件、`monexus_m3_ish_test`、`monexus_test_notification_realtime`）**：Track 2 未重复运行浏览器 E2E；合并前创建 PR 应携带 `run-e2e` 标签由 CI 全量执行。
- **生产运维与隐私政策启用步骤**：未修改 `docker-compose.prod.yml`、`nginx.conf`、CI 工作流或线上机配置（受 `AGENTS.md` §4/§5 边界约束）。

### 第六轮独立复核结论与 Owner 书面接受的后续项（`9ff95476`）

- **第六轮独立复核**（`gpt-6.3-astra`，`high` + `priority`）：**0 P0 / 0 P1 / 1 P2 / 0 P3**，第五轮 4 项 P2（`R5-1` ~ `R5-4`）及前序全部 P0/P1/P2 均已关闭，跨轨基础联测与 `server/` 零增量核验通过。
- **Owner 于 2026-12-14 依据 `docs/agent-workflow.md` §5 书面接受并登记为后续项**：
  - `[P2] R6-1`（`src/stores/adminCapabilities.ts:190` / `:283` / `:311`）：同身份存在两条旧令牌 A 的并发权限请求，续签至 B 且 B 首次延迟重验遇瞬时失败（429/网络错/401）后，第二条旧 A 请求迟到返回 401 会额外触发一次 B 的 `GET /admin/capabilities`（无明文泄露、无越权、无重复刷新 Cookie）。后续将延迟重验请求序号与有效权限提交序号分离后单独收口。

## 8. 生产启用前的运维待办（需 Owner 单独确认/授权）

1. **独立加密密钥挂载**：在生产 API 实例通过只读文件挂载独立 32 字节密钥至 `/run/secrets/monexus_auth_network_key_v1`（64 hex、44 字符标准 base64 或 JSON keyring `{ "activeKeyVersion": 1, "keys": { "1": "..." } }`，不得复用任何既有密钥）；未挂载前应用默认关闭原始采集，认证与摘要升级可独立安全上线。
2. **隐私政策核对**：启用生产原始 IP/UA 采集前，由 Owner 核对正式隐私政策是否已覆盖风控采集目的与 30 天保留期。
3. **可信边缘地理/ASN 透传（可选）**：确认 Cloudflare IP Geolocation / ASN 头、Cloudflare 源站 CIDR 校验、OpenResty 清除不可信入口自带头并写入 `X-Monexus-Geo-*`、且未开启会覆盖原始 IPv6 的 Pseudo IPv4 模式后，再挂载 `/run/secrets/monexus_auth_network_trusted_edge_geo`（内容 `true`）。
4. **独立运维稳定性优化**：另行 PR 验证 `nginx.conf` 动态 upstream resolver 与发版排空/旧静态资源保留窗口。
