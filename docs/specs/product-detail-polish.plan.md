# 商品详情页打磨实施方案

| 项目 | 内容 |
| --- | --- |
| 文档 ID | `PLAN-PDP-POLISH-001` |
| 日期 | 2026-11-29 |
| 状态 | 已实施并验证（2026-11-29）；偏差见 §8 |
| 核验基线 | `origin/develop@76bc1af` |
| 分支 | `feat/product-detail-polish`（`--no-track`），一个 PR、按 §2–§4 分 commit；PR 创建时带 `run-e2e` |
| 范围 | 仅前端；不改后端接口、不新增依赖 |

## 1. 原则

商品详情页只展示**真实数据**与**平台实际执行的规则**。删除前端写死的承诺、状态与示例数据。时限类数字（接单、履约、自动验收）由后台 `SystemConfig` 配置，文案不写死具体小时/天数。

已核实的事实（文案以此为准）：

- `instant_inventory` / `instant_fixed`：下单即扣积分并立即交付（订单直接 `delivered`）。
- `manual_service`：下单时积分**冻结**（`holdingPoints`），确认收货或验收期满自动验收后才正式扣减；非 `merchant_webhook` 订单有接单时限（`acceptBy`），超时取消并解冻。
- 交付后验收期内可提出争议：商家可给补救方案，买家不接受则交平台裁决；裁决退款时积分退回。
- 页面已有政策句"平台协助售后与争议处理，不另作先行垫付承诺"——所有文案不得与之冲突。

## 2. Commit 1：清理写死承诺（P1）

- [x] 2.1 `src/components/catalog/productDetail/desktop/DesktopFaqSection.tsx`
  - 删除"自动直发引擎运行中"脉冲状态、副标题中的"秒发/存管"措辞、"资金平台存管""凭据不可篡改"徽章。
  - 流程卡按 `deliveryMode` 出步骤，标签复用 `src/components/orders/orderStage.ts` 的 `BUYER_STEPS` 语义：
    - 自动发货：下单 → 自动交付 → 验收完成；
    - 人工服务：下单 → 商家接单 → 交付 → 验收完成。
  - 每步说明只写 §1 已核实的机制。
- [x] 2.2 `src/components/catalog/productDetailFaq.ts`
  - `DEFAULT_DIGITAL_FAQS` 改为按交付方式生成的"平台规则"FAQ，只陈述 §1 机制；删除"自动秒发"（人工服务不适用）、"交易存管与争议担保""补发或协助退款""全额守护""多设备并发版本"等表述。
  - `resolveDisplayFaqs`：商家有自填 FAQ 时**只显示自填**，不再补齐默认条目；无自填时显示平台规则 FAQ，并标注"平台规则"。
  - 桌面 `DesktopFaqSection` 与移动 `MobileDetailContent` 都改为传入当前 `deliveryMode`。
- [x] 2.3 共享展示数据：新建 `src/components/catalog/productDetail/productDetailContent.ts`（纯函数，无 React），作为桌面 / 平板 / 移动三套布局的唯一文案来源，三套布局只负责排版：
  - 服务保障行：按 `deliveryMode` 返回条目，替换 `ProductDetailDesktop.tsx:241-252`、`DesktopPurchasePanel.tsx:323-331`、`MobileMerchantSection.tsx:128-140` 三处各自的写法；人工服务不显示"查看凭据"。
  - 平台规则 FAQ 与流程步骤（§2.1、§2.2 的数据部分可放此处或留在 `productDetailFaq.ts`，以减少文件移动为准）。
  - 库存文案（标题 + 值，含"不限""暂不可售"）与积分差额文案，替换 `ProductDetailPage.tsx` 中 `stockLabel` / `stockTitle` / `shortfall` 的拼接及各布局内的二次拼接。
  - 只抽三处以上重复的文案逻辑，不为单处使用的内容建函数。
- [x] 2.4 删除 `ProductDetailMobile.tsx` 及桌面同类代码中的兜底商家徽章 `['平台认证','秒级履约','全额存管','优质商户']` 与 `'企业认证 · 金牌商家'` 兜底头衔（若 §4 删除 preview 后已无引用，在 §4 一并处理）。
- [x] 2.5 测试（仅关键回归）：`resolveDisplayFaqs` 有自填时不混入默认；人工服务与自动发货的规则 FAQ/保障行文案不同且不含"存管/担保/全额"。

## 3. Commit 2：布局去重与视觉（P2）

