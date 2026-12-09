## ADDED Requirements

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

## MODIFIED Requirements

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
