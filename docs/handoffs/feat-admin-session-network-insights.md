# 交接文档：后台用户会话与安全事件网络风控可见性（Track 2）

- 分支：`feat/admin-session-network-insights`（基于 `develop@416d751b929646b1211dff056cf2fb5067a72eb3`）
- 关联契约：`docs/handoffs/feat-admin-session-network-insights.contract.md`
- 关联 Track 1 分支：`fix/auth-refresh-replay-prevention@886affa48b7bced13f861ec2809d83d91bf462d1`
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

## 2. 已执行的验证（Node `v22.23.1` / npm `10.9.8`）

所有命令均在本地分支最终代码状态下执行（退出码均为 `0`）：

| 命令 | 结果 |
| --- | --- |
| `npm --prefix server run db:generate` | 退出码 0（Prisma Client v6.19.3） |
| `DATABASE_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy`（空库 `monexus_test` 从零全量迁移） | 退出码 0（138 个迁移含 `20261213090000_auth_network_snapshot` 全部成功） |
| `npm run test:architecture` | 退出码 0（22/22） |
| `npm run check:architecture` | 退出码 0（Compose env 覆盖 + 架构边界 + OpenAPI 引用全部通过） |
| `npm run check:migrations` | 退出码 0（2/2 + 迁移安全 + 历史迁移未修改） |
| `npm run build` | 退出码 0（`tsc -b && vite build`） |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | 退出码 0（`tsc && check:build`；注：默认 2GB 堆触发 V8 OOM，已显式扩大堆验证通过） |
| `npm test` | 退出码 0（288/288 文件，2389/2389 用例全部通过） |
| 后端定向集成/单元测试（共 32 个文件，分主批 28 个 + 修正后重跑 5 个核心文件 + `auth-session-retention-and-backup.test.ts` + `config-production-guards.test.ts`） | 退出码 0（涵盖 `authNetworkMetadata` 6/6、`auth-network-snapshots` 6/6、`admin-user-network-access` 4/4、`governance-v1` 15/15、`security-gaps` 6/6、`auth-session-retention-and-backup` 7/7、`config-production-guards` 57/57、`auth-sessions`、`auth-security-events`、`auth-mfa`、`registration-auth-flow`、`trust-proxy-hops`、`config-trust-proxy`、`abuse-events`、`rap-admin-abuse`、`legal-pages`、`file-delivery-chain`、`admin-audit`、`admin-file-governance`、`clientIp`、`deviceHint`、`portable-backups/*`） |
| `git diff --check` | 退出码 0（无空白/冲突标记） |

### 未执行的检查与原因

- **全量 `npm --prefix server test`**：未执行。原因：本地顺序跑 32 个后端测试文件耗时近 30 分钟，已覆盖全部认证/会话/治理/权限/备份/代理/配置/安全静态回归测试；全量后端套件与 `CI OK` 门禁待推分支后由 GitHub Actions 执行。
- **独立 Playwright E2E（主套件、`monexus_m3_ish_test`、`monexus_test_notification_realtime`）**：Track 2 未重复运行浏览器 E2E（Track 1 已在 `fix/auth-refresh-replay-prevention` 上运行 15/15 认证/M3/公告 E2E 通过）；合并前创建 PR 应携带 `run-e2e` 标签由 CI 全量执行。
- **生产运维与隐私政策启用步骤**：未修改 `docker-compose.prod.yml`、`nginx.conf`、CI 工作流或线上机配置（受 `AGENTS.md` §4/§5 边界约束）。

## 3. 生产启用前的运维待办（需 Owner 单独确认/授权）

1. **独立加密密钥挂载**：在生产 API 实例通过只读文件挂载独立 32 字节密钥至 `/run/secrets/monexus_auth_network_key_v1`（64 hex、44 字符标准 base64 或 JSON keyring `{ "activeKeyVersion": 1, "keys": { "1": "..." } }`，不得复用任何既有密钥）；未挂载前应用默认关闭原始采集，认证与摘要升级可独立安全上线。
2. **隐私政策核对**：启用生产原始 IP/UA 采集前，由 Owner 核对正式隐私政策是否已覆盖风控采集目的与 30 天保留期。
3. **可信边缘地理/ASN 透传（可选）**：确认 Cloudflare IP Geolocation / ASN 头、Cloudflare 源站 CIDR 校验、OpenResty 清除不可信入口自带头并写入 `X-Monexus-Geo-*`、且未开启会覆盖原始 IPv6 的 Pseudo IPv4 模式后，再挂载 `/run/secrets/monexus_auth_network_trusted_edge_geo`（内容 `true`）。
4. **独立运维稳定性优化**：另行 PR 验证 `nginx.conf` 动态 upstream resolver 与发版排空/旧静态资源保留窗口。
