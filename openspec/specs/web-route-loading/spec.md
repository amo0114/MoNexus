# web-route-loading Specification

## Purpose
规定 MoNexus 前端在路由模块按需加载、以及商品详情数据加载期间，用户看到的占位、可访问状态和访问控制语义。

## Requirements

### Requirement: Route modules load on demand

除商城首页与登录页外，页面模块 SHALL 按路由按需加载；进入某路由前不得为它预先下载其他路由的页面模块。

#### Scenario: First visit to a split route
- **WHEN** 用户首次导航到 `/orders` 等按需加载的路由
- **THEN** 浏览器在此时才请求该路由的页面模块，模块到达后渲染页面

#### Scenario: Storefront is part of the initial bundle
- **WHEN** 用户打开 `/` 或 `/login`
- **THEN** 页面无需额外的路由模块请求即可渲染

### Requirement: In-shell placeholder while a route module loads

对渲染在应用外壳内的路由，页面模块加载期间，页头、导航与页脚 SHALL 保持挂载，内容区 SHALL 显示一个可访问名称为"正在加载页面"的加载状态。该占位的结构 SHALL 与目标路由的页面类型相符（商品详情、商品网格、列表、工作台、表单、通用页面）；只有以商品网格为主体的页面可以显示卡片网格占位，未归类的路由 SHALL 使用不冒充任何具体页面的中性占位。占位 SHALL 在模块到达后立即被页面替换，不得人为延长。

#### Scenario: Navigating to an unloaded in-shell route
- **WHEN** 已登录用户首次进入 `/notifications`，模块尚未到达
- **THEN** 页头与导航保持可见，内容区存在一个 `role="status"`、名称为"正在加载页面"的元素，模块到达后被页面替换

#### Scenario: Product detail route does not look like a product grid
- **WHEN** 用户首次进入 `/product/42`，商品详情模块尚未到达
- **THEN** 内容区显示与商品详情布局对应的占位，不出现商品卡片网格

#### Scenario: Non-grid routes match their page type
- **WHEN** 用户首次进入 `/orders`、`/leaderboard`、`/notifications`、`/profile`、`/recharge`、`/admin`、`/merchant/dashboard` 或 `/merchant/products/new` 之一，模块尚未到达
- **THEN** 占位分别呈现列表、通用页面、工作台或表单结构，均不出现商品卡片网格

#### Scenario: Shop page keeps a grid placeholder
- **WHEN** 用户首次进入 `/shops/7`，模块尚未到达
- **THEN** 占位呈现店铺头部与商品网格结构

#### Scenario: Unclassified route
- **WHEN** 外壳内出现未归类的新路由，其模块尚未到达
- **THEN** 显示中性通用占位，不出现商品卡片网格

#### Scenario: Module already loaded
- **WHEN** 用户再次进入已加载过模块的路由
- **THEN** 页面直接渲染，不出现路由占位

### Requirement: Standalone route placeholder while a route module loads

对渲染在应用外壳之外的公共路由（找回/重置密码、邮箱验证、邀请跳转、恢复设置、法律页面），模块加载期间 SHALL 显示一个可访问名称为"正在加载页面"、至少占满视口高度的加载状态。该状态 SHALL 含有轻量、中性的可见占位，而不是纯空白，且不得冒充商品列表或任何具体页面的数据。

#### Scenario: Opening a legal page cold
- **WHEN** 访客直接打开 `/terms`，模块尚未到达
- **THEN** 页面上存在 `role="status"`、名称为"正在加载页面"的元素，内含可见的中性占位，模块到达后被页面替换

### Requirement: Access checks precede protected route loading

需要登录的路由 SHALL 仅包裹已声明的受保护路由，不得使用全局通配符拦截未知路径；未通过登录或角色判断时 SHALL 在加载页面模块之前完成重定向或权限状态展示，不得请求该页面模块，也不得显示该页面的加载占位。

#### Scenario: Guest opens a protected route
- **WHEN** 未登录访客打开 `/orders`
- **THEN** 被重定向到 `/login` 并记录受控回跳目标，不请求订单页模块

#### Scenario: Guest opens an unknown route
- **WHEN** 未登录访客打开 `/does-not-exist`
- **THEN** 页面直接展示路由 404 状态页，不被重定向到 `/login`，也不请求受保护页面模块

