# MoNexus 图标分层、色彩语义与封面视觉规范（v4）

本文档定义 MoNexus 前端的 3D 视觉资产与 Lucide 线性图标的使用边界、6 大分类色彩语义、明/暗双套 4:3 微缩封面机制及克制动效规范。

## 1. 图标语言分层（3D vs Lucide 线性）

| 视觉层级 | 使用体系 | 适用位置 | 禁止混用规则 |
| :--- | :--- | :--- | :--- |
| **营销 / 情绪 / 导航主入口** | **3D 透明 WebP**（`CategoryIcon` / `UiSpotIcon`） | 商城分类栏、全页状态页（404 / 403）、兑换结果弹窗（开通中 / 成功 / 已退款）、充值入账成功页、签到/排行/邀请/商家入驻卡片、面向用户或商家的空状态 | 不得放入按钮内联前缀、表单校验、高密度数据表单元格 |
| **功能 / 工具 / 表格操作** | **Lucide 线性图标** | 全局导航操作、按钮、输入框、Toast、筛选条、下拉菜单、**管理后台高密度数据表空态**（审计/风控/对账/导出等） | 3D 图标加载失败时，统一以对应的 Lucide 图标作为无闪烁回退（`fallbackIcon`） |

## 2. 分类 6 大色彩语义族（v4）

14 个平台分类收敛到 6 组色彩分区，图标主色与 4:3 封面光棚色系绑定，帮助用户在商城浏览时快速形成视觉分区心智：

| 色族 Key (`colorFamily`) | 语义分区 | 浅色光棚主调 | 深色暗棚主调（对齐 `--color-surface: #161629`） | 归属分类 |
| :--- | :--- | :--- | :--- | :--- |
| `violet-indigo` | 智算科技 | 浅丁香雾紫 `#EAE4FF` | 深靛黑 `#15132B` + 紫青辉光 | `ai_compute`、`api_quota` |
| `azure-cyan` | 云网工程 | 冰薄荷浅蓝 `#DFF4FF` | 深海夜蓝 `#101B2E` + 青蓝辉光 | `network_node`、`cloud_service`、`dev_toolbox` |
| `emerald-gold` | 权益金融 | 柔玉浅薄荷 `#DEF8EC` | 深松墨绿 `#0F211D` + 暖金辉光 | `membership`、`team_privilege`、`recharge_card` |
| `cobalt-lavender` | 社群通行 | 柔雾蓝紫 `#E6E9FF` | 深暮蓝紫 `#161630` + 淡紫辉光 | `shared_account`、`invite_code` |
| `berry-violet` | 玩乐创意 | 樱花柔粉紫 `#F6E2FF` | 深莓紫黑 `#1F122B` + 霓虹粉紫光 | `gaming`、`design_assets` |
| `coral-warm` | 知识生活 | 柔杏奶油 `#FFECE0` | 深暖咖黑 `#23181C` + 暖橘柔光 | `learning_docs`、`general_box` |

## 3. 4:3 场景化微缩封面与深色模式适配

- **构图规则**：所有 `3d-fresh` 预设封面采用 **1 主角（居中 1:1 安全区）+ 2~3 互动配角（左右纵深）** 的 4:3 微缩场景，导出为 `960×720` WebP 且单张严格 `< 120 KB`。
- **明暗双套自动切换**：每套预设在 `public/assets/presets/<version>/` 同时提供 `preset_<id>.webp`（浅色/暖色/墨韵主题）与 `preset_<id>_dark.webp`（深色主题）。
  - 业务层持久化的仍是规范浅色路径 `preset.url`。
  - `SafeImage` 与预设选择器经 `resolveThemedPresetImageUrl(src, theme)` 在 `theme === 'dark'` 时自动切换为对应 `darkUrl`（同时兼容历史库内存储的 `v2`/`v3` 预设 URL 与 `blueprint-v1` 科技图解预设）；商家自定义上传图与外链保持原样透传。
- **双风格预设并存**：
  - `3d-fresh`（`public/assets/presets/v4/`）：14 类明/暗微缩 3D 场景封面。
  - `tech-blueprint`（`public/assets/presets/blueprint-v1/`）：14 类具象等距科技图解封面（`800×600` WebP，单张 `< 120 KB`，亮暗同构图一键自适应；来源清单见 `docs/assets/product-presets-blueprint-v1.json`），在 `ProductImageUploader` 与 `CategoryCoverField` 中提供「全部 / 科技图解 / 3D 清新 / 暗黑概念」风格筛选。
