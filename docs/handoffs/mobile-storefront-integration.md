# Handoff: mobile-storefront-integration

- Spec / 契约：`docs/handoffs/mobile-storefront-integration.contract.md`（引用各项原契约与 OpenSpec；Owner 2026-12-15 确认合成一个 PR）。
- 审查记录：`0611a8ed4e093cc97e1c3fc266001af9d7787c0d..a7bbcbb4f6e361766bae950938cc96ccc049a5e5` 独立只读复核 APPROVE，无待处理项。审查者另核对祖先、路径并集、blob、结算请求与恢复路径，`git diff --check` 和 `tsc --noEmit --incremental false --pretty false` 均退出 0。仅随后增加本交接，不改已审代码。
- 写入负责人：移动端集成实施者（2026-12-15，单写者）。
- 分支 / 工作树：`feat/mobile-storefront-integration` / 独立克隆 `mx-mobile-combined-1215`。
- Base：`origin/develop@0611a8ed4e093cc97e1c3fc266001af9d7787c0d`；已验证代码 `a7bbcbb4f6e361766bae950938cc96ccc049a5e5`。代码、测试和契约在该快照中，无待提交的产品代码。
- 隔离：Node 22.24.0 / npm 10.9.11，Vite 5198；模拟 API、离线构建夹具，未使用数据库、容器、真实交易或生产。

## 已完成

- `git merge-base --is-ancestor`：#475 是 #478 的祖先；#478、#476、#477、独立排行榜修复均为本集成的直接父提交。#475 不重复应用。对比 `develop` 的 41 个文件中，39 个单来源文件逐一核对 Git blob 均一致；其余为集成契约和共同的 `e2e/mobile-chrome.spec.ts`，无产品代码冲突。
- 共享测试复用 #478 的模拟买家，保留各分支回归，并按排行榜审查意见补第二次下滚后的距底断言。#478 交接记录的旧定位问题已由 `6bc4c63` 解决，原记录保留为历史快照。

## 验证记录（a7bbcbb 的内容树）

| 命令 / 检查 | 结果 |
|---|---|
| `git diff --check 0611a8e...HEAD`、`npm run build`、`npm run lint` | 均退出 0；lint 0 错误、63 警告 |
| `npm test -- --maxWorkers=3` | 退出 0，293 个文件，2493/2493 |
| `npm run test:architecture`、`npm run check:architecture`、`npm run check:migrations` | 均退出 0，架构 22/22，迁移 2/2 |
| OpenSpec 2.1.0：`openspec validate <id> --strict`，两项 ID 为 `mobile-store-quick-filters` 与 `mobile-buyer-order-tab` | 均退出 0 |
| Playwright 同 `playwright.mobile-island.config.ts` 的测试集（独立端口、输出与浏览器路径），无重试 | Chromium 158 全套 28/28；WebKit 26.5 针对订单导航、两种充值视口、管理员排行与默认动画滚动 5/5；均退出 0 |
| 前端构建，100 行模拟榜单，Chromium / WebKit | 两内核均通过：含新订单底栏的 320/375/390/430px 定位、模拟安全区、减少动态效果、本人行进入和移出视口、768/900px 平板，1100/1280px 桌面统计卡与颁奖台布局对照基线 |
| 本地静态构建跨页触屏回归（320/390/430px × Chromium / WebKit），所有 API 模拟并拦截非预期写请求 | 6/6，退出 0：筛选与复位 → 双列商品 → 切换套餐/展示缺口 → 携带套餐回跳去充值 → 预设金额实点 → 订单 → 首页 → 侧栏排行榜 → 默认动画滚动吸底；未提交订单 |

## 已批准的设计决策、风险与下一步

- 仅合并已授权的移动端改动，见集成契约。原 PR 保留，不要求先合并 #475；集成 PR 与原 PR 为替代关系，请勿重复合并。无后端、迁移、支付规则、依赖或 CI 配置修改。
- 未本地验证：物理 iPhone Safari、生产、后端全量集成和主 Playwright 套件。真实设备与模拟 WebKit 不等同。
- 下一步：开一个指向 `develop` 的 PR，添加 `run-e2e` 并等待 `CI OK`；由 Owner 决定合并，不部署。

## PR #479 Astra 独立复审与修复记录（2026-12-15）

- **Round 1（`0611a8ed..2477389d`，Astra `gpt-6.3-astra` `high+priority`）**：`REQUEST_CHANGES`（0 P0 / 1 P1 / 0 P2 / 1 Note）。
  - **P1**：下单成功后停留详情页并点击「更换套餐」时，`ProductDetailPage.tsx` 的 `showMobileEstimate` 排除了 `activeOrderSuccess`，导致仍可发起新兑换/充值的 `MobileSkuSheet` 丢失双桶预估与通用积分缺口。
  - **Note**（非阻断）：`e2e/mobile-chrome.spec.ts` 排行榜吸底动画用例仅检查几何与视口交集，可补充 `data-hidden` / `aria-hidden` / `opacity` 实际可见性断言。
- **修复**：
  - `src/pages/ProductDetailPage.tsx`：`showMobileEstimate` 移除 `!activeOrderSuccess`，仅保留 `isLoggedIn && !pendingIntent && !isSoldOut`。
  - `src/components/catalog/ProductDetailMobile.tsx`：分离购买条与套餐抽屉展示条件——`onViewRecentOrder` 存在时仅对购买条隐藏 `barPointSummary` / `barShortfall` 及 `pm-with-point-summary` 额外底留白，继续展示「查看本次订单」；`MobileSkuSheet` 保留当前选中套餐的双桶预估与缺口。
  - 回归测试：`src/pages/ProductDetailPage.readonly-audit.test.tsx` 新增移动端下单成功后切换套餐的端到端集成测试（覆盖足额、不足、充值 `offerId` 回跳与「查看本次订单」原订单入口）；`src/components/catalog/ProductDetailPhase3.test.tsx` 补齐双桶与旧单桶在 `onViewRecentOrder` 下的组件单测；`e2e/mobile-chrome.spec.ts` 补齐排行榜浮条在初始、两次下滚及回滚后的 `data-hidden` / `aria-hidden` / `opacity: 1` 断言。
- **本地验证（独立 worktree `/root/projects/worktrees/monexus-pr479`，Node v22.23.1 / npm 10.9.8）**：
  - 修前复现：`npx vitest run src/pages/ProductDetailPage.readonly-audit.test.tsx src/components/catalog/ProductDetailPhase3.test.tsx` → 新增 3 条回归按预期失败。
  - 修后：`npm test -- --maxWorkers=3`（293 文件 2497/2497，exit 0）、`npm run build`（exit 0）、`npm run lint`（0 错误 / 63 警告，exit 0）、`npm run test:architecture`（22/22，exit 0）、`npm run check:architecture`（exit 0）、`npm run check:migrations`（2/2，exit 0）、`npx playwright test -c playwright.mobile-island.config.ts e2e/mobile-chrome.spec.ts`（8/8，exit 0）、`git diff --check origin/develop`（exit 0）。
- **状态**：已推送至 PR #479 分支，待 Astra 增量复核与 GitHub Actions `CI OK`；不合并、不部署、不操作 #475–#478。
