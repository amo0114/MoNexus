# 契约：profile-stable-loading-slots

- 基线：origin/develop@644a9ea60af3741355e8441433df95d5d4c91da2；仓库 Owner 2026-12-17 在「我的」加载审核后选择第 1 档，要求同时修经验条及 1% 口径。
- 范围：个人中心首屏、路由占位、签到区及热图占位、个人订单预览占位、经验条；已有 API、会话、权限、页面顺序及订单状态规则保持原状。
- 不做：后端聚合、持久缓存、PWA、改页面整体结构、支付、账本、CI workflow、push、PR、合并、部署。
- 验收：会员等级不等 registry；未知等级/余额没有伪值，真实零可见；经验是本阶比例，刚开始细于 1% 不报成 0 或 1%；签到读取失败可重试但不提交签到；订单等待中不报 0，位置基本稳定；320/390 桌面和移动正常浏览，无合成账号之外的数据。
- 现有依据：AGENTS.md、docs/testing-policy.md、openspec/specs/web-route-loading/spec.md、docs/specs/user-engagement-v1.md（已知的签到详单在读取失败时仍不可显示）；本次是已知缺陷修复，不创建新业务能力。
