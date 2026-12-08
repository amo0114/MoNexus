# Handoff: fix-avatar-hover-card-ux

- Spec / 契约: `docs/handoffs/fix-avatar-hover-card-ux.contract.md`
- 审查记录: 方案 3 获 GPT 独立终审 `APPROVE`（`c6939d71`）；实体 VIP 等级卡（铂金方案 A「黛玉黑金」）增量改动获 GPT 独立复审 `APPROVE`（`12a912cc`，0 个 P0/P1/P2，1,800/1,800 浏览器文本样本通过 WCAG AA，唯一 P3 文档记录项已于本提交闭环）
- 写入负责人: Gemini（2026-12-08）
- 分支 / worktree: `fix/avatar-hover-card-ux` / `/root/projects/MoNexus-new`
- Base: `origin/develop@486014770471e6dcebd5bd2642cb24865489fe54`；已签核代码 revision: `12a912cc562d3a8689e7f526ac95da07297a3782`（工作区干净）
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
- 按 Owner 确认升级为「上卡下栏」顶部独立实体 VIP 等级卡（四档质感跃迁，铂金采用方案 A「黛玉黑金」）— `12a912cc`：
  - 外层浮层壳与下方统计/菜单/预览区维持全站原生主题底色 `--color-surface`，顶部内嵌独立圆角实体等级卡 `.avatar-vip-pass`：青铜「素笺」（随 light/soft/ink/dark 自适应纸感）→ 银卡「影青冷银」（暗黑为午夜冷银）→ 金卡「泥金鎏金」（暗黑为暗黑黑金）→ 铂金「黛玉黑金」（四主题统一黑玉金边实体牌）
  - 铂金档印章在顶栏触发器小印与展开卡内印章统一为古法朱砂印 `#a82c2d`（严格限定于 `UserAvatarHoverCard` 作用域，不改动 `tierCraft.css` 与 `ProfilePage`）；同时覆盖深色银卡印章选择器优先级（`#436782` 底 / `#f4f8fb` 字）
  - 等级卡内部文案、最高阶标识、等级失败重试按钮均切换为 `--ac-pass-*` 独立令牌，避免浅色主题下黑玉铂金卡内文字对比度跌落；16 组（4 档 × 4 主题）实机 Chromium 180 项对比度审计 0 失败（最低 `5.62:1`），收起高 `354.8px`、展开高 `527.3px`
  - GPT（High + Fast）在 `12a912cc` 上完成独立复审并给出 `APPROVE`（0 个 P0/P1/P2；1,800/1,800 浏览器文本样本通过 WCAG AA `>=4.5:1`，VIP 卡最低 `5.62:1`、首次加载失败重试 `6.36:1`、下方操作与预览区最低 `4.74:1`）

## 待完成
- 获得 Owner 明确授权后执行 `git push` 并创建面向 `develop` 的 PR（附 `run-e2e` 标签以触发完整 CI 与浏览器 E2E）。

## 已批准的设计决策
- 采用方案 A（顶栏头像原地不动 + 卡内独立头像）与卡内点击展开预览替代左侧悬停浮层 — Owner 2026-12-08 批准，`docs/handoffs/fix-avatar-hover-card-ux.contract.md`
- 保留唯一名为「个人中心」的触发按钮，卡内入口改用 `<Link to="/profile">` 以保住 Playwright strict-mode E2E 选择器 — `docs/handoffs/fix-avatar-hover-card-ux.contract.md` 验收条件 #1
- 桌面端头像悬浮卡采用「顶部独立实体 VIP 等级卡 + 下方纯净主题操作区」（铂金采用方案 A「黛玉黑金」配古法朱砂印 `#a82c2d`），作用域严格限定在 `UserAvatarHoverCard` 下不影响 `ProfilePage` — Owner 2026-12-08 确认，`docs/handoffs/fix-avatar-hover-card-ux.contract.md` 验收条件 #2
- `pointsHistoryOpen` 仅在退出登录/会话失效（`!authState.user`）时清零，已登录切会话保留抽屉由 `ProfilePage` 重拉新会话流水 — `docs/handoffs/fix-avatar-hover-card-ux.contract.md` 验收条件 #5

## 风险与阻断
- 无阻断；完整真实库 E2E 留待 CI `CI OK` 门禁或 Owner 要求时运行。

## 验证记录
| 命令 | 结果（exit code） | revision |
|---|---|---|
| `npm test`（269 test files / 2183 tests） | PASS (0) | `12a912cc`（提交前同源工作区，之后仅修正深色银卡印章 CSS 与文档） |
| `npx vitest run src/components/UserAvatarHoverCard.test.tsx src/App.navigation.test.tsx src/styles/tailwindVarOpacity.test.ts src/pages/ProfilePage.logout.test.tsx`（4 files / 23 tests） | PASS (0) | `12a912cc`（含 GPT 独立复跑） |
| `npm run build`（`tsc -b && vite build`） | PASS (0) | `12a912cc`（含 GPT 独立复跑） |
| `npm run test:architecture`（22 tests） | PASS (0) | `12a912cc` |
| `npm run check:architecture` | PASS (0) | `12a912cc` |
| `npm run check:migrations` | PASS (0) | `12a912cc` |
| `git diff --check` | PASS (0) | `12a912cc`（含 GPT 独立复跑） |
| Playwright 16 组（4 档 × 4 主题）实机截图与 180 项 WCAG AA 对比度审计（0 失败，最低 `5.62:1`） | PASS (0) | `12a912cc` |
| GPT 独立 Chromium 1,800 文本样本审计（四档 × 四主题 × 失败态 × 悬停态 × 短视口滚动，0 失败） | PASS (0) | `12a912cc` |

## 未运行 / 无法验证
- 完整端到端 `npm run e2e`（需 `TEST_DATABASE_URL` 与迁移/seed 测试库）与后端集成测试 — 本次仅改前端文件且不触碰数据库，留待 CI `CI OK` 门禁或 Owner 要求时运行。

## 下一步
- 等待 Owner 明确授权后推送 `fix/avatar-hover-card-ux` 并创建面向 `develop` 的 PR。
