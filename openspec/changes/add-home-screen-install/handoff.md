# Handoff: add-home-screen-install

- Spec / 契约：`openspec/changes/add-home-screen-install/`，见 proposal、design 和 specs/home-screen-install。
- 原实施记录如下，PR 与二轮验证见文末。
- 写入负责人：本次 PWA 实施者（2026-12-17）。
- 分支 / worktree：`feat/ios-home-screen` / 隔离的 `monexus-pwa-ios-tier1`，无其他改动。
- Base：`origin/develop@644a9ea60af3741355e8441433df95d5d4c91da2`；验证的功能版本 `2c487464f365d512ef73c58192fdc84c4433c610`；之后仅更新本交接和 tasks。
- 隔离资源：仅本地 127.0.0.1:54573、54574 和合成 API；无服务端、数据库、容器或真实账户。Node 22.23.1 / npm 10.9.8。

## 已完成（附证据）

- `b462ed5`：定义安装范围与验收场景。
- `15f3c0a`：静态 meta、清单与图标；10 张竖屏启动图、4 张不透明触屏图标及 1 张独立 maskable 图标共 45,046 字节。媒体条件匹配而非预载全套。沿用 nginx.conf 的 `/assets/` 一年不可变缓存；没有修改部署配置。保留原有清单根身份、作用域、主题切换和普通 favicon。
- `2c48746`：首页可关闭提示、Android 浏览器事件处理、条件与交互验证。没改 API、SW、CI、依赖、账户或支付逻辑。

## 已批准的设计决策

- Owner 2026-12-17 指定「档位一」静态增强及 30 天关闭期，允许补充交互判断，范围详见 proposal。选择首页含访客，排除查询串、锚点、滚动离开顶部、搜索、弹窗、交易和登录页面。禁用存储时放弃推广而非阻塞商城。
- 不改变现有安装身份。CSS 主题只影响网页当前指向的图标，不保证系统已安装图标变更；启动图固定浅色。普通 Safari 标签不能可靠枚举已安装的主屏幕图标；只判断当前窗口，详见 design。

## 验证记录

| 命令 | 结果（exit code） | revision |
|---|---|---|
| `npm test -- src/lib/homeScreenAssets.test.ts` | 1，基线未声明安装 meta 和启动图，2 项预期失败 | b462ed5 + 测试 |
| `npm test -- src/lib/homeScreenAssets.test.ts src/lib/bootLoader.test.ts src/lib/ThemeProvider.test.tsx` | 0，9/9 | 15f3c0a |
| `npm test -- src/components/layout/HomeScreenHint.test.tsx` | 1，组件尚未实现 | 15f3c0a + 测试 |
| `npm test -- src/components/layout/HomeScreenHint.test.tsx src/lib/homeScreenAssets.test.ts src/lib/bootLoader.test.ts src/lib/ThemeProvider.test.tsx` | 0，24/24；新增跨标签测试初次使用已撤销的 mock 失败，改用真实存储写入复验 | 2c48746 |
| `npm test -- --maxWorkers=4` | 1，2582/2583；与构建和浏览器验证并行时，未改动的 AdminPage.products.test.tsx 等待 Gold Plan 超时。未改测试、超时或并发数 | 2c48746 |
| `npm test -- src/pages/AdminPage.products.test.tsx` | 0，10/10 | 2c48746 |
| `npm test -- --maxWorkers=4`（单独再跑） | 0，301 个测试文件、2583/2583，228.43 秒 | 2c48746 |
| `npm run build` | 0，保留已有大分块提醒 | 2c48746 |
| `npm run lint` | 0，0 错误，63 条存量警告；本次修改文件不在警告中 | 2c48746 |
| `openspec validate add-home-screen-install --strict`、`git diff --check origin/develop` | 均为 0 | 2c48746 |
| `node scripts/check-home-screen-install.mjs --capture` | 0，Chromium 148 和 WebKit 26.4，390×844@3：声明、清单、1 张匹配图、遮罩安全半径 199.77px ≤ 204.8px、34px 底部安全区、点击关闭和重新加载。首次发现商品透明链接挡住关闭按钮（1），调层级后实点复验 | 2c48746 |
| 补充本地矩阵（临时脚本 `node matrix.mjs`） | 0，双引擎 24 组启动图条件（10 个匹配、2 个不匹配分别在两端检查），16 组状态（窄宽屏、聚焦、滚动、关闭、独立上下文、CriOS、商品、登录、游客充值回登录、模拟 Android 事件）。首次 Android 选择器同时匹配安装与关闭按钮，改为精确匹配复验 | 2c48746 |
| 隔离副本执行 `node scripts/export-home-screen-assets.mjs v1` 后 `diff -qr` 对比 v1 并核对 HTML 链接 | 0，ImageMagick 7.1.1-43 输出完全一致；同版本再次生成按预期拒绝覆盖（1，EEXIST） | 2c48746 |
| `node scripts/check-frontend-bundle-budget.mjs` | **1**；同源树基线 1091.73 KiB → 1092.74 KiB（+1.01 KiB gzip）；两者均超过既有 150 KiB 阈值。该脚本仅统计 dist/assets 顶层文件，不计嵌套 PNG | 644a9ea、2c48746 |