#### Scenario: Non-admin opens the admin console
- **WHEN** 普通用户打开 `/admin`
- **THEN** 显示“访问被拒绝”权限状态页，不请求后台页面模块

### Requirement: Product detail shows no product data while loading

商品详情页在商品数据请求完成之前 SHALL 显示加载状态，且不得展示任何商品名称、价格、图片、徽标或套餐信息。该加载状态 SHALL 与商品详情路由占位呈现相同结构，并对应当前视口下真实页面的布局；访客与登录用户 SHALL 看到相同的加载结构。

#### Scenario: Product request in flight
- **WHEN** 用户打开 `/product/42`，`GET /products/42` 尚未返回
- **THEN** 页面显示加载状态，不存在任何商品内容

#### Scenario: Navigating between products
- **WHEN** 用户在商品 A 的详情页点击相关商品 B
- **THEN** B 的数据返回前，页面显示加载状态而不是 A 的内容

#### Scenario: Guest and signed-in users see the same loading structure
- **WHEN** 访客与登录用户分别打开同一公开商品，接口尚未返回
- **THEN** 两者看到相同的加载结构，访客看到的不是单个孤立矩形

#### Scenario: Desktop loading layout
- **WHEN** 视口宽度不小于 1024px，商品数据加载中
- **THEN** 加载状态呈现面包屑与标题区、左侧图片画廊与详情区、右侧商品摘要 / 价格 / 套餐与购买操作区

#### Scenario: Mobile loading layout
- **WHEN** 视口宽度小于 768px，商品数据加载中
- **THEN** 加载状态呈现顶部通栏大图，下方依次为商品信息、价格、套餐与操作区

#### Scenario: Route and data loading are continuous
- **WHEN** 用户冷启动打开 `/product/42`，先等待模块、再等待商品数据
- **THEN** 两个阶段之间加载结构不发生明显的布局跳变

#### Scenario: Loading ends in a login prompt
- **WHEN** 访客的加载状态结束于 404
- **THEN** 按"Guest not-found becomes a login prompt"显示登录提示页，加载期间与之后都不显示商品片段

### Requirement: Guest not-found becomes a login prompt

访客请求商品详情得到“不存在”响应（404）时，加载结束后 SHALL 显示通用的“登录后查看商品”页，提供保留回跳地址的登录入口，且不显示任何商品片段（“仅限登录可见”与“不存在”对访客不可区分；本契约取代 `docs/specs/product-commerce-v2/spec.md` §6.2 中区分 403 与 404 的旧表述）。若访客请求商品详情发生网络或服务端异常（非 404），页面 SHALL 展示可重试的错误状态，而不是误跳首页。

#### Scenario: Guest opens a members-only product
- **WHEN** 访客打开会员可见商品或不存在商品的详情页，接口返回 404
- **THEN** 显示“登录后查看商品”与“去登录”按钮，点击后跳转 `/login?returnTo=<当前商品路径>`

#### Scenario: Guest encounters transient error on product detail
- **WHEN** 访客打开 `/product/42` 时接口返回 503 或网络中断
- **THEN** 页面展示加载失败错误态与“重试”按钮，不自动跳回商城首页

### Requirement: Loading placeholders are accessible and inert

每个加载区域 SHALL 只暴露一个具名加载状态（`role="status"` 加可访问名称），其中的骨架形状、Spinner 图标与装饰元素对辅助技术隐藏（`aria-hidden="true"`）、不可交互、不可获得焦点；多个骨架原语组合渲染时，子骨架 SHALL 以装饰模式渲染，仅由外层容器播报一次，避免重复播报；占位在模块或数据就绪前不得因内部更新重复播报；当用户偏好减少动效时，占位、Spinner 与启动动画 SHALL 呈现静态样式而不持续播放动画。

#### Scenario: Screen reader during route loading
- **WHEN** 读屏用户进入一个尚未加载的路由
- **THEN** 只读出一次“正在加载页面”，骨架形状不被逐个读出

#### Scenario: Screen reader during composite dashboard loading
- **WHEN** 读屏用户进入包含指标卡片与表格骨架组合的商家概览页且数据尚未返回
- **THEN** 整个加载区域只暴露一个 `role="status"` 播报，不为每张卡片或每行重复播报