- **导出命令**：
  ```bash
  python3 scripts/export-product-presets.py \
    --source <light-png-dir> \
    --dark-source <dark-png-dir> \
    --version v4 \
    --model gpt-image-2.6
  ```

## 4. 小尺寸（64px）简化版图标策略

- 桌面端分类胶囊实际渲染 `22–28px`（加载 `src64`）。对内部结构过密的图标（`invite-code`、`api-quota`、`ai-compute`、`learning-docs`），通过 `export-store-icons.py --source-64 <dir>` 单独导出极简粗轮廓源图，避免 144px 直接缩小后发糊。
- 新建自定义分类在未显式指定 `iconKey` 时，`resolveCategoryIcon` 默认回落至 3D `general-box`（网络失败时回退 Lucide `Package`）。

## 5. 克制情绪动效规范（`UiSpotIcon motion`）

所有动效基于静态 WebP + 纯 CSS `transform/opacity`（定义于 `src/styles/60-motion-system.css`），**零额外动画文件体积**，并在 `@media (prefers-reduced-motion: reduce)` 下强制关闭：

| `motion` 值 | 适用锚点 | 行为说明 |
| :--- | :--- | :--- |
| `pop` | 兑换成功 `order-success`、充值入账 `recharge-success`、已退款 `order-refunded` | 一次性弹簧入场后静止，不循环抖动 |
| `pulse` | 异步开通中静态回退（若有动画 WebP 则改用 `<picture>`） | 温和慢呼吸微摆，传达正在处理 |
| `float` | 全页级 404 / 403 状态页 | 3.6s 极缓上下漂浮（列表内紧凑空态保持 `none`） |
| `nudge` | 每日签到 `checkin-calendar`（仅未签到态） | 每 4.6s 轻晃提示一次，签到完成后自动切换 `none` |
| `none`（默认） | 分类栏、商品网格、列表空态、已接 Animated WebP 的 `order-provisioning` | 保持静止（或仅播放内部动画 WebP），减少重叠加动画 |

### Animated WebP 规范（v5）

- 仅对确实需要内部零件运动的关键状态（当前为 `order-provisioning` 翡翠流沙沙漏）提供 Animated WebP，位于 `public/assets/ui-icons/<version>/animated/{192,96}/<key>.webp`（单文件 `< 120 KB`，每帧四角 `alpha = 0`）。
- `UiSpotIcon` 通过 `<picture>` + `<source media="(prefers-reduced-motion: reduce)" />` 原生回退至静态 WebP。

## 6. 三层卖家身份区分规范（平台自营 / 平台合作伙伴 / 其他入驻商家）

- **商品卡片（12–14px 密集场景用清晰矢量 + 色块，不用 14px 3D 栅格图）**：
  - **平台自营**：卡片顶部 `2px` 品牌主色眉线 + 实底高对比品牌色 `平台自营` 胶囊（`Building2` 图标，四主题 WCAG AA ≥4.5:1）。
  - **平台合作伙伴**：内容区固定一行展示商家名 + 浅品牌色细边 `平台合作伙伴` 胶囊（`Handshake` 图标 + 非担保说明 tooltip）。**严禁**使用盾勾、金勾、蜡封、奖章等认证/担保隐喻，严格遵守 `SPEC-MERCH-001 §8.3`。
  - **其他入驻商家**：内容区中性灰 `Store` + 商家名，全端可见，释放封面右下角完整呈现 4:3 微缩场景。
- **详情页（PDP）**：平台自营复用四主题 Ledger Knot 品牌标（`Logo`）+ 实底 `平台自营` 标；商家身份区不使用 `ShieldCheck` 装饰。
- **商城卖家范围筛选与空状态（18–72px）**：工具栏支持 `全部卖家 / 平台自营 / 平台合作伙伴 / 其他商家` 服务端筛选（`sellerScope` 参与游标哈希绑定），搭配 3D 图标 `seller-platform`、`seller-partner`、`merchant-shop` 呈现。
