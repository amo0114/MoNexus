# web-fallback-and-recovery Specification

## Purpose

规定 MoNexus 前端在未知路由 404、资源不可用、权限/状态门禁、数据请求错误与空态隔离、运行时错误边界以及 Chunk 加载失败与离线场景下的兜底界面、恢复出口与可访问性行为契约。

## Requirements

### Requirement: Unified route-level 404 page for guests and signed-in users

当用户访问前端路由表未匹配的路径时，无论处于访客态还是已登录态，应用 SHALL 在保留商城外壳与当前地址栏 URL 的前提下渲染专属路由 404 状态页（`NotFoundPage`）。该页面 SHALL 展示 `404` 标识、明确标题与说明、返回商城主操作按钮，并在存在可信站内来源时提供返回上一页的次操作；挂载时 SHALL 更新文档标题为“页面不存在 · MoNexus”并将初始焦点移至页面主标题以便键盘与读屏用户感知。应用外壳及移动底栏 SHALL 基于精确路由模式而非宽泛路径前缀判断是否应用特殊页面布局。

#### Scenario: Guest visits an unknown top-level path
- **WHEN** 未登录访客访问 `/unknown-page`
- **THEN** 浏览器地址保持 `/unknown-page`，应用保留商城导航外壳并显示包含 `404` 标识与“返回商城”按钮的 `NotFoundPage`，不重定向到 `/login`

#### Scenario: Signed-in user visits an unknown nested path
- **WHEN** 已登录用户访问 `/administrator` 或 `/product/42/extra`
- **THEN** 应用渲染 `NotFoundPage`，不误用后台外壳样式，也不误隐藏移动端底部导航

### Requirement: Strict merchant sub-route matching

商家中心路由 SHALL 显式声明所有合法子路由（包括 `/merchant`、`/merchant/orders`、`/merchant/orders/:orderId`、`/merchant/category-applications` 以及既有的工作台、经营概览、评价、推广、商品新建与编辑路由），不得使用宽松通配符 `/merchant/*` 吞掉未知子路径。对携带数字 ID 的商家订单路由，参数无效时 SHALL 展示资源不可用状态并跳过无效请求。

#### Scenario: Valid merchant deep link continues to work
- **WHEN** 已授权商家通过通知或工作台链接打开 `/merchant/orders/123` 或 `/merchant/category-applications`
- **THEN** 页面正常进入商家订单详情或分类申请视图，既有查询参数与导航状态保持有效

#### Scenario: Unknown merchant sub-path renders 404
- **WHEN** 已授权商家访问 `/merchant/does-not-exist`
- **THEN** 应用展示路由级 `NotFoundPage`，而不是渲染默认商家概览面板

### Requirement: Consistent permission and account-merchant status gates

角色权限拦截、后台能力门禁及商家经营状态拦截（未入驻、审核中、被拒绝、已停用、已封禁）SHALL 使用统一的状态页呈现原语。权限能力读取中 SHALL 展示中性加载态；权限读取失败 SHALL 展示可重试错误态；明确拒绝访问时 SHALL 展示对应说明与可执行的下一步操作按钮（如“返回商城”“查看入驻进度”“查看历史订单”），且所有样式 SHALL 使用主题语义 token。

#### Scenario: Non-merchant visits merchant product creation
- **WHEN** 普通用户访问 `/merchant/products/new`
- **THEN** 显示统一风格的权限状态页，提示需要商家权限，并提供“申请成为商家”或“返回商城”按钮

#### Scenario: Admin capability fetch fails
- **WHEN** 管理员打开受 `AdminAccessGate` 保护的页面且后台权限接口请求失败
- **THEN** 页面展示错误状态与“重试”按钮，而不是误判为无权限或假设超级管理员身份

#### Scenario: Suspended merchant with read-only history hits write route
- **WHEN** 已停用商家访问需要写入能力的 `/merchant/promotions`
- **THEN** 页面提示当前商家经营已停用且此功能暂不可用，并提供跳转历史订单的出口

