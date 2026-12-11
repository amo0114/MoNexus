# 14 类「具象等距科技图解（亮 / 暗双生）」封面库交接

- 分支：`feat/tech-blueprint-covers`（基于 `origin/develop@4d707344`）
- 规范同步更新：[`docs/specs/visual-icon-and-cover-guidelines.md`](../specs/visual-icon-and-cover-guidelines.md)
- 资产溯源清单：[`docs/assets/product-presets-blueprint-v1.json`](../assets/product-presets-blueprint-v1.json)

## 1. 视觉资产（`public/assets/presets/blueprint-v1/`）

- 全部 14 个平台类目 × 亮/暗双生 = **28 张 `800×600` WebP**（`gpt-image-2.6` 具象等距工程图解，共 `1,181,080` 字节，单张均 `< 120 KB`，严格零文字/零数字/零水印/零盾牌或对勾）：
  - `bp_network_node`、`bp_shared_account`、`bp_recharge_card`、`bp_invite_code`、`bp_api_quota`、`bp_learning_docs`、`bp_gaming`、`bp_design_assets`、`bp_team_privilege`、`bp_general_box`、`bp_ai_compute`、`bp_cloud_service`、`bp_membership`、`bp_dev_toolbox`。
- 亮/暗两版严格保持同一物件与 30° 等距构图，在深色模式下实现无缝暗棚切换。

## 2. 前端接入

- `src/data/productPresets.json` & `src/data/productPresets.ts`：
  - 新增 `style: 'tech-blueprint'` 及 `PRESET_STYLE_FILTERS`（`全部 / 科技图解 / 3D 清新 / 暗黑概念`）。
  - 扩展 `PRESET_URL_RE` 以支持 `blueprint-v1` 目录路径，`SafeImage` 与预设选择器经 `resolveThemedPresetImageUrl` 在 `theme === 'dark'` 时自动切换至 `_dark.webp`。
- `src/components/merchant/ProductImageUploader.tsx` & `src/components/catalog/CategoryCoverField.tsx`：
  - 预设面板新增风格筛选胶囊（默认 `全部`，一键切到 `科技图解` 查看 14 类新图解封面），兼容既有测试与持久化路径（`/assets/presets/blueprint-v1/...` 满足服务端 `/assets/` 静态白名单）。
- 单测同步覆盖：`src/data/productPresets.test.ts`、`src/components/merchant/ProductImageUploader.test.tsx`、`src/components/ui/SafeImage.test.tsx`。
