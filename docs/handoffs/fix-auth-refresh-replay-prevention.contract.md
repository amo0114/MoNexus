# 会话刷新防重放误踢任务契约（Track 1）

基线：`origin/develop@416d751b929646b1211dff056cf2fb5067a72eb3`（2026-12-13）。
分支：`fix/auth-refresh-replay-prevention`（目标分支 `develop`，无数据库迁移）。
任务来源：Owner 于 2026-12-13 针对生产环境发版与日常会话偶发全端掉登录问题，授权排查 `oracle-sg` 生产现象并由 GPT-6.3-Astra 出具双轨工程方案后，批准按方案实施。

> 授权边界（`AGENTS.md` §4 / §5）：本契约仅授权在本地分支实施前端防误踢修复、测试、文档与本地验证。**未获得推送、创建/合并 PR、操作 `master` 或修改 CI/Docker/Nginx 部署配置的授权**；运维配套项另行记录供 Owner 决策。

## 一、目标与根因

解决“浏览器已发出 `POST /api/auth/refresh` 且服务端已完成轮换（`R0 -> R1`），但客户端因发版 `chunkRecovery` 重载、页面隐藏/卸载、断网或 15s 超时未能确认/写入 `Set-Cookie`，恢复后再次提交旧 Cookie `R0` 触发 D4 `session_replay_detected` 导致全端设备被吊销”的客户端时序漏洞。

## 二、硬约束与非目标

1. **完整保留后端 D4 重放检测契约**：不修改 `server/src/modules/auth/service.ts`、`controller.ts` 或放宽 `auth-sessions.test.ts` 的 D4 断言；不加无条件宽限期，不按 IP/UA 豁免，不把全端吊销降级为单设备吊销，不缓存明文后继 Refresh Token。
2. **不新增第三方依赖**，不升级 Node/npm/现有依赖，不改 CI/Docker/Nginx/部署脚本。
3. **非秘密持久化**：刷新协调标记仅存 `{ version: 1, attemptId, userId, sessionId, startedAt, phase }`，绝不存储 Token、Token 哈希、密码、MFA 材料、IP、UA、URL 或仅页面内有效的 `authEpoch`。

## 三、变更清单

1. **非秘密待完成刷新标记与无 Web Locks 后备**（`src/auth/pendingAuthRefresh.ts`、`src/api/authCookieLock.ts`）：
   - `monexus-auth-pending-refresh-v1` 在发送 `/api/auth/refresh` 前落盘并回读；正常 200 且确认新 Token 与 `lastCompletedRefreshAttemptId` 同次持久化后按 `attemptId` CAS 清理；明确 400/401/`409 SESSION_CHANGED`/429 按既定语义清理；超时、断网、取消、5xx、畸形 200 或持久化失败保留并转为 `uncertain`（禁止定时自动清除）。
   - 无 Web Locks 时使用原生 IndexedDB `readwrite` 短事务按 `${userId}:${sessionId}` 原子认领与 `attemptId` CAS 清理（事务不跨越网络请求）；两种设施均不可用或存储损坏/不可写时拒绝自动轮换。
   - 导出 `AuthRefreshUncertainError` 与受控重新登录提示事件，首次异常保留本地登录态，后续需要续签时仅提示一次且提供“重新登录”入口（不调用远程 logout/revoke-all）。
2. **Store、刷新协调、跨标签同步与请求拦截**（`src/stores/authStore.ts`、`src/api/authRefresh.ts`、`src/auth/sessionStorageSync.ts`、`src/api/auth.ts`、`src/api/client.ts`、`src/App.tsx`、`src/components/AuthRefreshUncertainBanner.tsx`）：
   - `monexus-auth` 增加非秘密 `lastCompletedRefreshAttemptId`，与新 `accessToken` 同次持久化，用于弥合“Token 已落盘、pending 标记尚未删除即重载”窗口，并防止旧标签 `setUser`/`updatePoints` 降级已提交的刷新版本。
   - 最终登录、注册、MFA 最终确认/验证、显式登出、改密成功后按身份清理旧刷新保护；登录失败、202 MFA 预认证与等待确认期间不清除。
   - 拦截器识别 `SESSION_REVOKED` 终局拒绝避免无意义刷新，且绝不将 `AuthRefreshUncertainError` 伪装为普通 401。
3. **发版重载与刷新互锁**（`src/lib/chunkRecovery.ts`、`src/components/RouteErrorBoundary.tsx`、`src/components/AppErrorBoundary.tsx`）：
   - 无 Cookie 修改时保持同步重载；有 Cookie 修改在途时登记单次恢复意图、等待期间禁止新自动刷新、完成后重载；超时（`AUTH_REFRESH_TIMEOUT_MS + 2000ms`）时不无保护强刷。
4. **回前台收敛与埋点隔离**（`src/components/NotificationRealtimeBridge.tsx`、`src/realtime/notificationStream.ts`、`src/hooks/useAnnouncements.ts`、`src/stores/appStore.ts`、`src/lib/recommendationTracking.ts`）：
   - 页面隐藏时暂停主动 `auth.expiring` 刷新、SSE 401 认证重连与后台轮询；回前台通过单飞恢复合并 `visibilitychange` 与 `pageshow`，先完成一次必要续签再派发 `all.visible`。
   - `notificationStream` 相同 Token 不重复建连，遇到 `AuthRefreshUncertainError` 停止无限 401 重连；`useAnnouncements` 已登录态交由 `all.visible` 驱动、游客保留独立监听，且失败读不触发立即补跑；`appStore.refreshNotificationUnread` 增加会话作用域单飞与单次 trailing。
   - `recommendationTracking.ts` 永不调用 `refreshAccessToken`，过期/身份变化/不确定状态静默丢弃，隐藏或 `pagehide` 后不安排延迟补发。

## 四、验收标准

- 前端构建（`npm run build`）、架构检查（`npm run test:architecture && npm run check:architecture`）、全部 Track 1 新增与存量单测及全量 `npm test` 全部通过。
- `e2e/auth-session.spec.ts` 新增双设备（两个独立 BrowserContext）刷新响应丢失故障复现用例并验证通过。
- 后端 D4 既有测试保持未修改且通过。
