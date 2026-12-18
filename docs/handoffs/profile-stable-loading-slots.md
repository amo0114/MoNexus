# Handoff: profile-stable-loading-slots

- 契约：docs/handoffs/profile-stable-loading-slots.contract.md。
- 分支：fix/profile-stable-loading-slots；基线 644a9ea60af3741355e8441433df95d5d4c91da2，最新 master 发布构建 473a0a94cc0dee588a21185825ea9870c36bda16 用作等输入视觉对照。阶段一对应 PR #487 中的 `03590c3`。
- 2026-12-18 接管：PR [#487](https://github.com/amo0114/MoNexus/pull/487) 已开，`eb3262a` 的 CI OK 成功。最新验证与复核要求见 [订单预览交接](profile-order-preview.md)。
- 变更：会员独立读取，未确认不渲染青铜，经验值比例使用当前等级区间；路由、徽章、经验、签到/热图、订单筛选占位；只有合法 0 显示 0。失败可重新查询签到，不改写请求或资金规则。没有改订单查询/状态口径。
- 验证：Node 22.23.1 / npm 10.9.8；RED `npm test -- src/components/profile/ExperienceProgressBar.test.tsx src/pages/ProfilePage.logout.test.tsx --maxWorkers=2` 预期 6 失败、14 通过；相关 4 文件 91/91；`npm run build -- --outDir <scratch>/built` 成功。基础版及最终工作树在隔离 Chromium 走五种宽度和 503/retry、访客，未触碰真实数据；390px 数据阶段页签 top 波动从 646 降到 8 CSS px，非线上性能指标。
- 阶段一未验证实体 iPhone/Android 和生产。高于预留高度的真实内容（如打开月历、更多奖励、很长的内容）仍可自然增长；并非页面禁止滚动或全部零位移。
