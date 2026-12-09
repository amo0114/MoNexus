# Proposal

## Why

MoNexus 前端在路由懒加载占位上已有较强基础（`web-route-loading` 规格与 `RouteFallback`），但在路由归属、失败语义、冷启动体验与异常恢复上仍存在明显断层：未登录访客访问不存在的路径会被全局 `/*` 守卫强跳 `/login` 而非展示 404；`/merchant/*` 吞掉了非法商家子路径；商品详情、商城、商家订单详情与充值结果页在网络失败或服务端异常时会误跳首页或误报“暂无数据 / 订单不存在”；首屏冷启动在入口脚本加载完成前完全白屏；`RoleGuard` 与根级 `AppErrorBoundary` 视觉与恢复出口不足，且单页崩溃会连带导航栏挂掉。建立一套分层清晰、覆盖冷启动到异常恢复的完整加载态与兜底界面体系，能消除误导用户的错误提示并显著提升弱网与异常场景下的可用性。

## What Changes

- **路由分层与 404 语义修复**：重构 `src/App.tsx` 路由树，将 `Layout` 外壳与 `RequireAuth` 解耦，使未知路径无论是否登录均展示专属 `NotFoundPage`；显式收敛 `/merchant` 合法子路由，不再用宽松 `/merchant/*` 吞掉未知路径；`Layout`、`BottomTabBar` 与 `RouteFallback` 统一使用精确路由模式匹配替代宽泛前缀判断。
- **受保护路由安全回跳**：在保留现有商品 `?returnTo=` 契约（并核查 `xboardAccountLinkId` 参数兼容）的基础上，为受保护路由未登录跳 `/login` 增加受控 `location.state.returnTo` 白名单回跳；为 `/merchant-support/join` 邀请链接引入一次性内存交接，避免将邀请 `token` 暴露进登录 URL。
- **统一状态页原语与权限门禁**：新增 `StatusPage`、`NotFoundPage`、`ForbiddenPage`，统一 `RoleGuard` 与 `AdminAccessGate` 的加载、失败重试与无权限拒绝页面，按角色/商家状态提供明确 CTA 出口并消除硬编码灰阶颜色。
- **修正误导性错误分支与全站页面加载态补齐**：显式区分 `loading / success(empty|data) / not_found / forbidden / error`，修复商品详情（登录后 404 与请求失败）、商城、商家订单详情、充值结果与充值历史把请求异常误显示为空态或“订单不存在”的问题；补齐客服、个人中心、充值、工单、商家后台与法务页的骨架屏、重试与快照保留。
- **首屏冷启动 Boot Loader**：在 `index.html` 与 `public/theme-boot.js`、`public/boot-loader.css` 中实现符合严格 CSP（无 inline script）与四套主题（`ink / dark / soft / light`）的静态启动占位，带约 180 ms 延迟显现防快网闪烁、超时提示、入口失败恢复及 React 首次提交后平滑卸载。
- **分层 ErrorBoundary 与精准 Chunk 恢复**：在 `Layout` 内容区增加路由级 `RouteErrorBoundary`（切换路由/身份自动重置，保留导航壳并提供“重试此页面 / 返回商城”），升级根级 `AppErrorBoundary` 增加静态首页链接；升级 `chunkRecovery.ts` 区分离线、资源加载失败与模块求值异常，跨重载防止慢网循环刷新。
- **规格冲突裁定（Owner 已确认）**：确认以现行 `web-route-loading` 规格的访客商品 404 防枚举契约（统一展示“登录后查看商品”，不区分不存在与仅会员可见）为准，替代旧文档 `docs/specs/product-commerce-v2/spec.md` §6.2 中区分 `403 PRODUCT_LOGIN_REQUIRED` 与 404 的旧表述。

## Out of scope