#### Scenario: Keyboard focus during loading
- **WHEN** 键盘用户在占位显示期间按 Tab
- **THEN** 焦点不会落在任何骨架元素上

#### Scenario: Reduced motion
- **WHEN** 系统设置为减少动效，占位显示中
- **THEN** 骨架与加载指示器不持续闪烁或扫光

#### Scenario: No horizontal overflow
- **WHEN** 在 390px、768px、1280px 宽度显示任一占位
- **THEN** 页面不出现横向滚动

### Requirement: Product route shell geometry is final from the first loading frame

在商品详情路由上，外部状态（视口、登录状态、横幅显示状态）不变时，应用外壳的水平几何 SHALL 从路由占位的第一帧起等于页面加载完成后的值：页头、提示横幅与页脚的左右边缘、宽度和内边距，以及内容区容器的左右边缘、宽度、内边距和内容起始顶部。页面样式、页面模块或商品数据的到达 SHALL NOT 改变这些值。页脚等随内容高度移动的纵向位置不在此约束内。离开商品详情路由后，外壳 SHALL 使用目标页面的几何。

#### Scenario: Cold load on a wide desktop
- **WHEN** 访客在 1920px 宽的视口首次打开 `/product/42`，详情页样式与模块尚未到达
- **THEN** 占位阶段页头、内容区与页脚的左右边缘、宽度和内边距与页面加载完成后一致，且不出现宽度过渡动画

#### Scenario: Detail styles arrive while the route placeholder is shown
- **WHEN** 在 1024px、1279px 或 1280px 宽度，详情页样式在占位显示期间到达
- **THEN** 内容区的左边距、宽度与内容起始顶部在样式到达前后不变

#### Scenario: Banner shown during loading
- **WHEN** 邮箱未验证的登录用户在桌面宽度冷启动打开商品详情，验证横幅从第一帧起显示
- **THEN** 横幅的左右边缘、宽度与内边距在加载各阶段保持不变

#### Scenario: Data-loading phase
- **WHEN** 页面模块已渲染、商品数据仍在请求中
- **THEN** 外壳水平几何与路由占位阶段和加载完成后相同

#### Scenario: Mobile and tablet unchanged
- **WHEN** 在 390px、767px、768px 或 1023px 宽度冷启动打开商品详情
- **THEN** 外壳几何与本变更前相同，且在加载各阶段保持不变

#### Scenario: Footer follows content height
- **WHEN** 商品加载后页面内容比占位更高
- **THEN** 页脚可以随内容向下移动，其左右边缘、宽度与内边距不变

#### Scenario: Leaving the product route
- **WHEN** 登录用户从商品详情页在应用内导航到 `/orders`
- **THEN** 外壳几何与直接打开 `/orders` 时相同

### Requirement: Cold-start boot placeholder before React mounts

应用入口 HTML 在主脚本下载与执行完成、React 首次真实提交界面之前，SHALL 在已应用当前主题背景的基础上提供静态启动占位。启动视觉 SHALL 在约 180ms 延迟后显现以避免快网闪烁；当等待超过约 12s 时 SHALL 提示加载较慢；当入口脚本加载失败导致应用无法启动时 SHALL 展示可读的失败提示与刷新入口；当浏览器禁用脚本时 SHALL 提供 `<noscript>` 提示。React 首次可见提交（包含主页面、路由占位或根错误边界）后 SHALL 立即取消启动占位的状态播报并平滑卸载该层。所有启动脚本与样式 SHALL 遵守既有严格 CSP（禁止 inline `<script>`），并适配 `ink`、`dark`、`soft`、`light` 四套主题及系统减少动效偏好。

#### Scenario: Fast cold start avoids visual flash
- **WHEN** 用户在良好网络下打开应用，React 在 180ms 内完成首次界面提交
- **THEN** 页面直接展示当前主题背景与应用内容，启动品牌提示尚未显现即被卸载，不出现明显闪烁

#### Scenario: Slow cold start shows themed boot indicator
- **WHEN** 用户在暗色主题下处于弱网环境，主脚本在 180ms 后仍未完成加载
- **THEN** 页面保持暗色主题背景并显现与主题匹配的启动占位，主界面提交后立即退场

#### Scenario: Entry script fails before React mounts
- **WHEN** 入口脚本因网络或资源错误加载失败
- **THEN** 静态层切换为“应用未能启动”提示并提供刷新操作，不永久停留在空白页

