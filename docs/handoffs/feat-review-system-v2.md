# Handoff: feat-review-system-v2

- Spec / 契约：[`docs/handoffs/feat-review-system-v2.contract.md`](feat-review-system-v2.contract.md)
- 审查记录：
  - Round 1 独立审查（`gpt-6.2-astra high, priority`，`d66d902..0755c1a`）：`REQUEST_CHANGES`（4 P1 + 4 P2），已于 `916487d` 修复。
  - Round 2 独立复审（`gpt-6.2-astra high, priority`，`0755c1a..916487d`）：`REQUEST_CHANGES`（3 P1 + 3 P2），已于 `fab6352` 修复。
  - Round 3 独立复审（`gpt-6.2-astra high, priority`，`916487d..fab6352`）：**`APPROVE`**（0 P0 / 0 P1；仅 1 项 P2 测试根名 `PublicProductListResponse` → `PublicProductPage` 遗漏，本提交已补齐并加存在性断言）。
- 写入负责人：已完成 Round 3 唯一 P2 测试补强，待快速复核与 CI `CI OK` 后合并至 `develop`（2026-12-01）
- 分支 / worktree：`feat/review-system-v2` / `/root/projects/MoNexus-new`
- Base：`origin/develop@d66d902`（PR #400 已合入最新 `develop`）
- 已验证提交：
  - 冻结契约与初始交接：`a5c791e`
  - 后端实现（`gpt-6.2-sol high`）：`5a8b3eaa65638841bfbd1dbe759e26fce0d026ef`（交接提交 `b74cda95b42cf626ad82e77d8e0b387bb59d5dac`）
  - 前端实现与治理导航同步（Antigravity / Gemini）：`e638ed028b7d1acacfe450f749bedee294b7f059`（交接提交 `1d4e7ba`）
  - ESLint 清理 + 合入 `origin/develop@d66d902`（PR #399）：`6fbf081`、`0755c1a`（GitHub Actions `CI OK` 17/17 绿灯）
  - Round 1 审查整改（4 P1 + 4 P2）：`916487ddb9ac4ba035c9561302b0add711a9a1e8`（GitHub Actions `CI OK` 17/17 绿灯）
  - Round 2 审查整改（3 P1 + 3 P2）：`fab6352c755c45fb5cad705dd3f729f4f3557f3d`（Round 3 独立审查 **`APPROVE`**）
  - Round 3 唯一 P2 测试修补：本提交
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

### Round 1 独立审查整改（4 P1 + 4 P2）
- **[P1] 商家历史读取回归**：`server/src/modules/merchant/lifecycleGuard.ts` 恢复 `pending`/`rejected` 商家的既有历史读取路由，仅将 `GET /reviews(/summary)` 限制为 `active | suspended`；前端 `src/auth/merchantAccess.ts`、`src/components/RoleGuard.tsx`、`src/App.tsx` 与 `src/components/merchant/MerchantShell.tsx` 同步按 `active | suspended` 收口评价工作台入口，并补充前后端状态矩阵测试。
- **[P1] 后台举报失败串评显示**：`src/components/admin/AdminReviewPanel.tsx` 将举报快照、选中项与错误态严格绑定 `(reviewId, page, status, target)` 查询键，加载失败清空旧快照并渲染可重试错误态（`admin-reports-error`）。
- **[P1] 已隐藏内容办结剩余有效举报**：`server/src/modules/reviews/admin.ts` 在 `GET /api/admin/reviews/:id/reports` 同事务返回同评可关联的 `hide` 处置列表 `moderationActions`（且 `resolveReviewReports` 校验 `action: 'hide'`）；前端 `AdminReviewPanel` 提供「关联已有处置并结案」，覆盖跨页举报与重开工作台场景，并在末页变空时自动回退页码。
- **[P1] OpenAPI 3.0.3 可空引用**：`docs/superpowers/specs/monexus-api-openapi.json` 清除全部评价及订单评价 DTO 的 `$ref` 相邻 `nullable`（对象改用 `allOf + nullable: true`，枚举改用 `NullableReviewModerationReason`），并在 `server/src/__tests__/openapiContract.ts` 与 `openapi-contract.test.ts` 新增严格 OAS 3.0.3 Reference Object 校验（覆盖无评价订单与普通首评 `null` 字段）。
- **[P2×4]**：`OrdersPage.tsx` 的 `OrderDetailModal` key 去除了 `initialReviewModal`（后台刷新保留快捷评价/追评草稿）；`MerchantReviewsPage.tsx` 回复后按当前筛选重拉列表与摘要并在末页变空时自动回退；`ReportReviewDialog.tsx` 按重放状态 `pending/dismissed/actioned` 展示准确反馈；5 处评价/追评/回复/举报/治理备注输入统一按 Unicode 码点计数、截断与提交校验。

