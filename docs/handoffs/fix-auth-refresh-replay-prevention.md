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

## 独立审查第一轮修复（针对 `886affa4` 的 7 P1 + 5 P2 + 测试断言加固）

1. **损坏持久化严格 fail-closed（P1-1）**：`pendingAuthRefresh.ts` 仅把 `rawValue === null` 视为空，空字符串 `''` 判定为 `corrupted`；`authRefresh.ts` 的 `readPersistedAuthSnapshot()` 区分 `empty` / `valid` / `corrupted` / `unavailable`，共享身份存储损坏或不可读时拒绝自动轮换并抛出 `AuthRefreshUncertainError`。
2. **畸形 200 响应有效期校验（P1-2）**：`authRefresh.ts` 提交前强制校验有效有限 `expiresAt` 与 `hasUnexpiredAccessToken(nextAccessToken)`，缺失 `exp`、非法 `exp`、已过期或会话不匹配的 200 均保留 `uncertain` 阻断后续 POST。
3. **身份替换清理的尝试级 CAS（P1-3）**：`pendingAuthRefresh.ts` 新增 `capturePendingAuthRefreshForReplacement()`，移除 IndexedDB `getAll()` 全表扫描清理，改为只按捕获的 `{ userId, sessionId, attemptId }` 或已替换旧会话键（结合 `startedAt <= replacementStartedAt` 与当前 `monexus-auth` 身份复核）定向清理；损坏标记仅允许在 `authStore.login()` 完成持久化回读验证后带 `verifiedPersistedReplacement: true` 清理。
4. **无 Web Locks 同会话完成刷新复用统一（P1-4）**：`authRefresh.ts` 与 `sessionStorageSync.ts` 统一规则，无 Web Locks 时只要持久化 `monexus-auth` 包含可验证的 `lastCompletedRefreshAttemptId` 与同会话有效新凭证，迟到 401 直接复用而不误登出且不消费 Refresh Cookie。
5. **旧标签资料写入禁止复活已登出身份（P1-5）**：`authStore.ts` 的 `mergePreservingNewerRefreshToken` 对 `isProfileOnlyPersistence`（`setUser`/`updatePoints`）要求持久化身份存在、可解析且与当前身份匹配，缺失/已登出/损坏/读取异常一律跳过写入。
6. **登录持久化回读确认与失败回滚（P1-6）**：`authStore.ts` 的 `login()` 显式检测 `localStorage.setItem` 成功并回读校验 `monexus-auth`；持久化失败时回滚内存登录态、保留 `pendingAuthSessionCommit` 与旧刷新保护并返回 `false`；移除 `auth.ts` 中冗余盲清，并在 `LoginPage.tsx` 给出可恢复错误提示。
7. **双设备 E2E 隔离转发与真故障前提验证（P1-7）**：`e2e/auth-session.spec.ts` 改用独立 `playwrightRequest.newContext()` 携带设备 A Cookie 转发至真实后端旋转 `R0 -> R1` 并中断浏览器响应，通过 Cookie SHA-256 哈希证明故障前后设备 A 仍持有旧 Cookie `R0`、持续监控设备 A 请求次数直至设备 B 完成真刷新、并点击实际横幅“重新登录”按钮完成恢复与旧标记清理验证。
8. **5 项 P2 与测试断言加固**：
   - IndexedDB 打开/事务增加有限超时（`INDEXEDDB_OPERATION_TIMEOUT_MS = 3000ms`）、迟到 `onsuccess` 关闭泄漏句柄、Web Locks 路径对账跳过不必要的 IndexedDB 阻塞（P2-1）；
   - `NotificationRealtimeBridge` / `notificationStream` 拆分页面可见状态与重连状态，429 后解除 `paused` 便于后续 REST 刷新自动恢复连接（P2-2）；
   - 无 Web Locks 并发认领保留他签 `pending` 态，新增 `AUTH_REFRESH_RECOVERED_EVENT` 与 `blockedByRefreshUncertain`（区别于终局 403），他签完成同一 `attemptId` 后自动收起横幅并恢复通知流（P2-3）；
   - `chunkRecovery.ts` 超时仅标记本标签 `getActiveLocalRefreshAttempt()`，不误标他签或 `session` 等待，并将超时反馈接通至 `RouteErrorBoundary` / `AppErrorBoundary`（P2-4）；
   - `AuthRefreshUncertainBanner` 绑定 `returnToUserId`，`LoginPage` 仅在同账号登录成功时回跳受保护地址，换号回到 `/`（P2-5）；
   - `authStore.test.ts` 构造明确不同的 JWT 载荷并先断言 `tokenA0 !== tokenA1`。

