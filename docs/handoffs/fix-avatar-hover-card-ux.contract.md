# Task Contract: fix-avatar-hover-card-ux

- **Owner 批准来源与日期**：Owner 于 2026-12-08 在当前会话明确批准按交叉排查推荐方案实施，并于同日先后确认「方案 3（布局瘦身 + 颜色收束）」及在对比对照图后确认升级为「顶部独立实体 VIP 等级卡（四档质感跃迁，铂金采用方案 A「黛玉黑金」）+ 下方纯净主题操作区」，由 Gemini 单写实施 + Playwright 实机验证、GPT（High + Fast）方案复核 + 独立 Diff 审查门禁。
- **目标**：重构桌面端顶栏「头像悬浮岛」（`UserAvatarHoverCard`）交互、视觉几何、数据新鲜度与可访问性，彻底解决头像飞移导致点击落空/闪退/撞击顶栏胶囊、左侧悬停二级浮层跨列劫持、触屏/键盘不可用、数据陈旧与进度口径不一致等体验缺陷。

## 范围

### 允许修改的路径
- `src/lib/tierProgress.ts`（新建：共享等级区间进度计算）
- `src/components/profile/ExperienceProgressBar.tsx`（复用共享进度计算，不改变现有视觉与测试行为）
- `src/stores/appStore.ts`（退出登录或会话失效时重置 `pointsHistoryOpen`；已登录切会话保留抽屉并由 `ProfilePage` 按新会话重拉流水；任意身份/会话切换重置 `activeNavbarPopover`）
- `src/components/ThemeToggle.tsx`（接入 `activeNavbarPopover` 互斥）
- `src/components/UserAvatarHoverCard.tsx`
- `src/components/UserAvatarHoverCard.css`
- `src/components/UserAvatarHoverCard.test.tsx`
- `src/components/ThemeToggle.test.tsx`（如需要补充互斥单测）
- `docs/handoffs/fix-avatar-hover-card-ux.contract.md`
- `docs/handoffs/fix-avatar-hover-card-ux.md`

### 禁止修改的路径
- 后端代码、数据库迁移、CI 工作流、Docker/部署配置、`e2e/` 现有断言、`src/styles/tierCraft.css` 对个人中心 `.avatar-seal-mark` 的全局样式。

## 非目标
- 不改动移动端导航抽屉（`MobileNavDrawer`）、底部 `BottomTabBar` 或移动端灵动岛通知（`OrderSuccessIsland` / `FavoriteIsland` 等）。
- 不新增后端接口。

## 验收条件

1. **现有测试与 E2E 选择器契约 100% 保留**：
   - `getByRole('button', { name: '个人中心', exact: true })` 在卡片**闭合态与展开态下**均唯一匹配顶栏头像触发按钮（匹配数为 1），且内部包含头像 `<img>`（兼容 `e2e/profile-avatar.spec.ts:22`）。
   - 卡内「个人中心」入口使用 `<Link to="/profile">个人中心</Link>`（`role="link"`），卡内展示头像位于触发按钮之外。
   - 鼠标点击顶栏头像触发按钮直达 `/profile`（无论卡片是否已因悬停展开，兼容 `e2e/notification-realtime.spec.ts:650-651`）。
   - 聚焦顶栏头像触发按钮立即展开卡片，可直接点击「退出登录」（兼容 `src/App.navigation.test.tsx:113-114`）。