## 风险与阻断

- 包预算失败未放宽；建议单独核对该脚本应量全量还是增量，不能将本次差值误读为整个应用体积。
- 首版只匹配 10 组竖屏尺寸及像素比，未覆盖所有横屏、平板或显示缩放。使用固定品牌启动图旨在平稳过渡，无法保证无白屏。
- 若再次换图，运行 `node scripts/export-home-screen-assets.mjs v2`（须安装 ImageMagick 7），同步修改引用并复验。已发布的版本目录必须保留，不覆盖同路径字节。

## 待完成 / 未运行 / 无法验证

- 无原生硬件：未验证 iOS 系统安装和真实 Android 原生弹框；浏览器模拟 UA、standalone、safe area、Android 事件不等同于原生系统。
- 纯前端静态范围，未跑后端、真实支付、完整登录态 E2E 或远端 CI。无推送、PR、合并或生产部署。

## 下一步

在审核后的 HTTPS 测试环境，保留旧图标先复开一次，再用 Safari 单独添加一个新入口（如系统提供「作为网页 App 打开」请保持开启），分别检查名称、图标、冷启动图、无地址栏、状态栏与不再提示。Android 用符合条件的设备检查点击才弹系统确认、拒绝后不重弹。

## 2026-12-18 二轮接管

- Codex 单写 `feat/ios-home-screen`，Owner 授权修复并推送原分支。PR [#488](https://github.com/amo0114/MoNexus/pull/488) 为草稿，实际基线 `644a9ea`，原 head `0d53778` 的 CI OK 成功。以上 SHA 属原实施记录，PR 对应的功能提交为 `bee9ca2`、`3a38262`。首轮 Muse 已审，修复后待 Muse 复核与新 CI。
- 本提交在旧版 Android 的 `prompt()` 无结果时读取 `userChoice`，原生拒绝后继续执行 30 天静默，并清掉等待期间再次派发的事件。未改启动图、主题、SW、CI 或发布条件。
- 验证为 `0d53778` 加本提交源码，Node 22.22.0、npm 10.9.4。`npm test -- src/components/layout/HomeScreenHint.test.tsx src/lib/homeScreenAssets.test.ts src/lib/bootLoader.test.ts src/lib/ThemeProvider.test.tsx --maxWorkers=2` 首轮拒绝分支失败（exit 1），修后含重发事件共 27/27（exit 0）。`npm run build`、改动文件 ESLint、`openspec validate add-home-screen-install --strict`（2.1.0）、`git diff --check` 均 exit 0。
- `node scripts/check-home-screen-install.mjs` 在本机 54573 使用合成数据。初次 Chromium 通过，WebKit 点击超时（exit 1），纯按钮页亦超时。临时运行库和软件渲染（llvmpipe）下原脚本 Chromium 148 / WebKit 26.4 通过（exit 0）。未测真机或后端。tasks 2.4 仍在发布前执行，可在可信 HTTPS 预发布站验收。
- `node scripts/check-frontend-bundle-budget.mjs` 对独立构建的 `644a9ea` 及修复版均 exit 1，1091.73 → 1092.79 KiB gzip，顶层增量 1.06 KiB。未计入的 15 张图片共 45,046 字节。建议单独按 REQ-MERCH-NF-006 核对增量口径，未调阈值。
