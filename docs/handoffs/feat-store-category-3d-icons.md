# 组合 B + 风格 1 交接

- 契约见 [组合 B + 风格 1](feat-store-category-3d-icons.contract.md)。
- 2026-12-10 由实现子代理负责本地写入。分支 `feat/store-category-3d-icons`，工作区 `/root/projects/MoNexus-new`。
- 核对起点 `ab80ac94d91fafb24d8b7e7ef4159684b0f7a220`。以下结果对应该提交加本任务的未提交改动。

## 交付文件

- 素材。 `public/assets/presets/v2/` 中 8 个 WebP，`public/assets/ui-icons/v2/{192,96}/` 中 16 个 WebP。来源、尺寸、体积和 SHA-256 见 [封面清单](../assets/product-presets-v2.json) 和 [UI 图标清单](../assets/ui-icons-v2.json)。
- 导出。 `scripts/export-product-presets.py`、`scripts/export-store-icons.py`。
- 数据。 `src/data/{productPresets,uiIcons}.{ts,json}`、`src/data/productPresets.test.ts`。
- 组件。 `ProductImageUploader.tsx`、`CategoryCoverField.tsx` 及各自单测，`CategoryFormDialog.test.tsx`、`UiSpotIcon.test.tsx`。
- 页面。 `NotificationsPage.tsx`、`recharge/RechargeHistory.tsx`、`recharge/RechargeCheckout.tsx`、`SupportTicketPage.tsx`、`MerchantSupportPage.tsx`，及 `NotificationsPage`、`RechargePage`、`SupportTicketPage`、`MerchantSupportPage` 单测。

分类静态封面沿用 `PlatformMediaRef` 和服务端 `/assets/` 校验。商品上传器继续导出 `PRODUCT_IMAGE_PRESETS`，两端从同一份数据取图。检查确认 4 个旧封面文件和 UI v1 字节不变，UI v2 中继承自 v1 的 10 个 WebP 与源文件逐字节一致。

## 视觉自检

- 已查看任务 scratch 目录中的 `combo-b-raw/qa_8_covers.png` 和 `combo-b-raw/qa_3_ui_icons_checkerboard.png`。8 个封面在 4:3 与 1:1 中主体均完整，3 个透明图标在 160 px 棋盘格、Ink 和 Dark 表面无明显残留圆底或边缘溢色。钱包与铃铛使用重绘后重新抠图的版本。耳机的内侧留空保留透明。

## 验证记录

Node v22.23.1，npm 10.9.8。npm 命令在包含当前工作区源码和资产的 scratch 快照执行，从而避开 Vite 的本地环境文件加载。

| 命令 | 退出码与结果 |
|---|---|
| `npm test -- <下方文件列表> --maxWorkers=4` | 0，17 个文件 / 203 项通过 |
| `npm run build` | 0，Vite 报告部分 bundle 超过 500 KB |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | 0 |
| `npm run lint` | 0，0 错误、64 条警告 |
| `git diff --check` | 0 |

```bash
npm test -- src/data/productPresets.test.ts src/components/catalog/CategoryCoverField.test.tsx src/components/catalog/categoryManager/CategoryFormDialog.test.tsx src/components/catalog/AdminCatalogWorkflows.test.tsx src/components/merchant/ProductImageUploader.test.tsx src/components/ui/UiSpotIcon.test.tsx src/pages/NotificationsPage.test.tsx src/pages/RechargePage.test.tsx src/pages/recharge src/pages/SupportTicketPage.test.tsx src/pages/MerchantSupportPage.test.tsx src/pages/merchant/ProductEditPage.test.tsx src/api/catalog.test.ts src/styles/tailwindVarOpacity.test.ts --maxWorkers=4
```

原图和输出逐项核对 SHA-256、文件体积、尺寸和透明度。构建产物包含全部 24 个 WebP 且字节一致。独立临时目录验证预设导出首次运行退出 0、无 `--force` 重写同版退出 1、带 `--metadata --force` 扩充退出 0。

## 独立复核与收口

- 2026-12-10 上游会话已独立审阅 `qa_8_covers.png`（8 张 4:3 / 1:1 居中裁切封面，24.4–36.6 KB）、`qa_3_ui_icons_checkerboard.png`（3 张透明 3D UI 图标在 160px 棋盘格及 Ink / Dark 表面均无残边或堵孔）与全部代码 diff，并在当前工作区（Node v22.23.1 / npm 10.9.8）复跑通过 11 个单测文件 / 106 项用例、`npm run build`、架构/迁移检查及 `npm run lint`（均退出 0）。
- 未运行浏览器 E2E、后端集成测试与 GitHub CI；尚未 push 或创建 PR（待 Owner 授权）。
