# v3 图标重绘交接

- 任务范围见 [重绘契约](avatar-alignment-and-3d-icons-v3.contract.md)。2026-12-10 由 T3 设计子代理负责本地素材写入，复核交回上游。
- 分支 `feat/avatar-alignment-and-3d-icons-v3`，工作树 `/root/projects/MoNexus-new`。验证基于 `8a7e990f5b677a95a9dbc39aed079cb26b08f8b5` 加本次未提交改动。
- 导出 6 个 WebP，SHA-256 和字节数见 [分类来源清单](../assets/category-icons-v3.json) 和 [UI 来源清单](../assets/ui-icons-v3.json)。从 `b2677d00` 提取前端 v2 清单作为继承来源，44 个继承的 WebP 与 v2 逐字节相同。
- 三张 `1254 × 1254` 原图均有原生透明通道。六张 WebP 外圈和四角的 alpha 都为 0。实际查看了 `qa_v3_gpt26_icons.png` 和 `qa_v3_compare_nb_vs_gpt26.png`，亮暗底无可见色边、地面投影或被填实的间隙。趋势图采用第二版，去掉了额外闪光装饰。Nano Banana 大图备份在任务 scratch 的 `nb-v3-backup/`。

## 验证记录

| 命令 | 结果 |
| --- | --- |
| `python3 scripts/export-store-icons.py --kind category … --version v3 --model gpt-image-2.6 --force` | 退出 0，15 枚分类图标 |
| `python3 scripts/export-store-icons.py --kind ui … --version v3 --model gpt-image-2.6 --force` | 退出 0，10 枚 UI 图标 |
| `npm test -- src/data/categoryIcons.test.ts src/components/ui/UiSpotIcon.test.tsx` | 退出 0，2 个文件共 14 项通过 |
| `npm run build` | 退出 0，Vite 报告混用静态与动态导入和超 500 KB chunk |
| `git diff --check` | 退出 0 |

Node v22.23.1 / npm 10.9.8。前端测试和构建运行于 scratch 快照，v3 资产和前端清单已与工作树逐字节核对。本次未涉及浏览器旅程、后端或部署，未运行相应套件和 CI。

## 独立复核与收口

- 2026-12-10 上游已独立审阅 `qa_v3_gpt26_icons.png`、`qa_v3_compare_nb_vs_gpt26.png` 及全部 provenance diff，并在实际工作区（Node `v22.23.1` / npm `10.9.8`）复跑通过 4 个关联单测文件（27 项用例）、`npm run build`、架构/契约/迁移检查及 `npm run lint`（均退出 0）。
- 尚未 push 或创建 PR（待 Owner 授权）。

## Option C 扩展（2026-12-10）

- T3 实施子代理在 `b08b55f75834a35e147908c194df110fcc41377c` 的本地工作树完成扩展，待上游复核。范围见[重绘契约](avatar-alignment-and-3d-icons-v3.contract.md)。
- [UI 来源清单](../assets/ui-icons-v3.json)收录 13 枚图标。8 枚 v2 图标与原 WebP 逐字节相同，原有两枚 v3 图标的 WebP 与 HEAD 相同，新增三枚使用 `gpt-image-2.6` 原生透明 PNG。六个新增 WebP 的整圈 alpha 均为 0。原始 PNG 的边缘最大 alpha 为 1。
- [封面来源清单](../assets/product-presets-v3.json)收录 14 张 960×720 的清爽 3D 封面，总计 453,134 字节。其中 8 张逐字节继承 v2，6 张新增封面均小于 120 KB。四张旧暗色封面保留原路径。
- 视觉复核了任务 scratch 中的 `qa_option_c_3_ui_icons.png` 与 `qa_option_c_6_covers.png`。图标在深浅底和 64、44、24 px 下边缘清晰，4:3 和 1:1 居中裁剪均完整呈现主体。
- 商家入驻的治理版状态也使用店面图标，并保留原状态 Lucide 回退。第四处复用选择已登录商品详情 404，与全局 404 共用搜索图标。

### 本次验证

所有 npm 命令均使用 `nvm use 22`（Node v22.23.1 / npm 10.9.8），针对上述 SHA 加未提交改动。

