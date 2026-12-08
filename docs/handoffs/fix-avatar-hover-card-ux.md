# Handoff: fix-avatar-hover-card-ux

- Spec / 契约: `docs/handoffs/fix-avatar-hover-card-ux.contract.md`
- 审查记录: 待 GPT 独立审查（提交范围 `48601477..HEAD`）
- 写入负责人: Gemini（2026-12-08）
- 分支 / worktree: `fix/avatar-hover-card-ux` / `/root/projects/MoNexus-new`
- Base: `origin/develop@486014770471e6dcebd5bd2642cb24865489fe54`；已验证 revision: `612a79ff49c2fb66d7f227d8136c8375967f46fa`（工作区干净）
- 隔离资源: 无数据库改动；本地 Playwright 视觉验证使用临时 Vite 端口 `5173`（已关闭）并拦截 `/api/**`

## 已完成（附证据）
- 方案 A 顶栏头像原地锚定 + 卡内独立 56px 高清头像 + 紧凑头带 + 铂金青玉印章卡内统一 + 短视口内部滚动 — `612a79ff`
- 移除易被劫持的左侧悬停浮层，改为卡内点击展开/收起预览区（`aria-expanded`/`aria-controls`/`aria-live`、订单项直达 `/orders?focus=<id>`、失败态原位重试） — `612a79ff`
- 触屏首点展开/次点跳转、键盘 Escape 回焦且抑制重开、鼠标移出尊重卡内焦点/触屏打开、与 `ThemeMenu` 互斥且保护显式打开的主题菜单不被被动悬停关闭、`<md` 缩窄清理 — `612a79ff`
- 按 `sessionScopeKey` + 每资源独立请求序号隔离等级/订单/积分预览，接入 `user.points` / `orderAttentionCount` / `buyer.orders` / `all.visible` 标脏与折叠延后拉取；抽取 `src/lib/tierProgress.ts` 与 `ExperienceProgressBar` 统一区间进度口径；签到格补全同步中/失败/提交中/待领奖态；登出/会话失效时重置 `pointsHistoryOpen`（保留已登录同态切会话重拉契约） — `612a79ff`
- 补全 `UserAvatarHoverCard.test.tsx` 8 项回归用例并跑通全量前端单测与构建 — `612a79ff`

## 待完成
- GPT（High + Fast）独立代码审查与根据审查结论修复/复验（如有 P0/P1/P2 finding）。
- 获得 Owner 授权后再 push / 开 PR。

## 已批准的设计决策
- 采用方案 A（顶栏头像原地不动 + 卡内独立头像）与卡内点击展开预览替代左侧悬停浮层 — Owner 2026-12-08 批准，`docs/handoffs/fix-avatar-hover-card-ux.contract.md`
- 保留唯一名为「个人中心」的触发按钮，卡内入口改用 `<Link to="/profile">` 以保住 Playwright strict-mode E2E 选择器 — `docs/handoffs/fix-avatar-hover-card-ux.contract.md` 验收条件 #1
- 铂金档印章统一为青玉 `#236355`，作用域限定在 `.avatar-card-shell` 下不影响 `ProfilePage` — `docs/handoffs/fix-avatar-hover-card-ux.contract.md` 验收条件 #2
- `pointsHistoryOpen` 仅在退出登录/会话失效（`!authState.user`）时清零，避免破坏 `ProfilePage.logout.test.tsx:235` 已登录切会话保留抽屉并重拉新会话流水的既有契约 — 经全量单测实测验证

## 风险与阻断
- 无阻断；注意尚未在真实测试库上跑完整 Playwright E2E（见下方未运行项）。

## 验证记录
| 命令 | 结果（exit code） | revision |
|---|---|---|
| `npm test`（269 test files / 2179 tests） | PASS (0) | `612a79ff` |
| `npm run build`（`tsc -b && vite build`） | PASS (0) | `612a79ff` |
| `npm run test:architecture`（22 tests） | PASS (0) | `612a79ff` |
| `npm run check:architecture` | PASS (0) | `612a79ff` |
| `npm run check:migrations` | PASS (0) | `612a79ff` |
| Playwright 实机视觉与交互复测（明/暗/768px/440px 短屏 + 录屏 GIF） | PASS (0) | `612a79ff` |

## 未运行 / 无法验证
- 完整端到端 `npm run e2e`（需 `TEST_DATABASE_URL` 与迁移/seed 测试库）与后端集成测试 — 本次仅改前端文件且不触碰数据库，留待 CI `CI OK` 门禁或 Owner 要求时运行。

## 下一步
- 由 GPT（High + Fast）对 `48601477..HEAD` 执行独立代码审查，按 `docs/agent-workflow.md` §5 输出结论（`APPROVE` / `REQUEST_CHANGES`）。
