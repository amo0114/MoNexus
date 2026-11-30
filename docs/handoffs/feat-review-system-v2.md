# Handoff: feat-review-system-v2

- 契约：[评价系统 v2 冻结契约](feat-review-system-v2.contract.md)
- 写入负责人：Antigravity / Gemini（前端实施）
- 分支 / worktree：`feat/review-system-v2` / `/root/projects/MoNexus-new`
- 分支基线：`develop@113e4fd06f7d5276438afa346f33b6e0c2231ea2`
- 已验证后端提交：`5a8b3eaa65638841bfbd1dbe759e26fce0d026ef`
- 隔离资源：`monexus_test_reviews_v2`，本地 PostgreSQL 14.24，Node 22.23.1，npm 10.9.8。后端测试串行，Redis 关闭。

## 后端交付

- 新增评价、追评、回复、投票、举报、治理动作和账号限流的数据库约束。迁移从既有可见评价重算商品聚合，并保留旧移除评价及 `legacy_unspecified` 原因。
- 买家订单、商品公开评价、社区互动、商家工作台和平台治理均已接入。已有履约的 `orders.existing.write` 权限继续由商家生命周期规则处理。评价回复在事务内锁定商家行复核 `active`。
- 新增受众隔离的店铺口碑、商品端口碑和 `rating_desc` 游标排序。公开投影省略 `ratingSum`，JSON 响应边界也过滤既有整行投影携带的该字段。
- 九种评价通知按契约写入固定文案、专用去重键和 deeplink。[OpenAPI](../superpowers/specs/monexus-api-openapi.json) 满足真实 HTTP 响应校验。

## 验证记录

测试使用 `DATABASE_URL="$TEST_DATABASE_URL"`、`TEST_DATABASE_URL`、`REDIS_ENABLED=false`、`API_RATE_LIMIT_MAX=3000`。迁移同时将 `DIRECT_URL` 指向同一测试库。原始连接串缺少 authority 主机并触发 Prisma `P1013`，验证在填入 `localhost` 占位后仍通过本地 Unix socket。首次 Prisma 生成触发了 dotenv 自动加载，随后使用临时预加载器排除仓库 dotenv 文件。

| 命令 | 退出码与证据 |
|---|---|
| `prisma migrate deploy --schema server/prisma/schema.prisma`（基线归档） | 0。基线 129 个迁移完成，用于装载旧评价数据夹具。 |
| `DATABASE_URL="$TEST_DATABASE_URL" DIRECT_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy`（升级及重复部署） | 0 / 0。旧数据实测得到 `ratingSum=9, ratingCount=2, ratingAvg=4.5`，零评价与仅移除评价商品置零，旧移除原因正确。重复部署无待运行迁移。 |
| `psql -X -h /var/run/postgresql -d monexus_test_reviews_v2 -v ON_ERROR_STOP=1`（旧数据断言） | 0。旧行默认值、历史移除原因和聚合全部符合契约。 |
| `npm --prefix server run db:generate` | 0。Prisma Client 生成成功。 |
| `npm --prefix server run build` | 0。TypeScript 与构建产物导入检查通过。 |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | 0 / 0 / 0。22 个架构用例、架构及 OpenAPI 引用检查、2 个迁移安全用例通过。 |
| `npm --prefix server test -- src/modules/reviews src/modules/shops/shops.test.ts src/__tests__/openapi-contract.test.ts src/__tests__/governance-v1.test.ts src/__tests__/orders.test.ts` | 0。8 文件、76 用例，含旧评价回归、回填 SQL 重复执行零变更、商家暂停行锁竞争、权限与 MFA、公开投影及实测 OpenAPI。 |
| `npm --prefix server test -- src/modules/products/listOptions.test.ts src/modules/products/visibility.test.ts src/modules/products/public-fields.test.ts src/modules/products/publicAvailability.test.ts src/modules/orders/statusPolicy.test.ts src/__tests__/orders-attention-count.test.ts src/__tests__/merchant.test.ts src/__tests__/app-mount-order.test.ts` | 0。8 文件、72 用例。 |
| `npm --prefix server test -- src/modules/notifications/__tests__ src/__tests__/runtime-notification-settings.test.ts src/__tests__/notification-remediation-concurrency.test.ts` | 0。15 文件、139 用例。 |

31 个后端测试文件共 287 个用例通过。验证基于上述后端提交对应的工作树内容。仓库全量套件、真实 Redis 专项、浏览器 E2E 与 CI 留待后续验证。

## 前端对接

- `/orders/page?tab=pendingReview` 的计数受搜索条件影响。列表读取 `reviewSummary`，详情读取 `BuyerReview`。以 `canReview`、`canEdit`、`canFollowUp` 和 `reviewStatus` 控制操作入口。
- 产品评价分页的 `summary` 始终是商品的未筛选汇总。切换登录身份后重新请求 `helpfulByMe`。商城 `rating_desc` 使用不透明游标，按既有 `PRODUCT_CURSOR_EXPIRED` 流程回到第一页。
- 举报提交目标的 `contentVersion`。管理员治理提交目标的 `expectedVersion`，批量处置使用所选举报的 `targetContentVersion`。收到 `STATE_CONFLICT` 时刷新目标后重做选择。
- 买家收到 `/orders?focusReview=<reviewId>` 后，以 `GET /api/reviews/:id/own-order` 取得订单 ID。商家使用 `/merchant/reviews?focus=<reviewId>`。通知 REST 业务 payload 只有 `reviewId`，SSE 携带安全通知信封和 deeplink。
- 管理端导航的 `reviews` Tab 由前端同步 `admin-navigation.json`、`adminAccess.ts` 和访问回归测试。接口读取使用 `catalog.read`，治理写入使用 `catalog.write`。

## 下一步

- Antigravity / Gemini 接任写入负责人，执行冻结契约内的前端工作。
- 独立审查与 GitHub Actions `CI OK` 是后续合并门禁。