| 命令 | 结果 |
| --- | --- |
| `npm test -- src/components/ui/UiSpotIcon.test.tsx src/data/productPresets.test.ts src/data/categoryIcons.test.ts src/components/profile/InviteCard.test.tsx src/pages/MerchantApplyPage.test.tsx src/components/merchant/MerchantApplicationStatus.test.tsx src/components/merchant/ProductImageUploader.test.tsx src/components/catalog/CategoryCoverField.test.tsx src/components/catalog/categoryManager/CategoryFormDialog.test.tsx src/pages/RechargePage.test.tsx src/components/AnnouncementCenter.test.tsx src/components/ui/StatusPage.test.tsx src/pages/ProductDetailPage*.test.tsx` | 退出 0，18 个文件、183 项通过 |
| `npm run build` | 退出 0，Vite 报告混用静态与动态导入、chunk 超出 500 KB |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | 各退出 0 |
| `npm run lint` | 退出 0，64 条警告 |
| `git diff --check` | 退出 0 |

两份导出器和 scratch 内的 `option-c-raw/work/verify_assets.py` 均退出 0。重复向既有 `presets/v3` 执行导出时，脚本按预期以退出码 1 拒绝覆盖。浏览器 E2E、后端集成和远端 CI 未运行，本轮验收范围为本地素材与前端改动。

### 上游独立复核与收口

- 2026-12-10 上游已独立审阅 `qa_option_c_3_ui_icons.png`、`qa_option_c_6_covers.png` 及全部前端接线 diff，并在当前工作区（Node `v22.23.1` / npm `10.9.8`）复跑通过 15 个关联单测文件（160 项用例）、`npm run build`、架构/契约/迁移检查及 `npm run lint`（均退出 0）。
- 尚未 push 或创建 PR（待 Owner 授权）。

## 兑换成功徽章（2026-12-11）

- T3 实施子代理在 `fc9187dbe95912011f52734ccbe4cad9168a278b` 的本地工作树完成[兑换成功徽章契约](avatar-alignment-and-3d-icons-v3.contract.md#兑换成功徽章)，待上游复核。`SuccessModal` 的 `!showSpinner && !refunded` 分支显示 72 px 徽章，沿用测试标记及 Lucide 回退。
- [UI 来源清单](../assets/ui-icons-v3.json)收录 14 枚图标。16 个继承 WebP 与 `b2677d00` 逐字节一致，新增来源条目记录 `gpt-image-2.6` 和 `native-alpha`，原有 13 个条目与 HEAD 相同。
- 委派指定 scratch 下的 `option-c-raw/ui/order-success.png` 为 1254 × 1254 RGBA，946,249 字节。服务商原始响应保存在 `option-c-raw/work/order-success-provider-2.png`。导出用 PNG 将最外圈的 16 个 alpha=1 像素归零，RGB 和内部 alpha 逐像素一致。192 px / 96 px WebP 分别为 11,944 / 4,932 字节，原图及两档 WebP 整圈 alpha 均为 0。
- 已查看 `qa_order_success.png` 的 200 px 深色棋盘格、Ink 浅色、深色和 72/48/24 px 样本，边缘无可见色边。

| 命令 | 结果 |
| --- | --- |
| `python3 scripts/export-store-icons.py --kind ui --version v3 --model gpt-image-2.6 --force --source <scratch>/option-c-raw/work/order-success-export --base-manifest <scratch>/option-c-raw/work/order-success-base-ui-icons.json` | 退出 0，14 枚图标，28 个 WebP |
| `python3 <scratch>/option-c-raw/work/verify_order_success.py <scratch>` | 退出 0 |
| `npm test -- src/components/ui/UiSpotIcon.test.tsx src/components/SuccessModal.test.tsx src/components/SuccessModal.session.test.tsx` | 退出 0，3 个文件共 33 项通过 |
| `npm run build` | 退出 0，Vite 报告混用静态与动态导入及 chunk 超出 500 KB |
| `git diff --check` | 退出 0 |

前端单测与构建使用 Node v22.23.1 / npm 10.9.8。浏览器 E2E、后端集成与 CI 不在本次素材及前端展示验证范围内。工作树留给上游复核。

### 上游独立复核与弱网占位增强

- 2026-12-11 上游已独立审阅 `qa_order_success.png` 及全部 diff，并为 `CategoryIcon.tsx` 与 `UiSpotIcon.tsx` 补充了弱网加载中即时 SVG 占位与加载完成平滑淡入（`useLayoutEffect` 检测已命中缓存的 `img.complete && naturalWidth > 0`，缓存命中零闪烁，遵循 `motion-reduce:transition-none`），补齐 `CategoryIcon.test.tsx` 与 `UiSpotIcon.test.tsx` 对应单测。
- 在当前工作区（Node `v22.23.1` / npm `10.9.8`）独立复跑 7 个关联测试文件（48 条用例）、`npm run build`、架构/契约/迁移检查及 `npm run lint`（均退出 0）。尚未 push 或创建 PR（待 Owner 授权）。