### Requirement: Strict separation of request errors, empty states, and resource 404

业务页面在数据加载结束后 SHALL 明确区分“查询成功但无数据（Empty State）”、“明确资源不存在或无权访问（Resource 404）”与“网络故障或服务端异常（Error State）”。请求失败时 SHALL 保留已有成功快照（如有）或在原区域展示带“重试”按钮的错误态，不得将请求失败误渲染为“暂无数据”“还没有记录”或“订单不存在”。涉及充值、订单等交易页时，网络错误或结果未知态 SHALL 保留既有查询/恢复入口与幂等键语义。

#### Scenario: Recharge result query fails due to network or 5xx error
- **WHEN** 用户打开充值结果页，首次查询订单接口因 500 或网络错误失败
- **THEN** 页面展示“查询支付结果失败”错误态与“重新查询”按钮，不显示“订单不存在”

#### Scenario: Recharge result returns genuine 404
- **WHEN** 用户打开充值结果页，后端明确返回 404
- **THEN** 页面展示“订单不存在”资源状态与返回充值页的入口

#### Scenario: Storefront initial load fails
- **WHEN** 商城首页首次拉取商品列表发生请求失败
- **THEN** 页面在列表区域展示错误态与“重试”按钮，不显示“暂无商品”空态

#### Scenario: Merchant order detail request fails vs returns 404
- **WHEN** 商家查看某订单详情时发生网络错误
- **THEN** 页面提示加载失败并提供重试，而不是清空数据后显示“订单不存在或已无权查看”

### Requirement: Layered error boundaries protect navigation shell

应用 SHALL 设置两层运行时错误边界：根级错误边界兜底应用壳外异常，提供“刷新页面”按钮与不依赖路由上下文的静态首页链接；应用外壳内容区设置路由级错误边界，在单页渲染抛出未捕获异常时保持顶部导航与底栏可用，提供“重试此页面”与“返回商城”操作，并在用户切换路由或切换登录身份时自动清除故障状态。错误上报 SHALL 对包含重置、验证、申诉与邀请凭据的 URL 参数进行脱敏。

#### Scenario: Single page crash keeps navigation shell usable
- **WHEN** 用户在某个懒加载页面遇到组件运行时异常
- **THEN** 页面内容区展示路由级崩溃恢复状态，顶部导航栏仍可正常点击；点击导航切换至商城首页后故障状态自动清除

#### Scenario: Root-level crash provides safe recovery actions
- **WHEN** 根级组件树在路由器外抛出运行时异常
- **THEN** 根错误边界展示可读的错误提示、“刷新页面”按钮与指向 `/` 的静态链接

### Requirement: Precise chunk preload recovery and offline resilience

当懒加载资源发生 `vite:preloadError` 或动态导入失败时，系统 SHALL 区分网络离线、确认的静态资源缺失与普通模块求值异常：仅在网络可用且确认为资源加载失败、且当前恢复链未曾自动重载过时执行一次自动刷新；恢复状态 SHALL 跨重载持久化直至目标加载成功或用户手动操作，避免慢网下循环刷新。离线或二次失败时 SHALL 展示明确的恢复提示与“刷新页面”操作（而非对已缓存失败的懒模块执行无效局部重试）。当浏览器处于离线状态时，已挂载应用 SHALL 保留当前已读内容并给出轻量离线提示；网络恢复后仅触发幂等读请求。

#### Scenario: Stale chunk after release triggers at most one automatic reload
- **WHEN** 生产发版后旧页面标签在线导航到已失效的哈希分包，触发一次 `vite:preloadError`
- **THEN** 系统记录恢复标记并自动刷新页面一次；若刷新后仍加载失败，则停止自动刷新并向用户展示带手动刷新按钮的恢复界面

#### Scenario: Offline chunk failure does not loop reload
- **WHEN** 用户处于离线状态并点击一个未缓存的懒加载路由
- **THEN** 系统不自动刷新页面，而是保留应用外壳并提示当前网络不可用，待联网后支持重新加载