## 独立审查第二轮修复（针对 `af995694` 的 4 P1 + 3 P2）

1. **身份替换严格尝试级 CAS 清理（F1 / P1）**：`src/auth/pendingAuthRefresh.ts` 与 `src/stores/authStore.ts` 移除空捕获清理分支与基于时间戳的 IndexedDB 兜底删除；仅在持有替换前精确捕获的 `{ userId, sessionId, attemptId }` 三元组且 `monexus-auth` 仍属于新身份时清理旧标记。补充 A→B→C 空捕获及同毫秒不同尝试回归测试，断言 `localStorage` 与 `IndexedDB` 均保留新会话认领。
2. **无 Web Locks 异步 IndexedDB 对账/认领后重新核验权威状态（F2 / P1）**：`src/auth/pendingAuthRefresh.ts` 为 `claimPendingAuthRefresh` / `claimInIndexedDb` 增加同步 `beforeCommitMirror` 守卫（在写入 IndexedDB 前与写入单一共享 `localStorage` 镜像前均复核），`src/api/authRefresh.ts` 抽出 `inspectAuthoritativeStateBeforePost` 在对账后、认领前、落盘镜像前复核当前会话、pending session commit、重载阻断、持久化身份与同会话新凭证——若他签已完成同会话刷新则释放未发送认领并复用新凭证，若身份已切换则中止且不覆盖新会话 `localStorage` 标记。补充可控延迟 IndexedDB 并发回归测试。
3. **refresh 200 响应独立三段 JWT 结构校验（F3 / P1）**：`src/auth/sessionContext.ts` 新增 `isStructurallyValidJwt()`（校验三段非空、合法 base64url 语法、可解码 JSON 对象头部且拒绝 `alg: "none"`/空 `alg`、合法 JSON 对象载荷），`src/api/authRefresh.ts` 在接受 refresh 200 前强制校验；补充空头、空签名、非 JSON 头、数组头、`alg: "none"`、非法字符签名回归测试，均保留 `uncertain` 且后续 POST 总数保持为 1。
4. **`SESSION_CHANGED` 限定 HTTP 409（F4 / P1）**：`src/api/authRefresh.ts` 收紧 `isServerSessionChangedError()` 必须同时满足 `status === 409` 与 `error.code === 'SESSION_CHANGED'`；补充 503 携带 `SESSION_CHANGED` 时保留登录态、标记 `uncertain` 并阻断重试的回归测试。
5. **通知流 403 终局与刷新不确定互斥及回前台恢复（F5 / P2）**：`src/realtime/notificationStream.ts` 将阻塞原因建模为互斥的 `authBlockReason: 'forbidden' | 'refresh_uncertain' | null`，`markRefreshUncertain({ visible: true })` 绝不覆盖已有 403 终局拦截并在前台场景解除 `paused`，隐藏态收到新凭证时保留 `refresh_uncertain` 与 `pendingReconnectOnResume` 直至真正进入 `enterConnecting()`；`src/components/NotificationRealtimeBridge.tsx` 回前台不确定分支传 `{ visible: true }`。补充隐藏→回前台→他签认领→他签完成及 403→uncertain→新凭证两条组合回归。
6. **自动 `vite:preloadError` 等锁与超时状态共享至错误边界（F6 / P2）**：`src/lib/chunkRecovery.ts` 新增可订阅的 `getSafeReloadStatus()` / `subscribeSafeReloadStatus()`，`installChunkRecovery()` 返回卸载函数并共享自动恢复状态；`RouteErrorBoundary.tsx` 与 `AppErrorBoundary.tsx` 订阅共享状态，在自动预加载恢复等待与超时后无需点击即可即时展示提示与按钮状态。补充真实 `vite:preloadError` 事件驱动组件测试。
7. **重登提示横幅历史完成编号防误消隐与 `attemptId` 透传（F7 / P2）**：`src/App.tsx` 透传 `err.attemptId`；`src/components/AuthRefreshUncertainBanner.tsx` 记录提示触发时的 `baselineCompletedAttemptId`，无 `attemptId` 的提示仅在出现严格更新的完成编号（或切号/退出）时消隐，且禁止空 `attemptId` 覆盖已有精确 `attemptId` 提示。补充已有历史完成编号后的存储异常组件测试。

