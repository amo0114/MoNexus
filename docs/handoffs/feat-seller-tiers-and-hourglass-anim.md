# 沙漏 Animated WebP、三层卖家身份区分与卖家范围筛选交接

- 分支：`feat/seller-tiers-and-hourglass-anim`（基于 `origin/develop@4d707344`）
- 规范同步更新：[`docs/specs/visual-icon-and-cover-guidelines.md`](../specs/visual-icon-and-cover-guidelines.md)。

## 1. 资产升级（`ui-icons/v5`）

- 扩展 `scripts/export-store-icons.py` 支持 `--animated-source`（校验 `is_animated`、尺寸及每帧四角 `alpha == 0`）。
- 导出 20 枚 UI 图标（40 个静态 WebP + 2 个动画 WebP，共 406,758 字节）至 `public/assets/ui-icons/v5/`，来源清单见 [`docs/assets/ui-icons-v5.json`](../assets/ui-icons-v5.json)：
  - `order-provisioning` 新增 40 帧 / 18.18 fps / 2.20s 无缝循环无损 RGBA Animated WebP（192px 76.9 KB、96px 26.9 KB），玻璃颈部翡翠流沙持续下落 + 下仓光波扩散 + 右上角金星微闪。
  - 新增 2 枚 `gpt-image-2.6` 3D 透明图标：`seller-platform`（平台自营蓝金主楼，13.5 KB）与 `seller-partner`（平台合作伙伴蓝金握手，8.6 KB，严格无盾牌/对勾/认证印章隐喻），与现有 `merchant-shop` 构成统一三层卖家图标族。
- `UiSpotIcon` 支持 `<picture>` + `<source media="(prefers-reduced-motion: reduce)" />` 自动在动效减弱模式下回退静态 WebP；`SuccessModal` 的 `order-provisioning` 改为 `motion="none"` 以保持机身稳固、纯显内部流沙动画。

## 2. 三层卖家身份区分（平台自营 / 平台合作伙伴 / 其他入驻商家）

- **商品卡片（`StoreProductCard` + `BadgeMark` + `merchandising.css`）**：
  - `平台自营`：`BadgeMark` 图标从 `Store` 改为 `Building2`，升级为四主题均达 WCAG AA（≥4.5:1）的实底高对比品牌色胶囊；卡片顶部增加 2px 品牌主色眉线。
  - `平台合作伙伴`：保留完整 `平台合作伙伴` 与非担保说明 tooltip，采用浅品牌色细边 + 高对比 `--color-text`；tooltip 通过 `createPortal(..., document.body)` + 视口内夹紧坐标渲染，逃逸卡片 `overflow-hidden` 与 `transform` 裁切，手机窄屏（390px 双列）右侧不再截断。
  - 商家身份行从封面右下角移至内容区（桌面与手机双列全端可见），释放 4:3 微缩封面；单行截断店名不挤换行，媒体区调整为 `h-32 md:h-44` 并同步调整卡片高度与 `StorePage` 虚拟网格步长（手机 `296px` / 桌面 `388px`），确保划线价 + 评分 + 销量 + 库存全显无裁切。
- **商品详情页（桌面 / 中屏 / 手机三端）**：
  - 平台自营复用四主题 Ledger Knot 品牌标（`Logo`）+ 实底 `平台自营` 徽标。
  - 合作伙伴商家在三端商家身份区复用 `MerchantPartnerMark`；移除 `MerchantHoverCard` 商家触发器上的 `ShieldCheck`，避免与握手标并排被误读为官方认证。
- **合规测试修复**：修复 `src/components/merchandising/forbiddenWords.test.tsx` 中已过期的 `validUntil: '2026-09-08'` 夹具为远期日期，恢复对合作说明 tooltip 的真实禁词扫描。

## 3. 服务端与前端「按卖家范围筛选」（`sellerScope`）

  - **后端（`server/src/modules/products/` + `docs/superpowers/specs/monexus-api-openapi.json`）**：
  - `GET /api/products` 新增 `sellerScope: 'all' | 'platform' | 'partner' | 'merchant'`（同步补齐公开 OpenAPI 参数契约），分页前通过 `LEFT JOIN LATERAL` 在同一 PostgreSQL 快照内筛选伙伴权益并透传 `partnerValidUntil` 给 `attachListMerchandising`，保证单次响应内范围筛选与 `merchandising.merchantPartner` 徽标严格一致；纳入 `productFilterHashInput` 游标绑定（跨范围复用游标返回 `409 PRODUCT_CURSOR_EXPIRED`）。
  - `partner` / `merchant` 范围绕过商品列表缓存避免冻结合作伙伴权益过期/撤销状态；`platform` 范围写入缓存键并在 live 重水合时二次校验 `merchantId === null`。
  - 在 `server/src/modules/products/listOptions.test.ts` 新增三层范围分页与游标拒绝集成测试。
- **前端（`StorePage` + `storeFeed.ts`）**：
  - 商城工具栏新增「全部卖家 / 平台自营 / 平台合作伙伴 / 其他商家」筛选组（搭配 18px 3D `seller-platform` / `seller-partner` / `merchant-shop` 图标），筛选态自动走自然商品流，空状态对应显示匹配 3D 图标。
  - 从商品详情返回商城时，若处于 `partner` / `merchant` 实时权益筛选态，保留筛选选中与滚动恢复意图，同时立即对已过期合作项 fail-closed 过滤、丢弃旧游标并向服务端发起实时重校验。

## 4. 独立审查修复记录（Codex `gpt-6.2-sol` high+fast）

已闭环全部 2 项 P1 + 3 项 P2：
- P1-1（`StorePage.tsx`）：详情页返回 `partner`/`merchant` 筛选时保留筛选与滚动恢复意图并实时重校验列表与游标，已过期伙伴商品不再残留。
- P1-2（`StoreProductCard.tsx` / `MerchantPartnerMark.tsx` / `merchandising.css`）：390px 手机双列卡片单行截断店名 + 调整媒体/高度预算（`h-32` + `296px`），合作说明 tooltip 改由 `document.body` Portal + 视口内夹紧坐标渲染，不再被卡片或视口边缘裁切。
- P2-1（`server/src/modules/products/service.ts`）：`partner`/`merchant` 改用同快照 `LEFT JOIN LATERAL` 提取 `partnerValidUntil`，消除单次响应内筛选与徽标判定时点漂移。
- P2-2（`docs/superpowers/specs/monexus-api-openapi.json`）：补全 `GET /api/products` 的 `sellerScope` 参数定义。
- P2-3（`scripts/export-store-icons.py`）：`--animated-source` 明确要求 192px + 96px 成对存在并在写入任何产物前统一前置校验。

## 验证记录（Node v22.23.1 / npm 10.9.8）

- 前端单测（38 个关联测试文件、389 项用例，含全部 PDP / Shop / Store / Merchandising / UiSpotIcon / SuccessModal 用例）：退出 `0`
- 前端构建 `npm run build`：退出 `0`
- 后端类型检查 `NODE_OPTIONS=--max-old-space-size=4096 npm --prefix server run build`：退出 `0`
- `npm run test:architecture && npm run check:architecture && npm run check:migrations && npm run lint && git diff --check`：均退出 `0`
- 未运行：后端 REAL-PG 集成测试 `server/src/modules/products/listOptions.test.ts`（当前环境未设置 `TEST_DATABASE_URL`）、浏览器 E2E 与远端 CI（将随带 `run-e2e` 的 PR 在 CI 中执行）。
