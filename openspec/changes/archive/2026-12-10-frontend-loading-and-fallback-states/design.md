# Design

## Context

当前状态、问题证据与变更动机见 [proposal.md](./proposal.md)。本设计在既有前端架构（React 18、React Router v6 `BrowserRouter`、Zustand、Tailwind CSS、Vite 代码分包、`theme-boot.js` 四主题预加载与 `nginx.conf` 严格 CSP）上落地，严格遵守 `openspec/specs/web-route-loading/spec.md` 已生效的路由加载与商品外壳几何契约（`src/styles/85-product-shell.css`）及 `AGENTS.md` 硬约束。

## Goals / Non-Goals

**Goals:**
- 建立清晰的前端状态分层与原语边界（Cold Boot / RouteFallback / Page Skeleton / `EmptyState` / `ErrorState` / `StatusPage` / `RouteErrorBoundary` / `AppErrorBoundary`）。
- 彻底修复路由 404 归属错位（访客跳登录、`/merchant/*` 吞非法路径、外壳前缀误判）与页面失败分类错误（把网络/5xx 误显示为空态或“订单不存在”）。
- 在不违反严格 CSP（无 inline `<script>`）的前提下消除冷启动白屏，兼容 `ink / dark / soft / light` 四套主题与 `prefers-reduced-motion`。
- 实现受保护路由的受控登录回跳与邀请链接凭据内存隔离，同时保证权限读取与交易结果页的并发与幂等安全。

**Non-Goals:**
- 不改写 `nginx.conf` 的 SPA fallback 以返回真实 HTTP 404 状态码。
- 不改变后端接口错误码、权限模型或充值/下单的后端状态机。
- 不替换 `BrowserRouter` 为 Data Router（避免大规模重构与潜在回归），保持现有懒加载路由模式。

## Decisions

### 1. 路由树与外壳匹配重构（单树解耦）
- **决策**：在 `src/App.tsx` 中保持单一 `<Routes>`，将 `SessionLayout` 拆为两层：
  1. `OptionalSessionShell`（包裹 `Layout`、`/me` 会话校对与 `RouteErrorBoundary` + `Suspense`），负责挂载所有需要商城外壳的公开页、受保护页以及兜底 `*`（`<NotFoundPage />`）；
  2. `RequireAuth` 包装组件，仅包裹明确声明的受保护路由（`/profile`、`/recharge`、`/orders`、`/notifications`、`/support*`、`/leaderboard`、`/merchant-support*`、`/merchant/*` 显式路由、`/admin*` 显式路由）。
- **商家子路由显式化**：移除 `<Route path="/merchant/*" ... />`，显式挂载：
  - `/merchant`
  - `/merchant/orders`
  - `/merchant/orders/:orderId`（组件内校验正整数 ID，非法 ID 直接呈现资源 404 并跳过请求）
  - `/merchant/category-applications`
  保留 `MerchantDashboardPage` 原有的 `merchantTab` location state 与库存记录/可用性深链。
- **精确路径模式匹配**：新建 `src/utils/routeMatch.ts`（基于 React Router `matchPath`）供 `Layout.tsx`、`BottomTabBar.tsx`、`RouteFallback.tsx` 共用，移除 `pathname.startsWith('/admin')` 等前缀误判。
- **备选方案与取舍**：曾考虑引入 `createBrowserRouter` + `errorElement`，但改动面过大且需重构全部 `App.navigation.test.tsx` 与历史写入断言；保留 `<BrowserRouter>` + 显式分层风险最低、与现有 `useTransitions={false}` 契约完全兼容。

### 2. 登录回跳双通道与凭据安全隔离
- **决策**：
  - **通道 A（商品页公开 URL 参数）**：保留 `parseSafeProductReturnTo`，支持 `/login?returnTo=/product/...`，并审计 `xboardAccountLinkId` 合法正整数参数白名单（后端与购买页既有归属校验和二次确认继续生效）。
  - **通道 B（受保护路由内存 state 回跳）**：`RequireAuth` 跳转 `/login` 时仅对已匹配的白名单受保护路由构建 `location.state.returnTo`（白名单过滤合法查询参数，如 `tab`、`focus`、`focusReview`；限制总长度、拒绝协议/双斜杠/控制字符/重复参数/hash）。登录提交点（密码登录、MFA 二步验证、注册完成）统一消费并 `navigate(target, { replace: true })`。
  - **通道 C（邀请凭据隔离）**：`/merchant-support/join` 在未登录拦截前，将一次性 `token` 存入模块级内存槽（绑定短暂有效期与单次消费标记），不写入 `/login` URL 或 `localStorage`。登录后回到 `/merchant-support/join` 仍由用户显式点击“接受邀请”；若期间整页刷新导致内存丢失，则给出“请重新打开邀请链接”提示。
