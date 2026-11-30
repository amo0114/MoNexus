# Handoff: feat-review-system-v2

- Spec / 契约：[`docs/handoffs/feat-review-system-v2.contract.md`](feat-review-system-v2.contract.md)
- 审查记录：待独立审查（方案经 `gpt-6.2-astra (high, priority)` 两轮评审定稿）
- 写入负责人：已完成前后端本地实施，待独立审查与 Owner 授权后续操作（2026-11-30）
- 分支 / worktree：`feat/review-system-v2` / `/root/projects/MoNexus-new`
- Base：`origin/develop@113e4fd06f7d5276438afa346f33b6e0c2231ea2`
- 已验证提交：
  - 冻结契约与初始交接：`a5c791e`
  - 后端实现（`gpt-6.2-sol high`）：`5a8b3eaa65638841bfbd1dbe759e26fce0d026ef`（交接提交 `b74cda95b42cf626ad82e77d8e0b387bb59d5dac`）
  - 前端实现与治理导航同步（Antigravity / Gemini）：`e638ed028b7d1acacfe450f749bedee294b7f059`
- 隔离资源：测试库 `monexus_test_reviews_v2`（本地 PostgreSQL 14.24，Node 22.23.1，npm 10.9.8；后端测试串行，Redis 关闭）

## 已完成（附证据）

### 后端交付（`gpt-6.2-sol high`，commit `5a8b3ea`）
- Prisma schema 与增量迁移 `20261130120000_review_system_v2`：新增 `Review` 匿名/标签/有用数/双版本/治理字段、`Product.ratingSum`、`ReviewFollowUp`、`ReviewMerchantReply`、`ReviewHelpfulVote`、`ReviewReport`、`ReviewModerationAction`、`ReviewRateLimitBucket` 及 CHECK/UNIQUE/部分索引；精确回填存量商品聚合与历史 `removed` 的 `legacy_unspecified` 原因。
- 共享领域层 `server/src/lib/reviews/{content,eligibility,projections,reputation}.ts` 与模块化服务 `server/src/modules/reviews/*`，实现统一资格谓词（含退款与历史自购排除）、敏感内容高置信拦截、PostgreSQL 原子账号级固定窗口限流桶、锁序约束与实时读撤回。
- 订单页 `pendingReview` Tab / 计数 / `reviewSummary`、商品公开摘要与筛选排序、商城 `sort=rating_desc` 贝叶斯整数排序与游标绑定、受众隔离的店铺与商品商家 `reputation`、商家评价工作台与回复（含 `lifecycleGuard.ts` 精确状态校验）、管理员独立隐藏/恢复与举报批量决议、九类站内 `review.*` 通知、主 OpenAPI 补齐与真实 HTTP 契约校验。

### 前端交付（Antigravity / Gemini，commit `e638ed0`）
- 共享领域与 API 层：`src/domain/reviews.ts`、`src/api/reviews.ts`、`src/types/order.ts`、`src/types/product.ts`、`src/api/shops.ts`、`src/api/storeFeed.ts`、`src/utils/orderAttention.ts`。
- 买家评价全链路：`src/components/ReviewDialog.tsx`（1–5 星 + 8 项体验标签限选 3 项 + 敏感内容提示 + 单向匿名开关与锁定态）、`src/components/reviews/FollowUpDialog.tsx`（90 天一次追评）、`src/components/reviews/ReportReviewDialog.tsx`（举报弹窗，隐私/卡密泄露优先高亮）、`src/components/OrderDetailModal.tsx`（完整展示标签/匿名/退款标记/追评/商家回复/平台隐藏原因与快捷弹窗）、`src/components/orders/BuyerOrderCard.tsx` 与 `src/pages/OrdersPage.tsx`（`待评价` Tab 与计数、卡片快捷「去评价」/「写追评」、通知直达 `?focusReview=<reviewId>` 优先解析 `GET /api/reviews/:id/own-order`）。
- 公开评价、商城与口碑：`src/components/catalog/productDetail/ProductReviewSummaryCard.tsx`（总分、好评率、5–1 星可点击分布柱状图、多维筛选/SKU 规格筛选与 4 项排序）、`src/components/catalog/productDetail/ProductReviewList.tsx`（标签/规格/交付天数/退款标记/追评/商家回复/有用票切换/分目标举报）、`src/pages/ProductDetailPage.tsx`（登录切换 `authEpoch` 重拉 `helpfulByMe`）、`src/components/store/StoreSortMenu.tsx`（「好评优先」`rating_desc`）、`src/pages/ShopPage.tsx`、`src/components/catalog/MerchantHoverCard.tsx` 与 `src/components/catalog/productDetail/mobile/MobileMerchantSection.tsx`（店铺与商家实时口碑展示）。
- 商家评价管理工作台：`src/pages/merchant/MerchantReviewsPage.tsx`、路由 `/merchant/reviews`（`src/App.tsx` + `src/components/merchant/MerchantShell.tsx`），提供 5 项 KPI、`?focus=<reviewId>` 通知直达与 404 安全提示、筛选搜索、公开回复与 7 天单次编辑、隐藏回复提示、买家评价举报。
- 管理端评价治理与治理导航同步：`src/components/admin/AdminReviewPanel.tsx`（按 `catalog.read` / `catalog.write` 细粒度控制、多维筛选、主评/追评/商家回复独立隐藏与恢复、乐观并发 `expectedVersion`、举报队列优先排序与同目标同版本批量驳回/原子隐藏结案），同步更新 `docs/api/governance-v1/admin-navigation.json`、`docs/api/governance-v1/admin-permissions.md`、`src/auth/adminAccess.ts`、`src/components/admin/AdminNav.tsx`、`src/pages/AdminPage.tsx` 及访问控制测试。

## 验证记录

| 命令 | 结果（exit code） | revision |
|---|---|---|
| `DATABASE_URL="$TEST_DATABASE_URL" DIRECT_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy`（含旧数据回填与重复部署验证） | `0` | `5a8b3ea` |
| `npm --prefix server run db:generate` | `0` | `5a8b3ea` |
| 后端三组定向回归（31 个测试文件、287 用例，含 `reviews` / `shops` / `openapi-contract` / `governance-v1` / `orders` / `products` / `merchant` / `notifications`） | `0`（287/287 passed） | `5a8b3ea` |
| `npm run build`（前端类型检查 + Vite 构建） | `0` | `e638ed0` |
| `npm --prefix server run build`（后端类型检查 + 构建校验） | `0` | `e638ed0` |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | `0 / 0 / 0` | `e638ed0` |
| `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 DATABASE_URL="$TEST_DATABASE_URL" npm --prefix server test -- src/__tests__/governance-v1.test.ts src/modules/reviews/reviews.test.ts src/modules/reviews/review-v2.test.ts`（同步 `admin-navigation.json` 后联调复验） | `0`（3 files, 43/43 passed） | `e638ed0` |
| `npm test`（全量前端 Vitest 单元/组件套件，含新增 4 组 v2 测试与 `tailwindVarOpacity` / `AdminPage.access` / `AdminNav` / `OrdersPage.session` / `ShopPage`） | `0`（248 files, 2000/2000 passed） | `e638ed0` |

## 未运行 / 无法验证
- 真实 Redis 开启态专项回归、Playwright 浏览器 E2E（如需要可按需在本地或 CI 带 `run-e2e` 标签执行）、后端全量 6 shard 套件与 GitHub Actions `CI OK` 门禁。

## 下一步
- 经 Owner 授权后，可执行独立审查（基于固定提交 SHA），随后推送 `feat/review-system-v2` 并发起指向 `develop` 的 PR。
