# Handoff: fix-avatar-hover-card-ux

- Spec / 契约: `docs/handoffs/fix-avatar-hover-card-ux.contract.md`
- 审查记录: 方案 3 二轮复审（`48601477..d5216381`）剩余 2 处细节（墨韵悬停 danger/info 徽章 + 字典失败占位）已在 `855e12ca` 闭环修复并进入最终签核
- 写入负责人: Gemini（2026-12-08）
- 分支 / worktree: `fix/avatar-hover-card-ux` / `/root/projects/MoNexus-new`
- Base: `origin/develop@486014770471e6dcebd5bd2642cb24865489fe54`；已验证 revision: `855e12cab2fdd92475b6948f770b5ef2c97a479a`（工作区干净）
- 隔离资源: 无数据库改动；本地 Playwright 视觉验证使用临时 Vite 端口 `5173`（已关闭）并拦截 `/api/**`

## 已完成（附证据）
- 方案 A 顶栏头像原地锚定 + 卡内独立 56px 高清头像 + 紧凑头带 + 铂金青玉印章卡内统一 + 短视口内部滚动 — `612a79ff`
- 移除易被劫持的左侧悬停浮层，改为卡内点击展开/收起预览区（`aria-expanded`/`aria-controls`/`aria-live`、订单项直达 `/orders?focus=<id>`、失败态原位重试） — `612a79ff`
- 触屏首点展开/次点跳转、键盘 Escape 回焦且抑制重开、鼠标移出尊重卡内焦点/触屏打开、与 `ThemeMenu` 互斥且保护显式打开的主题菜单不被被动悬停关闭、`<md` 缩窄清理 — `612a79ff`
- 按 `sessionScopeKey` + 每资源独立请求序号隔离等级/订单/积分预览，接入 `user.points` / `orderAttentionCount` / `buyer.orders` / `all.visible` 标脏与折叠延后拉取；抽取 `src/lib/tierProgress.ts` 与 `ExperienceProgressBar` 统一区间进度口径；签到格补全同步中/失败/提交中/待领奖态 — `612a79ff`
- 闭环修复首轮 GPT 独立审查全部 8 项 Finding — `dec8f1f8`：
  - `[P1]` 请求进行中收到失效通知记录 `invalidatedDuringFlight`，结算后展开态合并补拉一次、折叠态保留 `dirty` 延后拉取
  - `[P1]` 订单/积分/等级已有缓存时刷新失败同时保留旧内容并展示原位「重试」按钮
  - `[P1]` 签到 `loadFailed === true`（即使存在旧缓存 `status`）优先展示「重试 / 状态同步失败」并触发 `refresh()`，绝不按旧状态提交 `POST /points/checkin`
  - `[P1]` 新增卡内高对比度 `--avatar-action-color`（青铜浅色 `#4338ca` / 柔和 `#9a3412` / 墨韵 `#3730a3` / 深色 `#a5b4fc`，金卡浅色 `#78581f`），全主题 11px 操作文字均达到 WCAG AA (`>=4.5:1`)
  - `[P2]` 100ms 悬停开启等待期间（`pendingHoverOpen`）响应 `Escape` 与外部 `pointerdown` 并取消定时器
  - `[P2]` 触摸取消（`pointercancel` / `touchcancel`）与 `rootRef.onPointerEnter` 清除残留 `touch` 标记，不阻塞后续鼠标悬停
  - `[P2]` `ThemeMenu` 监听 `useIsMobileViewport()`，离开桌面断点时同步清除 `activeNavbarPopover`
  - `[P3]` 同步 `docs/handoffs/fix-avatar-hover-card-ux.contract.md` 关于 `pointsHistoryOpen` 登出清零 / 已登录切会话保留的措辞；区分统计格 `:hover` 与 `[data-active='true']` 样式；补齐全部 11 项回归单测
- 闭环修复二轮 GPT 独立复审全部剩余项 — `84e17f7e`：
  - `[P1]` 全四档四主题卡内 `--tc-muted` 对比度统一加固（含青铜柔和 `#6e4a32`、浅色 `#475569`、墨韵 `#4b5563`，以及银/金/铂金浅深色），常态与展开态均 `>=5.6:1`（超 WCAG AA `4.5:1`）
  - `[P1]` 整张卡片关闭时若订单或积分预览请求仍在途，同步设置 `invalidatedDuringFlight = true`，确保结算后保留 `dirty`、重开必然重新拉取（附回归单测）
  - `[P3]` 同步 `docs/handoffs/fix-avatar-hover-card-ux.contract.md` 范围条目中 `appStore.ts` 的 `pointsHistoryOpen` 措辞
- 闭环修复三轮 GPT 独立复审剩余项 — `e30ef280`：
  - `[P1]` 铂金档浅色操作/积分色调深至 `#134e42`（在短视口上滚叠加 `#b4d0c7` 上 5.82:1）、浅色 `--tc-muted` 至 `#2b4540`（6.31:1），深色铂金 `--tc-muted` 提亮至 `#b9d5ce`（在 `#324f4a` 上 5.73:1）、`--avatar-action-color` 至 `#a4e2d1`（6.11:1），并同步抬升金/银暗色冗余对比度
  - `[P3]` 对齐 `docs/handoffs/fix-avatar-hover-card-ux.contract.md` 范围条目与验收条目的 `pointsHistoryOpen` 完整表述