- **备选方案与取舍**：不把所有受保护路由的完整 `pathname + search` 塞进 `?returnTo=`，防止开放重定向扩大与把敏感 query（如邀请 `token`）泄露进浏览器历史、Referer 或监控日志。

### 3. 统一展示原语：`StatusPage`、`NotFoundPage`、`ForbiddenPage`
- **决策**：
  - 新增 `src/components/ui/StatusPage.tsx`：轻量纯展示组件（不依赖 Router 上下文，确保根级 `AppErrorBoundary` 也能复用），支持 `presentation: 'page' | 'section'`、`codeLabel`、`icon`、`tone: 'neutral' | 'warning' | 'danger'`、`title`、`description`、`primaryAction`、`secondaryAction`；全页模式渲染 `h1[tabIndex="-1"]` 并在整页切入时自动聚焦。
  - `NotFoundPage` 与 `ForbiddenPage` 基于 `StatusPage` 构建。`RoleGuard` 与 `AdminAccessGate` 统一使用 `ForbiddenPage` / 中性加载态 / `ErrorState`，清理 `RoleGuard.tsx` 中硬编码的 `text-gray-500`。
  - 保留 `EmptyState`（列表/卡片空数据）与 `ErrorState`（局部可重试失败），为 `ErrorState` 补齐 `retryPending` 态与中性 `testId`。

### 4. 首屏冷启动 Boot Loader（严格 CSP + 4 主题 + 防闪烁）
- **决策**：
  - 在 `index.html` 的 `<div id="root"></div>` 同级添加静态 `<div id="app-boot" ...>` 与 `<noscript>`，样式置于同源静态文件 `public/boot-loader.css`（无需 inline script，且不依赖 inline style）。
  - 复用同步阻塞脚本 `public/theme-boot.js`：在 `localStorage` 读取 `try/catch` 之外注册启动看门狗（监听入口脚本加载 `error` 与 ~12s 慢加载提示），存储异常时明确降级到 `ink` 主题；同步设置 `ThemeProvider.tsx` 的安全存储降级读取。
  - `public/boot-loader.css` 通过四套主题选择器（`[data-theme="ink"]` / `.dark` / `[data-theme="soft"]` / 默认 light）映射与 `10-tokens.css` / `80-themes.css` 一致的背景色与 `ledger-knot` 图标，并用 `animation-delay: 180ms` 延迟显现前景提示（`prefers-reduced-motion: reduce` 下取消动画、延迟直接静态显现）。
  - 在 `src/main.tsx` 中引入幂等 `dismissBootLoader()`：在应用首帧真实 React `useEffect`（以及 `AppErrorBoundary` 的 `componentDidMount`）触发，立刻移除 `role="status"` 与点击拦截，淡出 ~120ms 后移除 DOM 节点。

### 5. 错误边界分层、Chunk 恢复与离线策略
- **决策**：
  - **两层 ErrorBoundary**：
    - 根级 `AppErrorBoundary`（`src/main.tsx`）：兜底 `ThemeProvider` / `BrowserRouter` / `Layout` 外部异常，动作提供「刷新页面」和静态 `<a href="/">返回首页</a>`。
    - 路由级 `RouteErrorBoundary`（`Layout` 内容区内、`Suspense` 外）：以 `location.pathname + ':' + authEpoch` 作为重置信号（路由切换或身份切换自动恢复），区分普通渲染异常（「重试此页面」递增 remount key +「返回商城」）与 Chunk 加载失败（「刷新页面」+「返回商城」）。
  - **错误脱敏**：统一在 `src/lib/errorReporter.ts` 中对 URL、面包屑和 extra 字段脱敏（剥离 `/reset-password/:token`、`verify-email`、`ban-appeal`、`/merchant-support/join` 的凭据查询参数与路径 token）。
  - **精准 Chunk 恢复**（`src/lib/chunkRecovery.ts`）：
    - 解析 `vite:preloadError` 的 `payload`，仅当 `navigator.onLine !== false` 且确认为静态脚本/CSS 资源加载失败时执行单次自动重载；
    - 使用 `sessionStorage` 持久化恢复态（含目标路径与触发标记），直到目标路由模块成功加载后才清除，替代单纯 10 秒时间窗（防止慢网下 >10s 重复刷新）；
    - 模块求值异常（非资源下载失败）、离线状态或 `sessionStorage` 不可用时不自动重载，交由 `RouteErrorBoundary` 呈现对应恢复操作。

### 6. 权限与交易页面的状态迁移、并发、幂等与失败恢复
- **权限能力读取（`adminCapabilities` & `RoleGuard`）**：
  - 状态机：`idle → loading → ready(allowed | denied) | error`。
  - 并发防乱序：在 `src/stores/adminCapabilities.ts` 强制重试/刷新时引入单调递增 `requestSeq`（与既有 `identity` 校验共同生效），防止同身份并发重试响应乱序覆盖最新权限。
  - 失败恢复：读取失败进入 `error` 并展示 `ErrorState` 重试，绝不降级假设超级管理员，也不误判为 403 永久无权限。
