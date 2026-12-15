# Handoff: fix-mobile-leaderboard-rank-anchor

- Spec / 契约：`docs/handoffs/fix-mobile-leaderboard-rank-anchor.contract.md`（Owner 于 2026-12-15 同意单独修复）。
- 审查记录：`0611a8e..6bc4c63` 独立只读审查 APPROVE。审查者另执行 `tsc -p tsconfig.json --noEmit --incremental false`、`eslint --no-cache src --max-warnings 65` 和 Git 差异检查，均退出 0。未发现阻断项；建议在组合回归中直接断言第二次下滚的距底值。
- 写入负责人：移动端修复实施者（2026-12-15，单写者）。
- 分支 / 工作树：`fix/mobile-leaderboard-rank-anchor` / 独立克隆 `mx-rank-anchor-1215`。
- Base：`origin/develop@0611a8ed4e093cc97e1c3fc266001af9d7787c0d`；已验证代码：`6bc4c635afa14d18f1179deff3e2a57b22da2b0e`。代码与测试已提交，交接更新不改代码。
- 隔离：Node 22 / npm 10，本地 Vite 5197；前端模拟 API 与静态构建的离线拦截，未启动后端、容器或数据库。

## 已完成（附证据）

- RED `0030ba6aa637341ec910042d71cf4770eba6f1ab`：默认动画下，`e2e/mobile-chrome.spec.ts` 新增滚动用例。Chromium、WebKit 均在首屏断言失败，`viewport ratio 0`（退出 1）。
- GREEN `6bc4c635afa14d18f1179deff3e2a57b22da2b0e`：在 `src/pages/LeaderboardPage.tsx` 将浮条和占位移到动画区域之外，保留原显示条件、数据与动画。等价于 `playwright test -c playwright.mobile-island.config.ts -g "mobile leaderboard keeps my rank"` 的本地双内核配置（独立端口、浏览器路径和项目）：2/2 通过；同配置移动端全套 Chromium：25/25 通过（均退出 0）。
- `npm test -- src/pages/LeaderboardPage.test.tsx src/components/BottomTabBar.test.tsx src/App.navigation.test.tsx --maxWorkers=2`：19/19；`npm run build`、`npm run lint`（0 错误、63 警告）、`git diff --check 0611a8e...HEAD` 均退出 0。
- `npm test -- --maxWorkers=3`：293 文件、2476/2476 通过（退出 0）。
- 本地构建，100 行模拟榜单、本人第 128 名，Chromium 158 和 WebKit 26.5：320/375/390/430px 下，滚动 0 → 280 → 680 → 360 时浮条距视口底部 92 → 12 → 12 → 92px（模拟 34px 底部安全区时同步加 34px），保留入场动画；另验减少动态效果。平板 768/900px 距底 24px；1100/1280px 桌面仅显示统计卡，统计卡、颁奖台和总榜标签几何位置与基线一致；另在相同颁奖台动画时间点验证两种内核 1100/1280px 桌面截图 RGB 差异均为零。390/900px 本人行进入视口时收起浮条，滚出后恢复（均通过）。

## 已批准的设计决策与边界

- 仅恢复原有吸底约束，见任务契约验收 1–3；不关闭动画，不改全局样式、导航、账号或积分规则，不依赖同批其他移动端 PR。
- 未验证：物理 iPhone / Safari、真实账号与生产数据。无真实交易或部署，无服务端改动。

## 待完成

- 2026-12-15 Owner 追加要求合并移动端改动为一个 PR；保留本任务独立提交，通过组合分支提交到 `develop` 并核对 CI。是否合并由 Owner 决定，不部署。