## 独立审查第三轮修复（针对 `f55d3380` 的 3 P1 + 1 P2，经 Owner 授权第 4 轮收口）

1. **禁止失败认领回写复活 429 已清标记（R3-01 / P1）**：`src/auth/pendingAuthRefresh.ts` 移除 `!idbOutcome.claimed` 分支中将旧事务快照 `idbOutcome.existing` 回写到 `localStorage` 的逻辑（IndexedDB 本身维持无 Web Locks 跨标签权威屏障）；新增 `clearPendingAuthRefreshIfOwnedAsync` 在 HTTP 429、明确 400/401/409 拒绝及刷新成功路径上等待 IndexedDB 精确清理完成。
2. **IndexedDB 写入与本地镜像前双重同步校验 pending 存储完整性（R3-02 / P1）**：`src/auth/pendingAuthRefresh.ts` 新增 `checkPendingStorageIntegrityForClaim()`，在 `claimInIndexedDb` 执行 `store.put` 前与 `claimPendingAuthRefresh` 写入 `localStorage` 镜像前均同步复核 pending 键状态；若等待期间出现 `corrupted`（含空串）或 `unavailable`，立即拒绝、保留损坏态不覆盖并精确释放尚未发送的 IDB 认领；`src/api/authRefresh.ts` 对 `corrupted`/`storage_unavailable` 保持 fail-closed。
3. **F2/R3-01/R3-02 真实异步窗口可控闸门测试（R3-03 / P1）**：`src/api/authRefresh.test.ts` 改用显式 `waitForOpenEntered()`、`waitForPutEntered()` 与 `waitForLosingGetEntered()` 闸门并断言 `openCount === 1` / `putCount === 1` 后再修改共享状态，分别覆盖 `open()` 与 `post-put pre-oncomplete` 两个暂停点的同会话刷新复用、跨身份切换不覆盖他签标记、存储损坏零 POST，以及 429 迟到失败认领不复活标记场景。
4. **他签 429 清理及后续成功刷新自动消隐旧横幅（R3-04 / P2）**：`src/auth/pendingAuthRefresh.ts` 新增 `AUTH_REFRESH_RELEASED_EVENT` / `notifyAuthRefreshReleased`；`src/auth/sessionStorageSync.ts` 新增 `broadcastAuthRefreshReleased` 并在 `PENDING_AUTH_REFRESH_KEY` 由 `pending` 正常清空的 `storage` 事件中派发；`src/api/authRefresh.ts` 在 429 清理后发出释放通知；`src/components/AuthRefreshUncertainBanner.tsx` 在匹配 `attemptId` 的释放通知或 `lastCompletedRefreshAttemptId` 推进至严格更新编号且无阻塞 pending/corrupted/unavailable 标记时自动消隐，同时保持 `onRecovered` 对无关恢复事件的严格过滤与 F7 历史完成编号保护。

## 独立审查第四轮修复（针对 `f65814f1` 的 3 项 P2，经 Owner 授权第 5 轮全清零收口）

