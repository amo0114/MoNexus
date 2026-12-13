# 交接：会话刷新防重放误踢（Track 1）

- **分支**：`fix/auth-refresh-replay-prevention`（自 `develop@416d751b929646b1211dff056cf2fb5067a72eb3` 切出）
- **契约**：`docs/handoffs/fix-auth-refresh-replay-prevention.contract.md`
- **状态**：本地实现与验证已完成，待独立审查及 Owner 明确授权后推送/创建 PR（创建 PR 时须带 `run-e2e` 标签）。
- **数据库迁移**：无。后端 D4 重放状态机（`server/src/modules/auth/service.ts`）未修改。

## 变更摘要

1. **非秘密待完成刷新标记与无 Web Locks 后备**：
   - 新增 `src/auth/pendingAuthRefresh.ts`（`monexus-auth-pending-refresh-v1`、`AuthRefreshUncertainError`、IndexedDB 原子 `readwrite` 认领与 `attemptId` CAS 清理、`reconcileCompletedPendingAuthRefresh`）。
   - 更新 `src/api/authCookieLock.ts`（区分 `refresh` 与 `session` Cookie 变更，新增 `waitForAuthCookieMutationIdle` 及 `setAutoRefreshBlockedForReload`）。
2. **Store、刷新协调、跨标签同步与请求拦截**：
   - 更新 `src/stores/authStore.ts`（`lastCompletedRefreshAttemptId` 与新 Token 同次持久化，新增 `syncAccessTokenFromStorage`，保护 `setUser`/`updatePoints` 不降级较新刷新版本）。
   - 更新 `src/api/authRefresh.ts`（锁内先检查 pending session commit、对账 `lastCompletedRefreshAttemptId`、发送前落盘并回读 pending 标记、429/400/401/409 按语义清理、超时/断网/5xx/畸形 200/持久化失败转 `uncertain` 禁止盲重试）。
   - 更新 `src/auth/sessionStorageSync.ts`、`src/api/auth.ts`、`src/api/client.ts`、`src/App.tsx`、`src/components/Layout.tsx`，新增 `src/components/AuthRefreshUncertainBanner.tsx`（单次身份作用域重登提示，不自动远程 logout，明确 `SESSION_REVOKED` 终局处理）。
3. **发版重载与刷新互锁**：
   - 更新 `src/lib/chunkRecovery.ts`（新增 `safeReloadPage`，Cookie 变更在途时延迟重载并阻断新自动刷新，超时持久化不确定保护而不无保护强刷）、`src/components/RouteErrorBoundary.tsx`、`src/components/AppErrorBoundary.tsx`。
4. **回前台收敛与埋点隔离**：
   - 更新 `src/realtime/notificationStream.ts`、`src/components/NotificationRealtimeBridge.tsx`（隐藏态暂停主动 `auth.expiring` 刷新、SSE 401 重连与轮询；合并 `visibilitychange` + `pageshow` 为单飞恢复；同 Token 不重复建连；`AuthRefreshUncertainError` 停止 401 循环）。
   - 更新 `src/hooks/useAnnouncements.ts`（已登录交由 `all.visible` 驱动、游客保留独立监听，增加 `inFlightGenerationRef` 兼容 StrictMode 双挂载并消除失败读触发的立即补跑）、`src/stores/appStore.ts`（`refreshNotificationUnread` 会话作用域单飞与单次 trailing，不打印原始 Axios 错误对象）。
   - 更新 `src/lib/recommendationTracking.ts`（永不调用 `refreshAccessToken`，过期/身份变更/不确定状态静默丢弃，隐藏或 `pagehide` 后取消延迟补发）。

## 已执行验证

均在 Node `v22.23.1` / npm `10.9.8`（`node scripts/check-runtime.mjs` 退出码 `0`）下执行：

| 命令 | 结果 |
|---|---|
| `npm run test:architecture` | 退出码 `0`（22/22） |
| `npm run check:architecture` | 退出码 `0` |
| `npm test` | 退出码 `0`（289/289 文件，含新增 `pendingAuthRefresh.test.ts`、`client.test.ts` 及全部 Track 1 扩展单测） |
| `npm run build` | 退出码 `0` |
| `git diff --check` | 退出码 `0` |
| `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/auth-sessions.test.ts` | 退出码 `0`（22/22，D4 回归全绿） |
| `npm run e2e -- --workers=1 e2e/auth-session.spec.ts e2e/m3-identity-security-hardening.spec.ts e2e/announcements.spec.ts` | 退出码 `0`（13/13，含新增双设备丢响应防重放复现用例） |
| `npm run e2e -- --config playwright.auth-session-completion.config.ts` | 退出码 `0`（2/2） |

## 未执行项与后续建议

- 未执行 `playwright.m3-identity-security-hardening.config.ts`（需独立库 `monexus_m3_ish_test`）与 `playwright.notification-realtime.config.ts`（需独立库 `monexus_test_notification_realtime`）；合并前由 CI `run-e2e` 完整门禁补齐。
- 运维配套（`nginx.conf` 动态 resolver、发版静态资源过渡期与平滑排空）不在本应用 PR 范围内，待 Owner 单独授权后推进。