- **充值结果与充值历史（`RechargeResult` / `RechargeHistory` / `RechargeCheckout`）**：
  - 状态机：`loading → ready(pending | paid | credited | failed | closed | expired) | not_found(404) | error(network/5xx)`。
  - 并发与快照保护：已有订单快照时，后台轮询或手动刷新失败不清空快照，仅在原状态旁展示“最近刷新失败，可重试”与最后更新时间；首次查询遇非 404 错误进入 `error`（提示重新查询），仅明确收到后端 404 时显示“订单不存在”。
  - 幂等与回滚安全：不改动既有下单/充值 `Idempotency-Key` 生成与复用逻辑；支付结果未知态保留原单号查询与恢复支付入口，不诱导用户重复下单；若补全动作失败，沿用既有拒绝/未知/重放三分支提示。
- **商品详情与商家订单（`ProductDetailPage` / `MerchantDashboardPage`）**：
  - 使用既有 `latestRequestCoordinator` / `ownsVisit()` 按 `(resourceId, authEpoch, sessionId)` 隔离请求，切换商品/订单/身份时静默丢弃旧响应。
  - `ProductDetailPage`：`404`（访客→统一“登录后查看商品”；已登录→资源 404 状态页）与非 `404` 错误（`ErrorState` 就地重试）严格分离，不再静默 `navigate('/')`。
  - `MerchantDashboardPage` 订单详情：请求失败保留错误态与重试按钮，仅明确 `403/404` 时显示“订单不存在或已无权查看”。

### 7. 可访问性与反重复播报
- 单一播报：`Skeleton.tsx` 中 `TableSkeleton`、`StatCardSkeleton`、`OrderCardSkeletonGrid` 在被外层已有 `role="status"` 容器包裹时传入 `decorative={true}`，外层统一播报一次。
- 骨架与真实布局一致：`RouteFallback` 补齐 `/profile`、`/support/:ticketNo`、`/merchant-support`、`/merchant-support/join`、`/leaderboard`、`/recharge` 等路由映射，商家导航骨架断点对齐实际 `lg` 侧栏断点，继续遵守 `85-product-shell.css` 首帧宽度契约。

## Risks / Trade-offs

- **[Risk] 重构 `App.tsx` 路由树破坏既有认证跳转、登出历史计数或受保护模块懒加载契约** → **Mitigation**：严格以 `src/App.navigation.test.tsx` 与 `openspec/specs/web-route-loading/spec.md` 为回归基线，保持 `/me` 校对与 `loadRegistry` 唯一所有者，补充访客/登录 404、受保护路由不预加载 chunk、退出仅写一次 `/login` 的单测。
- **[Risk] `index.html` 静态启动层与四套主题色值漂移或触发 CSP 拦截** → **Mitigation**：纯外链 `boot-loader.css` + `theme-boot.js`（无 inline `<script>`），新增主题色值与品牌素材映射契约测试，在生产构建与 `nginx` 配置检查下验证。
- **[Risk] `vite:preloadError` 自动刷新在异常部署下误判或死循环** → **Mitigation**：仅对明确在线且资源下载失败放行一次自动重载，跨重载保留恢复标记直至模块成功挂载，并用单测与真实浏览器失联/缺失 chunk 用例验证。
- **[Risk] 页面改造范围较广导致单个 PR 过大、审查困难** → **Mitigation**：按 P0（路由/404/回跳/误导性错误分类）→ P1（冷启动/ErrorBoundary/Chunk 恢复/骨架对齐）→ P2（业务页面逐域补齐）分阶段提交与验收，每阶段可独立验证与回滚。

## Migration Plan

纯前端渐进式发布，无数据库迁移、无后端停机依赖：
1. **P0 先行合入**：修正路由 404、受保护回跳、权限门禁与高误导性错误分支（商品、商家订单、充值结果），跑通单测与认证/导航回归。
2. **P1 随后合入**：上线冷启动 Boot Loader、双层 ErrorBoundary、精准 Chunk 恢复与 `RouteFallback` 对齐，进行生产构建多断点与四主题浏览器验证。
3. **P2 按域收尾**：逐域补齐商城、店铺、订单、通知、榜单、个人中心、充值历史、工单、商家客服、商家后台、管理员后台与法务页的局部恢复与骨架一致性。
- **回滚策略**：任一阶段均可直接回退对应前端提交并重新构建，无持久化数据格式兼容性问题（`sessionStorage` 恢复标记仅在客户端临时生效）。