1. **横幅释放与标记清理乱序彻底收敛（R4-01）**：`src/auth/pendingAuthRefresh.ts` 维护有界内存 `observedReleasedAttempts`（在 `notifyAuthRefreshReleased` 记录，不新增额外 `localStorage` 键）并在 `clearPendingAuthRefreshIfOwned` 成功清理后派发 `AUTH_REFRESH_STORAGE_CHANGED_EVENT`；`src/components/AuthRefreshUncertainBanner.tsx` 在 `onUncertain` 丢弃已确认释放且无阻塞保护的迟到尝试，并监听 `storage`（`PENDING_AUTH_REFRESH_KEY`）、`AUTH_REFRESH_STORAGE_CHANGED_EVENT`、`AUTH_REFRESH_RELEASED_EVENT`、`AUTH_REFRESH_RECOVERED_EVENT` 刷新 `pendingStorageTick`，使 Y 标记后于 Y 完成编号删除时立即自动消隐，同时保留历史完成编号保护与无关恢复事件过滤。
2. **429 IDB 清理显式状态确认与瞬时失败精确编号恢复（R4-02）**：`src/auth/pendingAuthRefresh.ts` 将 `clearIndexedDbClaimIfOwned` 改为显式返回 `'cleared' | 'not_owned' | 'failed'`，`clearPendingAuthRefreshIfOwnedAsync` 返回 `{ localCleared, idbStatus, confirmedClear }`；`src/api/authRefresh.ts` 仅在 `confirmedClear === true` 时派发与广播释放通知；当明确非轮换拒绝（429/400/401/409）遇到瞬时 IDB 失败时，仅在内存登记精确 `{ userId, sessionId, attemptId }` 三元组（绝不记录超时/5xx 等未知结果），待 IDB 恢复后在下一次原子 `readwrite` 认领中精确替代该死记录。
3. **通知流消费 429 尝试释放信号进入受控退避与可见态 fallback（R4-03）**：`src/realtime/notificationStream.ts` 记录阻塞对应的 `{ identity, attemptId }` 并在 `start()`/`stop()` 生命周期内监听 `AUTH_REFRESH_RELEASED_EVENT` 与 pending 清理事件；当阻塞的竞争尝试确认因 429 释放且无残余保护时，按规格 §7.1 转入 `degraded`（指数退避 + 可见态 fallback，不立即狂刷），同时严格保持真实 HTTP 403 与未确认 `uncertain` 的阻断；`src/components/NotificationRealtimeBridge.tsx` 同步透传 `error.identity` 与 `error.attemptId`。

## 独立审查第五轮修复（针对 `24e7306d` 的 5 项 P2，经 Owner 授权第 6 轮全清零收口）

1. **IDB 优先清理避免失败时触发误判释放（R5-01）**：`src/auth/pendingAuthRefresh.ts` 的 `clearPendingAuthRefreshIfOwnedAsync` 与 `reconcileCompletedPendingAuthRefresh` 改为先确认 IndexedDB 精确清理再移除 `localStorage` 镜像；当明确非轮换拒绝（429/400/401/409）遇到瞬时 IDB 清理失败时，保留 `localStorage` 不产生误导性 `storage` 删除事件，并在内存登记精确三元组等待恢复后原子替换。
2. **替代认领事务提交后再消费恢复资格（R5-02）**：`src/auth/pendingAuthRefresh.ts` 的 `claimInIndexedDb` 不再在 `store.put()` 后提前删除 `confirmedNonRotatedIdbAttempts` 条目，而是随 `tx.oncomplete` 返回 `replacedConfirmedNonRotated`，仅在事务确认提交后消费；若事务回滚/中止/超时或后续本地镜像写入失败且已释放未发送认领，恢复资格保持完整。
3. **`localStorage` 不可读或损坏时严格拒绝 `confirmedClear`（R5-03）**：`src/auth/pendingAuthRefresh.ts` 的 `clearPendingAuthRefreshIfOwnedAsync` 对 `unavailable` 与 `corrupted` 状态一律返回 `confirmedClear: false`，并在移除后复核存储状态，防止读取异常误广播释放。
4. **无 `BroadcastChannel` 连续双 429 保留 X 释放事实（R5-04）**：`src/auth/sessionStorageSync.ts` 在 `PENDING_AUTH_REFRESH_KEY` 发生 `pending` 标记删除或被不同 `attemptId` 替换且当前存储非损坏/非不可读/不再持有旧尝试时，先同步同会话新 Token 再记录旧尝试释放事实；后续尝试 Y 在途或转 `uncertain` 时横幅与 SSE 仍保持阻断，待 Y 也因 429 清理后立即自动解除。
5. **429 释放进 `degraded` 不同步触发 `all.visible` / 隐藏态 REST 刷新（R5-05）**：`src/realtime/notificationStream.ts` 在 `markRefreshUncertain` 早期释放分支与 `onAuthRefreshReleased` 中改调无 `reason` 的 `enterDegraded(0)`（与直接 401→429 语义一致），仅启动指数退避与可见态 fallback；`src/components/NotificationRealtimeBridge.tsx` 的 `onDegraded` 同步增加 `reason === 'refresh_released' || !isDocumentVisible()` 守卫。

