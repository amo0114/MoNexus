## Context

Owner 在 2026-12-17 明确五项前端静态范围并允许补充设计判断。开发基线为 develop@644a9ea。沿用 `docs/specs/user-engagement-v1.md` §6.1 PW-01..03 与计划 D10；现有 SW 仅处理推送。按 `docs/specs/mobile-ui-polish.md` 保留底栏、安全区及原搜索交互。

## Goals / Non-Goals

普通 Safari 标签能看懂安装路径；独立窗口不再推广自己。Android 仅提供浏览器授权的一次性入口。保持原有四主题与所有业务流程；不做离线、请求拦截、自动订阅、自动刷新、登录迁移或安装跟踪。

## Decisions

- 静态首屏标记、主屏幕名称与 manifest 分离；默认主题色与墨韵一致，保留其余主题运行时切换。透明的黑色 mark 在深色底可能丢失对比度，故主屏幕图标用对应主题的实色背景，普通浏览器 favicon 不变。
- 使用现有 Ledger Knot 生成竖屏启动图，按 CSS 设备宽高、DPR 和方向选取；首版不覆盖横屏、平板尺寸或所有缩放模式。沿用 /assets/ 的 immutable 规则，改图必须换版本目录，不能覆盖旧字节。Android 单独保留 maskable 和 any。
- 安装提示仅在商城首页顶部出现（含访客），不随滚动挡商品或回顶按钮，弹窗和搜索优先。关闭只记本机当前浏览器的到期时间，非业务日历；存储不可用也不能阻塞商城。Android 仅在获得可调用的安装事件后，由用户点击原生确认。
- 不把「非 standalone」等同于「设备没有安装」。Safari 普通标签无法可靠枚举同站点主屏幕图标；独立实例存储也不与标签共享。参考 [Google 的安装检测说明](https://web.dev/learn/pwa/detection) 和 [Apple 的网页应用配置](https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/SafariWebContent/ConfiguringWebApplications/ConfiguringWebApplications.html)。

## Risks / Trade-offs

浏览器自动化可验链接、资源、匹配条件和交互，但不是 iOS 系统安装成功或无白屏的证明。发布前需用真机验证。回退应用改动即可，旧版本静态文件按版本保留；不清理用户存储，不操作生产环境。