- **不修改 `nginx.conf`、Docker 或部署配置**：本次实现前端 SPA 路由级 404，不在 nginx 层新增针对前端未知路径的真实 HTTP 404 状态码映射（如需 SEO/爬虫级 HTTP 404，另案提交部署配置变更供 Owner 审批）。
- **不新增或改造后端 API 契约**：所有 404 / 403 / 5xx 判断与权限能力拉取沿用现有后端接口与错误码；不改变邮箱验证页跨邮件链接的回跳契约。
- **不引入新的第三方 UI、路由或全局状态库**：沿用现有 React 18、React Router、Zustand、Lucide、Tailwind CSS 与主题 token 体系。
- **不改变既有商品详情页首帧外壳水平几何契约**：严格保留 `src/styles/85-product-shell.css` 在 390px–1920px 各断点的最终几何与零跳变要求。

## Capabilities

### New Capabilities

- `web-fallback-and-recovery`: 规定 MoNexus 前端路由级与资源级 404、权限与账号/商家状态门禁、数据请求错误与空态语义隔离、分层错误边界（根级与路由级）、精准 Chunk 加载恢复及离线提示的行为契约。

### Modified Capabilities

- `web-route-loading`: 补充首屏冷启动 Boot Loader、受保护路由安全回跳、骨架屏防闪烁与组合骨架单一可访问播报、以及扩展路由与页面级加载占位的要求；明确访客商品 404 防枚举与已登录商品 404/失败重试的边界。

## AGENTS.md hard constraints touched

- **授权防枚举（不拥有的资源返回 404 而非 403）**：前端严格维持访客商品 404 统一引导登录、不泄露会员可见商品存在性；订单/工单/评价等资源越权或不存在响应按资源 404 处理。
- **资金与交易（充值结果、下单回跳与失败分支）**：修改充值结果页与充值历史错误处理时，不得破坏既有交易幂等键（`Idempotency-Key`）、支付结果未知态查询/恢复入口与拒绝/未知/重放三分支；商品回跳核查 `xboardAccountLinkId` 时继续遵守归属校验与二次确认。
- **前端样式约束**：新增或改造状态页、骨架屏与主题适配一律使用现有 CSS 变量或 `color-mix()`，严禁 Tailwind `bg-[var(--x)]/8` 写法，遵守 `src/styles/tailwindVarOpacity.test.ts` 守卫。
- **安全与凭据保护**：`/merchant-support/join` 邀请 `token` 绝不写入登录 URL、错误上报或持久化存储；Sentry 错误上报对重置/验证/申诉/邀请路径保持脱敏。
- 未触及后端数据库锁顺序、业务时间、迁移、钱包写入或后台定时任务。

## Impact

- **前端入口与静态资源**：`index.html`、`public/theme-boot.js`、新增 `public/boot-loader.css`、`src/main.tsx`。
- **路由、布局与通用 UI 原语**：`src/App.tsx`、`src/components/Layout.tsx`、`src/components/BottomTabBar.tsx`、`src/components/RoleGuard.tsx`、`src/components/admin/AdminAccessGate.tsx`、`src/components/AppErrorBoundary.tsx`、新增 `RouteErrorBoundary`、`StatusPage`、`NotFoundPage`、`ForbiddenPage`、`src/components/ui/RouteFallback.tsx`、`Skeleton.tsx`、`ErrorState.tsx`、`src/lib/chunkRecovery.ts`、`src/utils/returnTo.ts` 等。
- **业务页面**：`ProductDetailPage`、`StorePage`、`ShopPage`、`OrdersPage`、`NotificationsPage`、`LeaderboardPage`、`ProfilePage`、`Recharge*`、`Support*`、`MerchantSupport*`、`MerchantDashboardPage`、`Merchant*`、`AdminPage`、`LegalDocumentPage`、`VerifyEmailPage`、`BanAppealPage`。
- **测试**：扩展 `src/App.navigation.test.tsx`、`src/utils/returnTo.test.ts`、`src/lib/chunkRecovery.test.ts` 及各页面组件单测；按 `docs/testing-policy.md` 在关键认证/导航/构建冒烟上补充针对性 E2E（PR 创建时带 `run-e2e` 标签）。
