# v4 3D 图标补齐、64px 简化版与明暗双套 4:3 微缩场景封面交接

- 分支：`feat/3d-icons-v4-diorama-covers`（基于 `develop@899a5758`）
- 视觉规范见 [`docs/specs/visual-icon-and-cover-guidelines.md`](../specs/visual-icon-and-cover-guidelines.md)。

## 交付资产总览（均由 `gpt-image-2.6` 生成，已逐张目视复核）

1. **UI 图标 `ui-icons/v4`（18 枚，36 个 WebP，共 271,694 字节）**：
   - 沿用 v3 全部 14 枚（逐字节继承），新增 4 枚 `1254×1254` 原生透明 RGBA 图标：`order-provisioning`（翡翠金边蓄能沙漏）、`order-refunded`（珊瑚红回旋箭头 + 星芒金币）、`status-forbidden`（钴蓝锁盾，与 404 `empty-search` 兄妹对齐）、`recharge-success`（跃币 + 翡翠勾标钱包）。
   - 来源清单：[`docs/assets/ui-icons-v4.json`](../assets/ui-icons-v4.json)。
2. **分类图标 `icons/v4`（15 枚，30 个 WebP，共 140,342 字节）**：
   - 扩展 `scripts/export-store-icons.py` 支持 `--source-64` 独立小尺寸源图覆写。
   - `invite-code`、`api-quota`、`ai-compute` 保留 v3 144px，64px 切换为极简粗轮廓源图；`learning-docs` 同步升级 144px 与 64px 为珊瑚橙书本，与 C6 知识生活暖珊瑚封面保持色系统一。
   - 来源清单：[`docs/assets/category-icons-v4.json`](../assets/category-icons-v4.json)。
3. **4:3 微缩场景封面 `presets/v4`（14 分类 × 明/暗双套 = 28 个 960×720 WebP，共 1,336,572 字节）**：
   - 扩展 `scripts/export-product-presets.py` 支持 `--dark-source` 与 6 大 `colorFamily` 语义分区（`violet-indigo` / `azure-cyan` / `emerald-gold` / `cobalt-lavender` / `berry-violet` / `coral-warm`），保留 4 张旧 `tech-dark` 兼容路径。
   - 全部 28 张 WebP 处于 29.9–68.3 KB（上限 120 KB），明暗构图与居中 1:1 安全裁切对齐。
   - 来源清单：[`docs/assets/product-presets-v4.json`](../assets/product-presets-v4.json)。

## 前端接线与动效

- **深色封面自动切换**：`src/data/productPresets.ts` 新增 `resolveThemedPresetImageUrl`，由 `SafeImage` 与预设选择器（`CategoryCoverField`、`ProductImageUploader`）在 `theme === 'dark'` 时自动切换为对应 `darkUrl`（兼容历史库内 `v2`/`v3` 预设 URL，不影响用户自传图与外链）。
- **4 枚新 UI 图标与 2 处空态补齐**：接入 `SuccessModal`（开通中 + 已退款）、`ForbiddenPage`（403）、`RechargeResult`（`credited` 入账庆祝视觉）、`AdminPage`（无后台权限）、`MerchantInventoryLogModal`（库存流水空态）；`resolveCategoryIcon` 为无 `iconKey` 的自定义新分类默认回落 3D `general-box`。
- **克制情绪动效**：`UiSpotIcon` 新增 `motion` 属性（`pop` / `float` / `pulse` / `nudge`），纯 CSS 实现且受 `prefers-reduced-motion: reduce` 保护；未签到时的 `CheckinCard` 使用 `nudge`，404/403 页级状态页使用 `float`，开通中沙漏使用 `pulse`，兑换成功/退款/充值入账使用一次性 `pop`。

## 验证记录（Node v22.23.1 / npm 10.9.8）

| 命令 | 结果 |
| --- | --- |
| 全量前端单测 `npm test`（285 文件 / 2322 用例）+ 修复 `CategorySlidingNav.test.tsx` 后复跑 14 个关联单测文件（137 用例） | 均退出 0 |
| `npm run build` | 退出 0 |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | 均退出 0 |
| `npm run lint` | 退出 0（0 errors，64 pre-existing warnings） |
| `git diff --check` | 退出 0 |
| 重复导出不带 `--force` 的 `v4` 不可变版本保护校验 | 均按预期返回退出码 1 |

- 未运行：浏览器 E2E、后端集成测试与远端 CI（本次仅涉及前端视觉素材、静态展示、导出脚本与文档，无后端或路由鉴权逻辑变更）。
- 尚未 push 或创建 PR（待 Owner 明确授权）。