2. **方案 A + 上卡下栏实体 VIP 等级卡布局与主题融合**：
   - 顶栏头像触发按钮原地锚定，无 `-translate-x` / `translate-y` / `scale-[1.48]` 飞移，无 `hover:scale-105` 热区越界；不遮挡顶栏相邻积分/充值胶囊，顶栏右侧无留白缺口。
   - 外层浮层壳与下方统计/菜单/预览区遵循全站主题 `--color-surface`（原生融合 `light / dark / soft / ink` 四套主题），取消浮层内 `.tier-craft-mount-line` 双线套框；顶部内嵌独立圆角实体等级卡 `.avatar-vip-pass` 拉开四档尊享质感（青铜「素笺」→ 银卡「影青冷银」→ 金卡「泥金鎏金」/深色「暗黑黑金」→ 铂金方案 A「黛玉黑金」黑玉金边实体牌）。
   - 等级卡内部采用「左头像（`size={48}` 高清独立肖像 + 尊享光环）+ 右信息（昵称/印章/等级徽章 + 角色/签到加成）」紧凑横排，下方紧贴等级进度条；卡内预览区改为无外框通栏浅底抽屉并设独立局部滚动限高，保持整卡紧凑轻盈。
   - 铂金档印章在头像卡收起态小印与展开态卡内印章统一为古法朱砂印 `#a82c2d`（样式覆盖限定于 `UserAvatarHoverCard` 作用域，不影响 `ProfilePage`）。
   - 主卡限制最大高度并支持内部滚动（`max-h-[calc(100dvh-5.5rem)] overflow-y-auto overscroll-contain`），短视口下「退出登录」可滚动到达并激活。
   - 四档×四主题下卡内全部文字（含等级卡主副文案、最高阶标识、失败重试按钮、下方操作色、积分色与预览区语义徽章/流水金额）均满足 WCAG AA 对比度（`>=4.5:1`）。
3. **输入、焦点、触屏与顶栏浮层互斥**：
   - 触屏指针（`pointerType === 'touch'`）：依据 `pointerdown` 时记录的展开前状态判断——首次点按展开卡片且不跳转；卡片已展开时再次点按触发器跳 `/profile`（或关闭/点卡内链接跳 `/profile`）。
   - 键盘 `Escape` 关闭卡片并归还焦点给触发按钮，同时抑制该次程序回焦重新展开卡片；所有关闭路径（Escape / 外部点击 / blur / 导航）先清理全部定时器。
   - 鼠标离开卡片时，若当前键盘焦点仍在卡片内或卡片由触屏点开，不自动关闭；`md` 视口缩至 `<md` 再恢复不残留异常展开态。
   - 与 `ThemeMenu` 互斥（统一 `z-50`）：主题菜单显式打开时，鼠标被动悬停头像不抢占焦点也不关闭主题菜单；显式交互（点击/聚焦/触屏点按）或打开主题菜单时互相关闭。
4. **卡内预览区替代左侧悬停浮层**：
   - 移除左侧悬停二级浮层（`right-full`），点击「积分」或「进行中订单」统计格在主卡内部展开/切换/收起对应预览区；无跨列劫持、无对角死区、无双处高亮。
   - 两个统计格各自声明 `aria-expanded` 与 `aria-controls`，收起后预览 DOM 卸载退出 Tab 顺序；预览区异步状态声明 `aria-live="polite"`。
   - 「最近订单」单条订单点击跳转 `/orders?focus=${order.id}`；「查看全部」跳转 `/orders`；「积分明细」行直达 `/profile` 并打开积分流水抽屉。
5. **数据新鲜度、会话隔离、进度口径与签到状态**：
   - 等级、订单预览、积分预览全部按完整 `sessionScopeKey`（覆盖同用户换会话）和每资源独立请求序号隔离；旧响应与旧 `finally` 不污染当前状态。
   - 订单预览在重开失效、`orderAttentionCount` 变化、收到 `buyer.orders` 或 `all.visible` 时标记失效；积分与等级在 `user.points` 变化或 `all.visible` 时标记失效；未展开预览仅标脏延后到下次展开时拉取，合并重复在途请求；失败态提供原位「重试」按钮。
   - 等级进度条与 `ExperienceProgressBar` 共享同一当前等级区间进度算法，并具名 `role="progressbar"`（0–100 语义）。
   - 签到统计格完整反映共享 `status` / `busy` / `loadFailed` / `claimable` / `refresh`：待领奖优先进签到弹窗，加载中/失败/提交中状态清晰不误导、提交中禁用连点。
   - `appStore` 在退出登录/会话失效（`!authState.user`）时重置 `pointsHistoryOpen: false`（已登录状态下直接切换会话时保留抽屉并由 `ProfilePage` 按新会话重拉流水，兼容 `ProfilePage.logout.test.tsx:235`）；任何身份或会话切换均同步重置 `activeNavbarPopover: null`。

## 授权边界
- 未经 Owner 明确授权，不执行 `git push`、不创建/合并 PR、不操作 `master` 或修改生产/CI 配置。
