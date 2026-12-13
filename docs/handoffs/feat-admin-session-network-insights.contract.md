# 后台用户会话与安全事件网络风控可见性任务契约（Track 2）

基线：`origin/develop@416d751b929646b1211dff056cf2fb5067a72eb3`（2026-12-13）。
分支：`feat/admin-session-network-insights`（目标分支 `develop`，含 1 个新表迁移，无已有大表 DDL/索引变更）。
任务来源：Owner 于 2026-12-13 针对后台“用户详情 → 登录会话”显示“未知设备”且无法看到登录 IP/设备明细的问题，明确批准在受控管理端展示完整原始 IPv4/IPv6、IPv6 `/56`、完整 User-Agent 以及可信归属地/ASN，用于平台风控，并授权按 GPT-6.3-Astra 工程方案实施。

> 授权边界（`AGENTS.md` §4 / §5）：本契约仅授权在本地分支实施应用代码、数据库迁移、OpenAPI/文档同步与本地验证。**未获得推送、创建/合并 PR、操作 `master` 或修改 CI/Docker/Compose/Nginx/生产环境的授权**；生产只读密钥文件挂载与可信边缘地理头透传需由 Owner 另行授权运维落地。

## 一、对既有规格的获批例外登记

本次登记 Owner 于 2026-12-13 明确批准的对既有 **D2、D3 及 M3 `REQ-NF-05`** 的**后台受控查看例外**：

1. **完整保留（不可放宽）**：
   - 用户端 `GET /api/auth/sessions` 保持 6 字段最小化契约（`CHK-SES-02`），绝不返回原始 IP、完整 UA、IPv6 `/56` 或地理/ASN。
   - `RefreshToken.ip` 与 `RefreshToken.userAgent` 继续写 `null`；`RefreshToken.deviceLabel` 与 `ipHint` 保持最小化脱敏（IPv4 `/24`、IPv6 `'IPv6 地址'`）；`sessionRetentionCron.ts` 的 `scrubLegacyRefreshTokenMetadata()` 保持原样。
   - `SecurityEvent` 继续只存既有 `ipHash`、`deviceHint` 与封闭 `detailSafe`，`serializeSecurityEvent` 输出结构不变。
   - `FileGrantLog.userAgent` 保持受控客户端摘要不变；D4 重放检测状态机完整保留。
2. **新增受控后台明细例外**：
   - 仅当部署挂载独立 32 字节 AES-256-GCM 密钥（默认只读路径 `/run/secrets/monexus_auth_network_key_v1`，未挂载时默认关闭采集且认证正常）时，将原始网络信息加密写入独立短期表 `AuthNetworkSnapshot`（30 天 TTL，自动清理，可移植备份排除 `TABLE DATA`）。
   - 仅拥有独立权限 `users.network.read`（叠加 `users.read`，安全事件再叠加 `audit.details.read`）并通过 MFA 的管理员可按需单条查看，且每次查看必须在同一事务内写入 `AdminLog`（审计失败则禁止返回明文），响应设置 `Cache-Control: private, no-store` 与 `Pragma: no-cache`。

## 二、变更清单

1. **数据库与迁移**：新增 `AuthNetworkSnapshot` 模型与迁移 `20261213090000_auth_network_snapshot`（含 FK `ON DELETE CASCADE`、source/target/ipVersion/expiresAt/nonce/authTag CHECK 约束、唯一约束与新表索引）。
2. **运行时密钥与网络元数据**：
   - `server/src/config/index.ts`：通过只读运行时密钥/开关文件加载（不新增 `envSchema` 环境变量，不修改 Compose 且满足 `check-compose-env.mjs`），严禁复用 `JWT_SECRET`/`MFA_ENCRYPTION_KEY`/`ABUSE_HASH_KEY` 或降级明文。
   - `server/src/lib/authNetworkMetadata.ts`：唯一从 `req.ip` 提取规范 IPv4/IPv6 与 `/56`，净化并按 16 KiB UTF-8 Unicode 边界截断完整 UA，抽象 `NetworkGeoProvider`（`TrustedEdgeGeoProvider` 仅在 `cloudflare_openresty_nginx` + `TRUST_PROXY=2` + 显式开关 + 公网 IP 时读取内部受控头，否则 `NullGeoProvider` 返回 `null`）。
   - `server/src/modules/auth/networkSnapshotCrypto.ts` & `networkSnapshot.ts`：AES-256-GCM（12B nonce + 16B tag + AAD 绑定元数据与毫秒规范化时间戳）、`ipCorrelationHash` 复用 `hashAbuseEventIp`、登录写 `session_login`+`session_latest`、刷新仅 upsert `session_latest`、用户源安全事件写 `security_event`（重放吊销走提交后独立写以防回滚）、Prometheus 低基数指标。
3. **保留清理与可移植备份**：
   - `sessionRetentionCron.ts` 新增 `cleanupExpiredAuthNetworkSnapshots()`（30 天 TTL、`FOR UPDATE SKIP LOCKED` + 终检 `expiresAt <= $1`、200 × 25 批）。
   - `portable-backups/service.ts` 在 `pg_dump`、`EXCLUDED_RESTORE_TABLE_DATA_PATTERN` 及恢复后事务全部排除/清空 `AuthNetworkSnapshot`。
4. **后台授权、查询与审计**：
   - 新增权限 `users.network.read`（`super` 自动具备，不回填既有 `operator`）。
   - `admin/userQueries.ts`：`sessions` 改为窗口函数 SQL，返回真实 `deviceLabel`/`deviceName`/`ipHint`/`absoluteExpiresAt`/`revokedAt`/`revokeReason`/`status`；`security-events` 白名单投影 `sessionId`/`deviceHint`/`reason`/`action`/`revokedCount`/`method`；新增 `GET /api/admin/users/:id/sessions/:sessionId/network` 与 `GET /api/admin/users/:id/security-events/:eventId/network`（404 防枚举、403 `PERMISSION_DENIED`、事务内必写 `AdminLog` `user.session.network.viewed` / `user.security_event.network.viewed`）。
5. **后台前端与契约同步**：
   - 新增 `src/components/admin/governance/AuthNetworkDetail.tsx`，更新 `UserDetailSheet.tsx`、`AdminAuthorizationEditor.tsx`、`src/types/governance.ts`、`src/api/governance.ts`、`src/utils/governance.ts`、`src/auth/adminAccess.ts`。
   - 同步 `docs/api/governance-v1/openapi.json`（`1.1.0`）、`docs/superpowers/specs/monexus-api-openapi.json`（`1.11.0`）、`permissions.json`、`admin-navigation.json`、`admin-permissions.md`、`manifest.json`、模块 README、运维文档及两份 OpenAPI 一致性测试。
