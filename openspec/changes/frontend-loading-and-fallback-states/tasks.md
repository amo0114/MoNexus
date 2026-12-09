# Tasks

## 1. P0 · 统一状态页原语、路由 404 与权限门禁

- [ ] 1.1 新增 `StatusPage`、`NotFoundPage`、`ForbiddenPage` 及精确路由匹配工具 `src/utils/routeMatch.ts`，使用主题 token 与 `color-mix()`（无硬编码灰阶与 Tailwind `var()` 透明度后缀），并补充组件单测验证四套主题类名、主/次 CTA、44px 移动触控目标、文档标题与 `h1[tabIndex="-1"]` 聚焦（验证：`npm test -- src/components/ui/StatusPage.test.tsx src/styles/tailwindVarOpacity.test.ts`）
- [ ] 1.2 重构 `src/App.tsx`、`src/components/Layout.tsx` 与 `src/components/BottomTabBar.tsx`：将 `Layout` 与 `RequireAuth` 解耦使访客和登录用户访问未知路径均进 `NotFoundPage`；显式声明 `/merchant`、`/merchant/orders`、`/merchant/orders/:orderId`、`/merchant/category-applications` 并移除宽松 `/merchant/*`；改用 `matchPath` 消除 `/administrator`、`/product/42/extra` 外壳与底栏误判；扩展 `src/App.navigation.test.tsx` 覆盖访客/登录 404、商家未知子路径 404、受保护路由未授权时不加载 chunk 与登出单次 `/login` 历史写入（验证：`npm test -- src/App.navigation.test.tsx`）
- [ ] 1.3 统一 `src/components/RoleGuard.tsx`、`src/components/admin/AdminAccessGate.tsx` 与 `src/stores/adminCapabilities.ts`：权限读取失败走 `ErrorState` 重试、拒绝走 `ForbiddenPage` 并提供角色/商家状态对应 CTA，并在 `adminCapabilities` 重试路径增加请求序号防并发倒序覆盖；补充对应组件与 store 单测（验证：`npm test -- src/stores/adminCapabilities.test.tsx src/components/RoleGuard.test.tsx`）

## 2. P0 · 安全登录回跳与高误导性错误语义修复

- [ ] 2.1 扩展 `src/utils/returnTo.ts`、`src/pages/LoginPage.tsx` 与 `src/pages/MerchantSupportJoinPage.tsx`：支持受保护路由白名单 `location.state.returnTo`（登录后 `replace` 回跳，涵盖常规登录/MFA/注册提交点），核查商品回跳 `xboardAccountLinkId` 白名单兼容，并将 `/merchant-support/join` 邀请 `token` 改为一次性内存交接（不写入登录 URL）；补充单测覆盖合法深链、畸形/外站地址拒绝、邀请凭据隔离与刷新降级提示（验证：`npm test -- src/utils/returnTo.test.ts src/pages/LoginPage.test.tsx`）
- [ ] 2.2 修复商品详情、商家订单详情与充值结果页的错误语义分类：在 `src/pages/ProductDetailPage.tsx` 区分访客 404（继续统一“登录后查看商品”）、已登录 404（留页资源不可用 + 返回商城）与非 404 请求错误（就地 `ErrorState` 重试）；在 `src/pages/MerchantDashboardPage.tsx` 订单详情与 `src/pages/recharge/RechargeResult.tsx` 严格区分真实 404 与 5xx/网络失败，保留既有快照、查询恢复入口与幂等键契约；补充三页单测覆盖 404、5xx/断网重试与旧响应丢弃（验证：`npm test -- src/pages/ProductDetailPage.test.tsx src/pages/MerchantDashboardPage.test.tsx src/pages/RechargePage.test.tsx`）

## 3. P1 · 首屏冷启动 Boot Loader、双层错误边界与 Chunk 恢复

- [ ] 3.1 在 `index.html`、`public/theme-boot.js`、`public/boot-loader.css`、`src/lib/ThemeProvider.tsx` 与 `src/main.tsx` 实现严格 CSP 兼容（无 inline `<script>`）的四主题静态启动占位：180ms 延迟显现防快网闪烁、约 12s 慢加载提示、入口脚本失败切换恢复 UI、`<noscript>` 提示、React 首次真实 commit 后幂等平滑卸载，以及 `localStorage` 不可用降级 `ink`；补充主题映射与卸载逻辑单测（验证：`npm test -- src/lib/bootLoader.test.ts` 与 `npm run build`）
- [ ] 3.2 升级 `src/components/AppErrorBoundary.tsx`（增加静态 `<a href="/">` 出口）并新增 `RouteErrorBoundary` 包裹 `Layout` 内 `Suspense`（路由/身份切换自动 reset，保留导航壳并提供“重试此页面 / 返回商城”），同时完善 `src/lib/errorReporter.ts` 对重置/验证/申诉/邀请路径凭据的脱敏；补充两层边界与脱敏单测（验证：`npm test -- src/components/AppErrorBoundary.test.tsx src/lib/errorReporter.test.ts`）
- [ ] 3.3 升级 `src/lib/chunkRecovery.ts` 并补充轻量离线提示钩子：区分网络离线、确认资源缺失与模块求值异常，仅在线且资源缺失时执行一次跨重载持久化的自动刷新（目标模块加载成功后清理标记），二次失败或离线走用户手动恢复，联网后仅触发幂等读；更新并扩展 `src/lib/chunkRecovery.test.ts`（验证：`npm test -- src/lib/chunkRecovery.test.ts`）
- [ ] 3.4 补齐 `src/components/ui/RouteFallback.tsx`、`src/components/ui/Skeleton.tsx` 与 `src/components/ui/ErrorState.tsx`：补全 `/profile`、`/support/:ticketNo`、`/merchant-support`、`/leaderboard`、`/recharge` 等路由占位与商家 `lg` 侧栏断点对齐，确保组合骨架使用 `decorative` 模式仅由外层播报一次 `role="status"`，补充 reduced-motion 静态样式及单测（验证：`npm test -- src/components/ui/RouteFallback.test.tsx`）

