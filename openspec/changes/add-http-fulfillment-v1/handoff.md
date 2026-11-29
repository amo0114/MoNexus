# Handoff · add-http-fulfillment-v1

- Spec / 契约：[proposal](proposal.md)、[design](design.md)、[行为规格](specs/http-fulfillment-v1/spec.md)、[tasks](tasks.md)
- 审查记录：待独立审查
- 写入负责人：当前实施会话（2026-11-29）
- 分支 / worktree：`t3/add-http-fulfillment-v1` / `/root/.t3/worktrees/MoNexus-new/t3-b32b0d50-8d1845445d224dc6`
- Base：`76bc1af`。后端及验收测试快照：`42744d8a722a0bac7071ed50abf3e28d853d5d97`。后续交接提交只涉及 OpenSpec 文档。
- 隔离资源：PG16、Redis 7 独立容器，动态 loopback 端口。数据库名含 `monexus_test_http_`，同库串行。临时容器、连接配置和 Vitest 配置已清理。

## 已完成

- `d158d5d` 建立 OpenSpec。
- `f27bebb` 实现双向签名、原始字节传输和 Python/SQLite 参考服务。Python、Go、Node 黄金向量通过。
- `14c855d` 实现字段、修订、约束和并发索引。完整历史、存量升级、字面前缀冲突与独立 core 历史通过。
- `9fd82bf` 接通工作进程、结账与续费、公开可售性、后台控制、人工交付。
- `82b43c0`、`3259b83` 更新商城 OpenAPI 并保留既有格式。
- `2f26aef` 按管理员在数据库中共享探测额度。并发测试验证 429 和 Retry-After。
- `42744d8` 验证真实 Redis 失效丢失后的复核，断言一次 live SQL 得到实例与商品状态。

## 待完成

- 对固定快照独立审查 Milestone 1，再实施 [Milestone 2](tasks.md) 的界面和关键浏览器 E2E。

## 已批准的设计决策

- Owner 于 2026-11-29 批准 HTTP 履约 v1 定稿及两步交付。首批商品为平台自营 `subscription@1`。
- 通用 Job 使用冻结修订。实例变更使用排他锁，结账和发布校验使用共享锁。未知结果保持冻结，运营按守卫介入。
- 指标和人工处理出口见 [履约模块说明](../../../server/src/modules/fulfillment/README.md)。

## 验证记录

使用 Node `v22.23.1`、npm `10.9.8`。Vitest 临时配置复用了仓库配置并加 `envDir: false`，运行时设置 `DOTENV_CONFIG_PATH=/dev/null`。临时 PG 关闭 fsync、同步提交和 full-page writes 以减少测试周转时间。

| 执行命令或检查 | 退出码和证据 | 对应快照 |
|---|---|---|
| `OPENSPEC_TELEMETRY=0 npx -y @fission-ai/openspec@2.1.0 validate add-http-fulfillment-v1 --strict` | 0 | 本交接工作区 |
| `npm --prefix server run build`、`npm run check:architecture` | 各 0 | `2f26aef` |
| `npm run test:architecture`、`npm run check:migrations` | 各 0 | `3259b83` |
| `git diff --check` | 0 | `42744d8` 及本交接工作区 |
| `npm --prefix server run db:migrate:deploy`（PG16 完整历史及基线增量升级） | 各 0 | 迁移 `14c855d` |
| `npm --prefix server run db:migrate:deploy`（基线库含 `http_legacy` 和 `httpxlegacy`） | 1，预期中止并报告一条冲突。移除该测试冲突后重跑退出 0 | 迁移 `14c855d` |
| `npm --prefix server run package:fulfillment -- <临时发行目录>`、`node scripts/package-fulfillment-web.mjs <临时发行目录>`、`node server/scripts/verify-fulfillment-release.mjs <临时发行目录>` | 各 0，独立 core 迁移、购买、交付、退款及 API/worker 热挂载和停用通过 | `2f26aef` |
| 参考目录内 `python3 -m unittest test_vectors.py`、`node --test signature.test.mjs`、`go test signature.go signature_test.go` | 各 0 | `f27bebb` |
| 独立供应商 OpenAPI schema 经 AJV 2020 编译并验证对应签名向量 | 0 | `f27bebb` |
| `npm run build`、`node_modules/.bin/vite build --manifest`（现有网页分包验收） | 各 0 | 前端基线 `76bc1af` |

后端测试命令如下，均使用带 `envDir: false` 的临时配置。

```sh
npm --prefix server test -- --config vitest.http-fulfillment.local.config.ts --reporter=dot \
  src/__tests__/http-fulfillment-v1.test.ts src/__tests__/openapi-contract.test.ts \
  src/__tests__/fulfillment-job-engine.test.ts src/__tests__/fulfillment-review.test.ts \
  src/__tests__/order-cancellation-bridge.test.ts src/__tests__/order-lifecycle-review-regressions.test.ts \
  src/__tests__/faka-bridge-order.test.ts src/__tests__/faka-bridge-lifecycle.test.ts \
  src/__tests__/faka-bridge-worker.test.ts src/__tests__/faka-bridge-merchant-offer.test.ts \
  src/__tests__/paid-reset-checkout.test.ts src/__tests__/faka-bridge-offer-integration.test.ts \
  src/__tests__/cache.test.ts src/__tests__/p7b-auto-provision.test.ts src/__tests__/structured-delivery.test.ts \
  src/__tests__/subscription-renewal.test.ts src/__tests__/orders.test.ts src/__tests__/checkout-idempotency.test.ts \
  src/modules/admin/product-lifecycle.test.ts src/modules/catalog/productWrite.test.ts \
  src/modules/catalog/publicationReadiness.test.ts src/modules/products/publicAvailability.test.ts \
  src/modules/products/recommendations.test.ts src/modules/merchant/offerWrite.v2.test.ts

npm --prefix server test -- --config vitest.http-fulfillment.local.config.ts --reporter=dot \
  src/__tests__/traffic-reset.test.ts src/__tests__/governance-v1.test.ts src/__tests__/admin-faka-runtime.test.ts \
  src/__tests__/runtime-settings-multi-process.test.ts src/__tests__/faka-bridge-p1-hardening.test.ts \
  src/modules/catalog/publicationReadiness.v2.test.ts src/modules/productVideos/productVideos.test.ts

REDIS_ENABLED=true REQUIRE_REAL_REDIS_TESTS=true npm --prefix server test -- --config vitest.http-fulfillment.local.config.ts \
  src/modules/products/cacheRevocation.test.ts src/__tests__/http-fulfillment-v1.test.ts src/__tests__/openapi-contract.test.ts

REDIS_ENABLED=true npm --prefix server test -- --config vitest.http-fulfillment.local.config.ts \
  src/modules/productVideos/productVideos.test.ts
```

1. 第一组退出 0，24 个文件 281 例通过（`3259b83`）。
2. 第二组退出 0，7 个文件 96 例通过（`3259b83`）。仅 Redis 专属视频用例跳过，最后一组已覆盖。
3. 第三组退出 0，3 个文件 15 例通过（`42744d8`），覆盖真实 Python、API/worker 双进程、积分冻结与核对交付、真实 Redis 失效丢失和商城 OpenAPI。
4. 第四组退出 0，1 个文件 22 例通过（`2f26aef`）。

## 风险与未验证项

- GitHub `CI OK`、独立审查和 Milestone 2 浏览器验收待执行。
- 一次进程诊断意外显示了另一测试进程的连接串。后续诊断限于 PID 和状态。

## 下一步

- 对照 [行为规格](specs/http-fulfillment-v1/spec.md) 独立审查固定提交。
