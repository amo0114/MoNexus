# Handoff: fix-mobile-recharge-tab-navigation

- Spec / 契约：[`fix-mobile-recharge-tab-navigation.contract.md`](./fix-mobile-recharge-tab-navigation.contract.md)，修复现有导航和遮挡，不新增功能。
- 写入负责人：移动端修复任务单写者（2026-12-15）。`fix/mobile-recharge-tab-navigation` / 独立 worktree `mxpr-nav-1215`。审查记录：见下方固定提交审查摘要。
- Base：`origin/develop@0611a8ed4e093cc97e1c3fc266001af9d7787c0d`；回归样例：`d4af7995b2abf76df924eded668305523b9fbb54`；已验证代码：`7c02d76d071f066a2268ae5155764072ffa0d354`。本地测试使用对应工作树，Git 树与提交核对一致，无其他源码变更。
- 隔离：移动浏览器专用 Vite 5192，API 全部模拟；不使用后端、数据库、真实订单或支付渠道。

## 改动与边界

1. `Layout` 只对精确的 `/recharge`（含查询参数）将底栏置于内容后、页脚前的文档流，避免滚动时盖住表单；不删除导航，不改推荐金额、历史记录、结果恢复或回跳逻辑。其他页面保持原有悬浮与滚动行为。
2. 未命中目的地时不强选首页，`/orders` 不再假装已经到达 `/profile`。无选中项时不画旧滑块，相同选项重复点击仍不触发 `onChange`。
3. 桌面布局、商城首页、角色入口、付款和幂等均不变。原充值测试覆盖拒绝、未知结果/同键重试及回调恢复，未新增后端写操作。

## 验证记录

Node 22.24.0 / npm 10.9.11，`npm ci --offline --ignore-scripts --no-audit --no-fund` 退出 0。浏览器使用仓库 `playwright.mobile-island.config.ts` 的测试范围与服务；本机下载锁定的 Chromium 被拒（403），锁定 WebKit 缺少运行库，改用仓库外临时配置指定本地 Chromium 158 和 WebKit（Playwright build 2336）可执行文件。下表移动浏览器使用等价命令列出，未改仓库配置。

| 命令 | 退出码 / 结果 | revision |
|---|---|---|
| `npm test -- src/components/BottomTabBar.test.tsx` | 1，新增 3 例失败，原 2 例通过 | `d4af799` |
| `npm run e2e:mobile-island -- e2e/mobile-chrome.spec.ts -g 'mobile dock'`（双内核） | 1，6/6 复现：订单点我的仍在原地；两个高度点 ¥100 误入个人中心 | `d4af799` |
| `npm test -- src/components/BottomTabBar.test.tsx src/components/ui/FluidSegmentedControl.test.tsx src/components/ui/StatusPage.test.tsx src/pages/RechargePage.test.tsx --maxWorkers=2` | 0，68/68 | `7c02d76` |
| 同上双内核浏览器回归 | 0，6/6，390×780 和 390×844（上 44、下 34 模拟安全区） | `7c02d76` |
| `npm run build`、`npm run lint`、`git diff --check origin/develop..HEAD` | 均 0；lint 0 错误、63 警告，改动文件无警告 | `7c02d76` |
| `npm run e2e:mobile-island`（上述本机浏览器适配，完整 Chromium 套件） | 0，27/27，包含上述 3 个新增 Chromium 场景 | `7c02d76` |
| 本地构建模拟：`python prsmoke.py ch`、`python prsmoke.py wk`（临时脚本，不入库） | 均 0，各 12 组。商品详情选套餐 → 充值选金额并保留 returnTo → 底栏首页；8 种屏宽（320–430px）和短视口/安全区对照。320×700 先滚到目标，其余直接点屏内按钮 | `7c02d76` |

## 独立只读审查摘要

`0611a8ed4e093cc97e1c3fc266001af9d7787c0d..7c02d76d071f066a2268ae5155764072ffa0d354`：**APPROVE**，未发现阻断或必修项；不是 GitHub 审批，不能替代 CI 或 Owner 授权。精确路由不影响未知子路径、商品页购买条、桌面或角色入口。未碰后端，金额、并发、幂等、拒绝/未知/重放、归属及恢复行为不变。

审查者独立执行 Node 22 路由断言 11/11、`tsc --noEmit --incremental false`、`git diff --check` 均退出 0。只读环境无法创建 Vitest 转译目录（退出 1，未执行用例），复核了实现侧单测与双内核浏览器原始日志，未重复启动浏览器。

## 待完成 / 未验证

- PR 与 CI 以 GitHub 实际状态为准。未跑生产交易、真机 Safari 或微信浏览器；本地未启后端与主 E2E，交由 CI 验证。
- 合并由 Owner 决定，禁止自动合并或部署。