## 4. P2 · 业务页面加载态、错误重试与快照保留补齐

- [ ] 4.1 补齐商城、店铺、订单、通知与榜单页面（`StorePage.tsx`、`ShopPage.tsx`、`OrdersPage.tsx`、`NotificationsPage.tsx`、`LeaderboardPage.tsx`）：商城首屏失败改为列表区 `ErrorState` 重试、追加失败尾部就地重试并保留已加载列表；店铺对齐 360/768/1280 路由与数据骨架并区分店铺不可用/零商品/搜索无结果；订单、通知与榜单补齐筛选/头部骨架与后台刷新快照保留；更新各页组件单测（验证：`npm test -- src/pages/StorePage.test.tsx src/pages/ShopPage.test.tsx src/pages/OrdersPage.test.tsx src/pages/NotificationsPage.test.tsx src/pages/LeaderboardPage.test.tsx`）
- [ ] 4.2 补齐个人中心、充值历史与平台/商家客服页面（`ProfilePage.tsx`、`RechargeCheckout.tsx`、`RechargeHistory.tsx`、`SupportPage.tsx`、`SupportTicketPage.tsx`、`MerchantSupportPage.tsx`）：个人中心按分区独立重试；充值配置与历史失败提供重试而非误报空态；替换 `MerchantSupportPage` 裸 Spinner 与团队成员列表报错后持续转圈问题，补齐工单详情骨架与按工单/会话归属防竞态；补充对应组件单测（验证：`npm test -- src/pages/ProfilePage.test.tsx src/pages/RechargePage.test.tsx src/pages/SupportTicketPage.test.tsx src/pages/MerchantSupportPage.test.tsx`）
- [ ] 4.3 补齐商家后台子页、管理后台局部懒加载与法务/独立页（`MerchantShell.tsx`、`Dashboard.tsx`、`WorkbenchPage.tsx`、`MerchantReviewsPage.tsx`、`ProductEditPage.tsx`、`ProductCreateWizard.tsx`、`MerchantPromotionPage.tsx`、`AdminPage.tsx`、`Layout.tsx` 签到弹窗、`LegalDocumentPage.tsx`、`VerifyEmailPage.tsx`、`BanAppealPage.tsx`）：消除 `Suspense fallback={null}` 与整区裸 Spinner，法务页按 slug 隔离文档状态防切换串文，验证/申诉页补齐可访问状态标签；补充组件单测（验证：`npm test -- src/pages/merchant/WorkbenchPage.test.tsx src/pages/merchant/MerchantReviewsPage.test.tsx src/pages/merchant/ProductEditPage.test.tsx src/pages/merchant/ProductCreateWizard.test.tsx`）

## 5. 集成验证与回归检查

- [ ] 5.1 运行前端完整单元测试、架构/样式守卫与生产构建（测试层：Vitest 组件/单元测试 + TypeScript/Vite 构建）：执行 `npm test && npm run check:architecture && npm run build`，确认全部退出码为 0 且无新增告警
- [ ] 5.2 运行针对性浏览器 E2E 与生产静态冒烟验证（测试层：Playwright E2E，参照 `docs/testing-policy.md`，因触及认证/导航关键旅程，创建 PR 时带 `run-e2e` 标签）：验证受保护路由登录回跳、访客/登录 404、法务五页直达、冷启动快/慢网与四主题及 `reduced-motion`、商品详情 390–1920px 多断点首帧几何不变（命令：`DATABASE_URL="$TEST_DATABASE_URL" npm run verify:quick` 及对应 E2E 用例；涉及静态入口时执行 `npm run check:nginx` 如脚本存在）
- [ ] 5.3 更新 `openspec/changes/frontend-loading-and-fallback-states/handoff.md` 记录各阶段提交 SHA、实际验证命令与退出码，准备独立审查

## Workflow follow-up

- 待 PR 通过独立审查与 `CI OK` 并合入 `develop` 后，执行 `openspec archive frontend-loading-and-fallback-states` 将规格变更同步至 `openspec/specs/`。
- 归档时在 `docs/specs/INDEX.md` 去向登记中注明 `docs/specs/product-commerce-v2/spec.md` §6.2 访客商品 404 条款已由 `openspec/specs/web-route-loading/spec.md` 取代。