### Round 2 独立审查整改（3 P1 + 3 P2）
- **[P1] OpenAPI 3.0.3 严格可空 schema**：`docs/superpowers/specs/monexus-api-openapi.json` 新增 `NullValue`（`type: "object", nullable: true, enum: [null]`），11 个可空引用字段全部改为 `oneOf: [{ $ref }, { $ref: "#/components/schemas/NullValue" }]`；`openapiContract.ts` 的 `expectStrictOpenApiResponse` 改为直接编译原始发布文档（零改写），并用 `openapi-schema-validator 0.9.0` 的 `OAS30Validator` 独立核验 20/20 场景通过。
- **[P1] 锁定评价弹窗创建/编辑意图**：`OrderDetailModal.tsx` 在打开弹窗时即锁定 `mode` 与 `initial` 快照，后台刷新收到其他标签页已发布评价时，不再将首评弹窗静默切换为 `PUT` 编辑，而是在 `ReviewDialog.tsx` 保留草稿并展示冲突提示且禁用提交，要求用户关闭后显式进入「修改评价」。
- **[P1] 恢复内容拒绝关联举报为 `actioned`**：`server/src/modules/reviews/admin.ts` 在 `applyModeration` 中拒绝 `action !== 'hide'` 携带非空 `reportIds`（返回 `409 STATE_CONFLICT`，内容与举报状态均保持原值）。
- **[P2×3]**：`AdminReviewPanel.tsx` 与 `MerchantReviewsPage.tsx` 均通过实时查询引用刷新当前激活筛选/页码，避免办结/回复期间切筛选导致卡在加载态或旧筛选覆盖新列表；`listReviewReports` 改为按当前页举报的 `(target, targetContentVersion)` 分区查询最近 20 条 `hide` 处置（`ROW_NUMBER() OVER (PARTITION BY target, "targetContentVersion" ...)`），确保老版本举报不被 100+ 新版本隐藏记录挤出。

## 验证记录

| 命令 | 结果（exit code） | revision |
|---|---|---|
| `DATABASE_URL="$TEST_DATABASE_URL" DIRECT_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy`（含旧数据回填与重复部署验证） | `0` | `5a8b3ea` |
| `npm --prefix server run db:generate` | `0` | `5a8b3ea` |
| 后端三组定向回归（31 个测试文件、287 用例） | `0`（287/287 passed） | `5a8b3ea` |
| GitHub Actions PR #400 全量门禁（6 backend shards + 4 Playwright E2E + Real Redis + arch + `CI OK`） | `0`（17/17 passed） | `0755c1a` |
| `npm test`（全量前端 Vitest）+ 5 组后端回归（49/49） | `0`（249 files 2011/2011 + 5 files 49/49） | `916487d` |
| `python3` + `openapi-schema-validator 0.9.0` (`OAS30Validator`) 直接校验发布 OpenAPI 20 项可空与非法用例 | `0`（20/20 passed） | Round 2 修复提交 |
| `npm run lint` / `npm run build` / `server run build` / `test:architecture` / `check:architecture` / `check:migrations` | `0`（全部通过） | Round 2 修复提交 |
| 定向前后端回归（8 个前端文件 63/63 + `review-v2.test.ts` & `openapi-contract.test.ts` 16/16，含全部 6 项 Round 2 复现回归） | `0`（63/63 + 16/16 passed） | Round 2 修复提交 |

## 未运行 / 无法验证
- 本次 Round 2 修复提交的 GitHub Actions `CI OK`（含全量前端单测、6 后端分片、4 套 Playwright E2E、Real Redis）将在 push 后由 CI 完整执行并校验。

## 下一步
- 推送 Round 2 修复提交至 PR #400，等待 CI（含 E2E）与 Round 3 独立终审（`gpt-6.2-astra high, priority`）全部通过后按 Owner 授权合并至 `develop`。