- 闭环修复四轮 GPT 独立复审最后 2 组青铜悬停对比度 — `14f1eaea`：
  - `[P1]` 青铜档 `--tc-points` 在浅色/墨韵调至 `#166534`（在 `#eaecfb` 上 6.07:1）、柔和调至 `#2c612c`（在 `#ffead7` 上 6.31:1），112/112 四档四主题浏览器状态全部达 WCAG AA (`>=4.5:1`)
- 按 Owner 追加批准实施「方案 3：布局瘦身 + 颜色收束」 — `5115748f`：
  - 卡片主体底色回归全站主题 `--color-surface`（原生融合 `light / dark / soft / ink`），移除浮层双线内框 `.tier-craft-mount-line`；四档东方等级色收束至头部轻晕染带 + 头像光环 + 印章 + 等级徽章 + 进度条；显式分离主题交互色 `--ac-action` 与等级头带色 `--ac-tier-accent`
  - 头部改为「左 52px 高清头像 + 右两行信息（昵称/印章/等级徽章 + 角色/签到加成）」紧凑横排 + 无外框轻量进度条；展开预览区改为通栏浅底局部滚动区（`max-h-[208px]` 完整容纳 3 条订单），收起总高从 `455px` 压至 `352.5px`，展开总高从 `725px` 压至 `591.5px`
  - 四档四主题实机对比度扫描 0 失败（最低 `6.24:1`）
- 闭环修复方案 3 增量复审全部 2 项 P1 与青铜印章细节 — `7be3a533`：
  - `[P1]` 在 `.avatar-card-preview` 作用域内为 `pointLogVisual`（入账/扣款/冻结/解冻）与 `RegistryPill`（待处理/处理中/争议中/已完成/信息）指定明暗高对比度语义色（浅色/柔和/墨韵与深色悬停叠加 10% 徽章底色均 `>=5.36:1`），不污染全站变量
  - 同步将 `.avatar-card-shell .avatar-seal-mark[data-tier='bronze']` 文字色收敛为 `var(--ac-muted)`，柔和青铜「素」印章对比度升至 `>6.5:1`
- 闭环修复方案 3 二轮复审最后 2 项 P1 — `855e12ca`：
  - `[P1]` 预览区 `--color-danger` / `--color-info` 调深至 `#991b1b` / `#1e40af`（墨韵悬停叠加 10% 徽章底色分别达 `5.78:1` / `6.15:1`）
  - `[P1]` 为 `.avatar-card-preview` 内 `RegistryPill` 字典加载失败时的 `.text-gray-500` 占位徽章补齐卡内 `var(--ac-muted)` / `var(--ac-pill-bg)` 高对比度覆盖

## 待完成
- GPT（High + Fast）在新 SHA 上复核全部 Finding 并给出最终结论（`APPROVE`）。
- 获得 Owner 授权后再 push / 开 PR。

## 已批准的设计决策
- 采用方案 A（顶栏头像原地不动 + 卡内独立头像）与卡内点击展开预览替代左侧悬停浮层 — Owner 2026-12-08 批准，`docs/handoffs/fix-avatar-hover-card-ux.contract.md`
- 保留唯一名为「个人中心」的触发按钮，卡内入口改用 `<Link to="/profile">` 以保住 Playwright strict-mode E2E 选择器 — `docs/handoffs/fix-avatar-hover-card-ux.contract.md` 验收条件 #1
- 铂金档印章统一为青玉 `#236355`，作用域限定在 `.avatar-card-shell` 下不影响 `ProfilePage` — `docs/handoffs/fix-avatar-hover-card-ux.contract.md` 验收条件 #2
- `pointsHistoryOpen` 仅在退出登录/会话失效（`!authState.user`）时清零，已登录切会话保留抽屉由 `ProfilePage` 重拉新会话流水 — `docs/handoffs/fix-avatar-hover-card-ux.contract.md` 验收条件 #5

## 风险与阻断
- 无阻断；完整真实库 E2E 留待 CI `CI OK` 门禁或 Owner 要求时运行。

## 验证记录
| 命令 | 结果（exit code） | revision |
|---|---|---|
| `npm test`（269 test files / 2179 tests） | PASS (0) | `612a79ff` |
| `npx vitest run src/components/UserAvatarHoverCard.test.tsx src/styles/tailwindVarOpacity.test.ts`（2 files / 13 tests） | PASS (0) | `855e12ca` |
| `npm run build`（`tsc -b && vite build`） | PASS (0) | `855e12ca` |
| `npm run test:architecture`（22 tests） | PASS (0) | `5115748f` |
| `npm run check:architecture` | PASS (0) | `855e12ca` |
| `npm run check:migrations` | PASS (0) | `5115748f` |
| Playwright 方案 3 四主题视觉截图与四档四主题实机对比度扫描（0 失败，最低 6.24:1） | PASS (0) | `5115748f` |

## 未运行 / 无法验证
- 完整端到端 `npm run e2e`（需 `TEST_DATABASE_URL` 与迁移/seed 测试库）与后端集成测试 — 本次仅改前端文件且不触碰数据库，留待 CI `CI OK` 门禁或 Owner 要求时运行。

## 下一步
- 由 GPT（High + Fast）对 `48601477..HEAD` 执行独立复审，核验全部 8 项 Finding 是否关闭并给出结论。