## 已执行验证

均在 Node `v22.23.1` / npm `10.9.8`（`node scripts/check-runtime.mjs` 退出码 `0`）下执行：

| 命令 | 结果 |
|---|---|
| `npm run test:architecture` | 退出码 `0`（22/22） |
| `npm run check:architecture` | 退出码 `0` |
| `npm test` | 退出码 `0`（290/290 文件，2444/2444 用例，含 R1–R5 全部回归用例） |
| `npm run build` | 退出码 `0` |
| `git diff --check` | 退出码 `0` |
| `git diff --exit-code develop -- server/ nginx.conf '*Dockerfile*' '*compose*.y*ml' .github/ 'package*.json' scripts/` | 退出码 `0`（零差异） |
| 既有 `e2e/auth-session.spec.ts` / `m3-identity-security-hardening.spec.ts` / `announcements.spec.ts` 与 `playwright.auth-session-completion.config.ts` | 上一提交 `24e7306d` 实跑 13/13 + 2/2 通过；本增量未触及后端或 E2E 夹具，合并前由 CI `run-e2e` 全量复验 |

## 第六轮独立复核结论与 Owner 书面接受的后续项（`8734437a`）

- **第六轮独立复核**（`gpt-6.3-astra`，`high` + `priority`）：**0 P0 / 0 P1 / 4 P2 / 0 P3**，无 D4 重放绕过，受限路径（`server/`、Nginx、Docker/Compose、CI、`package*.json`、`scripts/`）零差异，`R5-03`、`R5-04`（原场景）、`R5-05`（原场景）均已关闭。
- **Owner 于 2026-12-14 依据 `docs/agent-workflow.md` §5 书面接受并登记为后续项**：
  - `[P2] R6-01`（`src/auth/pendingAuthRefresh.ts:727` / `:1038`、`src/auth/sessionStorageSync.ts:343`）：已完成刷新对账或成功清理遇瞬时 IDB 失败时仍删除镜像，若他签正处于 Cookie 变更暂缓同步窗口会把已完成编号误判为非轮换释放并提前进 `degraded`。
  - `[P2] R6-02`（`src/auth/pendingAuthRefresh.ts:889`）：429 + IDB 清理失败 + 替代事务提交后，`localStorage` 读取或写后回读瞬间再抛错的三连故障下恢复后持续 fail-closed 拒绝自动续签（不误踢其他设备，用户需手动重登）。
  - `[P2] R6-03`（`src/auth/pendingAuthRefresh.ts:857`、`src/realtime/notificationStream.ts:180`）：429 + IDB 清理失败 + 替代事务回滚返回 `no_cross_tab_facility`（`attemptId: null`）+ 再遇 429 的四步故障链下，通知流无法匹配释放事件而维持 `auth_blocked`。
  - `[P2] R6-04`（`src/realtime/notificationStream.ts:441`、`src/api/authRefresh.ts:315`）：可见态 SSE 收到 401 后、在等待 Web Locks 或 IDB 打开的短暂窗口内切后台，仍会发出刷新并重连。

## 未执行项与后续建议

- 本提交未重复运行后端 `auth-sessions.test.ts`（`server/` 零差异，此前已验证 22/22）与 Playwright E2E（含 `playwright.m3-identity-security-hardening.config.ts`、`playwright.notification-realtime.config.ts`）；合并前由 CI `run-e2e` 完整门禁补齐。
- 运维配套（`nginx.conf` 动态 resolver、发版静态资源过渡期与平滑排空）不在本应用 PR 范围内，待 Owner 单独授权后推进。
