## ADDED Requirements

### Requirement: 版本化安装资产

页面 SHALL 声明 iOS 独立模式、默认状态栏与 MoNexus 名称；清单保留根启动路径、独立模式及通用图标，使用默认主题色 #EEF0EE，增加有安全边距的 maskable 图标。

#### Scenario: 手机从主屏幕冷启动
- **WHEN** 竖屏设备宽高和 DPR 命中已配置的启动图
- **THEN** 只有对应的启动图 media 条件匹配，图像像素尺寸等于设备 CSS 尺寸乘以 DPR，背景为 #F8FAFC，图标沿用品牌 mark

#### Scenario: 不支持启动图的平台
- **WHEN** 平台不支持该 link 或尺寸不匹配
- **THEN** 页面沿用原来的主题启动与路由，不额外预加载所有启动图

### Requirement: 渐进式安装提示

网页 SHALL 仅在符合条件的首页显示可关闭提示，不遮挡底部导航，不请求通知权限。关闭后在该浏览器可持久化的情况下 30 天内不再显示。

#### Scenario: Safari 引导和已安装窗口
- **WHEN** iOS/iPadOS Safari 非独立窗口访问首页顶部
- **THEN** 可看到「分享 → 添加到主屏幕」指引；主屏幕启动的独立窗口、iOS Chrome、内嵌浏览器不显示该指引

#### Scenario: Android 由浏览器决定是否具备安装条件
- **WHEN** Android 浏览器已派发支持 prompt 的 beforeinstallprompt 事件
- **THEN** 首页可显示安装按钮，只有用户点击才消费一次事件；无事件、已安装或用户关闭后不显示

#### Scenario: 不打断业务
- **WHEN** 用户进入登录、商品详情、充值及支付返回等非首页，或打开搜索、弹层
- **THEN** 提示不可见且不截取底栏操作