- [x] 3.1 信息去重：交付方式只在保障行出现；库存只保留购买按钮上方一处；删除"争议平台协助处理"规格 chip（与保障行重复）。
- [x] 3.2 只有一个规格时隐藏"已选：默认规格"（桌面价格卡与移动价格卡）。
- [x] 3.3 积分不足：保留按钮"余额不足，去充值"，差额作为按钮下方小字一处显示；删除红字提示与移动底栏的"(差 N 分)"重复。
- [x] 3.4 主图：容器不再固定高灰框，图片 `object-cover` 填充合理比例；单张图隐藏"1 / 1"计数。
- [x] 3.5 移动端：独立的"库存"卡并入价格卡；商家卡移除"商品评分/商品销量"（已售只保留标题下方一处）。
- [~] 3.6 相关推荐卡：修复移动端底部被裁切（"已售"半截）；图上徽章最多 2 个；标题字体与全站一致。
- [~] 3.7 桌面端右侧购买面板 `sticky`，消除长页面右栏大片空白。
- [x] 3.8 设计令牌：本 commit 改动到的 CSS 规则（价格卡、规格卡、推荐卡、移动价格/库存卡、底栏）里写死的颜色换成 `--color-*` 令牌（如 `mobile-offers.css` 的 `#eff5ff` / `#edf3ff` / `#2563eb` 亮蓝，改为站内主题色对应令牌）；未触及的规则不动。改后补一组暗色主题截图核对。
- [x] 3.9 遵守 Tailwind `var()` 透明度约束（见 AGENTS.md §3 前端）。

## 4. Commit 3：DEV 参考模式清理 + 404（chore）

- [x] 4.1 删除 `?preview=aster-link` 参考模式：`ProductDetailPage.tsx` 的 `isReferencePreview` 及全部 `preview` prop 分支、`productDetailMock.ts`、示例推荐与购物车、¥ 价格、`MerchantHonorBadge` 等仅 preview 使用的代码，及 `public/assets/mock/product-detail/`（约 600K）。删除前 `grep` 确认无其他引用；相关测试同步删除仅覆盖 preview 的用例。
- [x] 4.2 `src/App.tsx` 增加 `path="*"` 兜底路由，显示站内已有的空状态样式与"返回首页"，修复未知路径空白页。

## 5. 验证

- `npm run build`、`npm test -- src/components/catalog src/pages/ProductDetailPage`（以实际文件为准）。
- 截图巡检：自动发货（如 ChatGPT Plus）与人工服务（商家自营高速节点包）各一组桌面 1366 / 平板 900 / 移动 390；含积分不足、单规格、单图、FAQ tab 状态；另补暗色主题一组。
- 不新增 E2E；PR 带 `run-e2e` 跑现有商品详情/下单旅程。

## 6. 不做

- 不改后端字段与接口；不引入"店铺评分"等新数据。
- 不调整购买弹窗与下单流程。
- 平台规则 FAQ 的最终措辞若需法务审阅，在 PR 描述中列出供 Owner 确认。
- 不合并三套布局、不整体替换专用 CSS（见 §7）。

## 7. 后续事项（单独立项，不在本 PR）

**商品详情页三套布局合一。** 现状：`ProductDetailPage.tsx` 按 JS 视口判断分别渲染 `ProductDetailDesktop`（约 1400 行，含子组件）、`ProductDetailMobile`（约 1500 行）、`ProductDetailTablet`（478 行），另有约 3300 行专用 CSS（`product-detail/*.css`，`pd-*` / `pm-*`，约 92 处写死颜色）。问题：

- 业务文案与规则多处实现易分叉（本 PR §2.3 只收敛文案，不解决结构）；
- 跨断点整棵树重新挂载，规格选择与 tab 状态丢失；
- 样式脱离设计令牌，主题 / 暗色模式风险；
- tab 为桌面 / 移动各自手写，未用 `ui/Tabs`（Radix，键盘与 ARIA）。

方向：合并为单一响应式组件，桌面 / 平板 / 移动由 CSS 断点切换布局，tab 改用 `ui/Tabs`，样式迁到 Tailwind + 令牌，删除专用 CSS。前置：本 PR 上线后，先出设计稿（参照订单详情方向 B 的做法）再写独立方案；属于整页重写，需带 `run-e2e` 并覆盖下单旅程。

## 8. 实施偏差

- 3.6：只修复移动端裁切（详情页内放开商店卡固定高度）。徽章数量与字体未改：推荐卡复用商店网格的 `StoreProductCard`，来源标签（同店 / 平台同类）是推荐规格的验收项，字体与商店页一致；要改需单独调整共享卡片。
- 3.7：桌面购买面板原本已是 `sticky` 且按视口测量高度，截图中的“右栏留白”是整页截图的效果，无需改动。
- 2.2：平台规则 FAQ 与流程、保障文案统一放在 `productDetail/productDetailContent.ts`，删除了 `productDetailFaq.ts`；`ProductExchangeSummary`（重复的交付 / 库存 / 争议 chip）整体删除，积分差额改在购买按钮旁或底栏显示一处。