#### Scenario: Reduced motion during cold boot
- **WHEN** 系统设置为减少动效且应用处于冷启动等待阶段
- **THEN** 启动占位呈现静态视觉，不播放持续动画

### Requirement: Protected route redirect preserves safe return destination

未登录访客直接访问已知的受保护路由并被重定向至 `/login` 时，系统 SHALL 为合法受保护路由记录受控回跳目标；用户完成登录（含 MFA 与常规注册登录提交）后 SHALL 使用替换历史的方式返回该目标，而不是固定回到商城首页。回跳目标校验 SHALL 仅允许站内白名单路由与对应允许的查询参数，拒绝开放重定向、协议/双斜杠地址、控制字符与非法查询；对携带一次性敏感凭据的路由（如商家客服邀请 `/merchant-support/join`），凭据 SHALL 不得写入登录页 URL 查询参数，而应通过一次性内存交接传递并在登录后由用户显式确认接受。商品页既有 `?returnTo=` 契约 SHALL 继续生效并支持合法的商品参数回跳。

#### Scenario: Signed-out user opens a protected page and logs in
- **WHEN** 未登录用户直接访问 `/orders?tab=active`，被重定向至 `/login` 并成功完成登录
- **THEN** 浏览器历史以替换方式跳转到 `/orders?tab=active`

#### Scenario: Malicious or disallowed return target is rejected
- **WHEN** 回跳目标指向外站 URL、协议相对路径或未授权路径
- **THEN** 登录完成后回退到商城首页 `/`

#### Scenario: Merchant support invite token is kept out of login URL
- **WHEN** 未登录用户打开 `/merchant-support/join?token=secret-invite` 并被引导至 `/login`
- **THEN** 登录页地址栏不包含 `secret-invite`；在同一标签页完成登录后可回到加入页并显式点击接受，若中途整页刷新导致内存交接丢失则提示重新打开邀请链接

#### Scenario: Explicit logout still writes login history once
- **WHEN** 已登录用户在 `/orders` 主动点击退出登录
- **THEN** 系统跳转至 `/login` 且仅向浏览器历史写入一次 `/login`，不触发循环跳转

### Requirement: Signed-in product detail distinguishes not-found and request errors

已登录用户访问 `/product/:id` 时，若后端明确返回商品不存在或无权查看（404），页面 SHALL 留在当前详情路由并展示商品不可用状态与返回商城入口，不得静默跳转离开；若请求因网络故障或服务端异常（非 404）失败，页面 SHALL 展示可重试的错误状态，允许用户就地重新加载商品详情。

#### Scenario: Signed-in user opens a removed product
- **WHEN** 已登录用户访问已下架或不存在的商品 `/product/999`，接口返回 404
- **THEN** 页面留在 `/product/999`，显示商品不存在或暂不可用状态与“返回商城”按钮，不强制跳转至首页

#### Scenario: Signed-in user encounters a network error on product detail
- **WHEN** 已登录用户打开 `/product/42` 时接口返回 500 或网络中断
- **THEN** 页面显示加载失败提示与“重试”按钮，点击重试后重新请求该商品详情

### Requirement: Extended route and page-level loading alignment

所有业务路由的懒加载占位与页面首屏数据骨架 SHALL 与目标页面实际布局结构一致，避免使用裸转圈或空白 `Suspense fallback` 替代整页列表/表单/详情加载。需要后台刷新或分页加载的列表与榜单在刷新或追加期间 SHALL 保留已成功获取的当前快照，并在局部区域提供加载或重试反馈；切换筛选条件、资源标识或访问身份时 SHALL 立即切入新上下文加载态并丢弃过期响应。

#### Scenario: Support ticket and profile routes match page structure
- **WHEN** 用户首次导航到 `/profile`、`/support/:ticketNo` 或 `/merchant-support` 且模块或首屏数据尚未返回
- **THEN** 内容区显示对应资料/会话/列表结构的骨架占位，而非整区裸转圈或空白

#### Scenario: Pagination preserves loaded items on failure
- **WHEN** 用户在商城、订单或通知列表点击“加载更多”但接口请求失败
- **THEN** 已加载的列表项保持可见，列表尾部显示失败提示与针对当前页/游标的重试入口
