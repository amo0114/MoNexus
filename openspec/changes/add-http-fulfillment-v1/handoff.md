# Handoff · add-http-fulfillment-v1

- Spec / 契约：[proposal](proposal.md)、[design](design.md)、[行为规格](specs/http-fulfillment-v1/spec.md)、[tasks](tasks.md)
- `76bc1af..34b1cfc` 的双路独立审查结论为 `REQUEST_CHANGES`，包含 2 项 P0、5 项 P1、4 项 P2。修复增量为 `34b1cfc..a81e956`。
- 第二轮独立复审覆盖 `76bc1af..3f2873d`，剩余 2 项 P1、3 项 P2。修复增量为 `3f2873d..9351ee1`。
- 第三轮独立复审覆盖 `76bc1af..1a2157a`，结论为 `REQUEST_CHANGES`，剩余 1 项 P1、3 项 P2。修复增量为 `1a2157a..96356fc`。
- 第四轮独立复审覆盖 `76bc1af..25c3cf4`，结论为 `REQUEST_CHANGES`（0 P0、0 P1，剩余 2 项 OpenAPI/DTO P2 契约细节）。修复增量为 `25c3cf4..c97224d`。
- 当前负责写入（2026-11-29）。分支为 `t3/add-http-fulfillment-v1`，worktree 为 `/root/.t3/worktrees/MoNexus-new/t3-b32b0d50-8d1845445d224dc6`。
- 最新后端和集成验收快照为 `c97224d8f1a4efe815785ace4b73e1a265238db9`，后续提交仅更新交接记录。
- 第三轮使用独立容器 `monexus-http-round3-t3b32b-pg`（PG16，loopback 32780）和 `monexus-http-round3-t3b32b-redis`（Redis 7，loopback 32781）。集成测试库为 `monexus_test_http_round3`，独立 core 发行验收库为 `monexus_test_http_round3_core`，同库测试串行。

## 已完成

- `d158d5d` 建立 OpenSpec。
- `f27bebb` 实现双向签名、原始字节传输和 Python/SQLite 参考服务。Python、Go、Node 黄金向量通过。
- `14c855d` 实现字段、修订、约束和并发索引。完整历史、存量升级、字面前缀冲突与独立 core 历史通过。
- `9fd82bf` 接通工作进程、结账与续费、公开可售性、后台控制、人工交付。
- `82b43c0`、`3259b83` 更新商城 OpenAPI 并保留既有格式。
- `2f26aef` 按管理员在数据库中共享探测额度。并发测试验证 429 和 Retry-After。
- `42744d8` 验证真实 Redis 失效丢失后的复核，断言一次 live SQL 得到实例与商品状态。

## 独立审查修复

| 提交 | 变更 |
|---|---|
| `5aa6f5e` | 区分本地配置解析与远端诊断。已派发的尝试次数保留。已受理任务在查询结果不确定或持续处理 30 分钟后进入人工核对。商品选择器在路由策略和控制器中均要求 `catalog.write`。 |
| `2a601b1` | 轮换或换地址时拒绝已发布的 keyId。损坏草稿可用新 keyId 和密钥恢复。明确协议诊断并仅审计脱敏探测失败码。对齐 keyId 和标签长度。 |
| `218b30b` | HTTP 结账缺少幂等键时返回 400。购买和续费在密码验证前拒绝过期条款，保留事务内终检。仅将实际填写且获准外发的字段存入快照。 |
| `6e01654` | SQLite 在事务内绑定操作键和执行合同摘要，拒绝同键异合同。支持跨密钥重放和取消墓碑。旧库无合同摘要的交付仍可查询，重发执行返回 409。 |
| `9aac26f`、`8bbc0e1` | 对齐旧版和 V2 建品 OpenAPI，以真实请求和 201 响应验证契约，并覆盖审查发现的业务与协议分支。 |
| `d49c332`、`a81e956` | 同步 OpenSpec，调整 webhook 超时用例的本地回环配置，确保夹具恢复共享配置。 |

## 待完成

- 对审查修复后的固定提交独立复审 Milestone 1。通过后实施 [Milestone 2](tasks.md) 的界面和关键浏览器 E2E。

## 已批准的设计决策

- Owner 于 2026-11-29 批准 HTTP 履约 v1 定稿及两步交付。首批商品为平台自营 `subscription@1`。
- 通用 Job 使用冻结修订。实例变更使用排他锁，结账和发布校验使用共享锁。未知结果保持冻结，运营按守卫介入。
- 指标和人工处理出口见 [履约模块说明](../../../server/src/modules/fulfillment/README.md)。

## 首次交付验证记录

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

## 第一轮审查修复验证记录

以下检查使用 `a81e9563facb03fbf7f65c28cfc574e49b798f22`、Node `v22.23.1`、npm `10.9.8`。临时 Vitest 配置继承仓库配置并设置 `envDir: false`。运行时设置 `DOTENV_CONFIG_PATH=/dev/null`。

| 命令 | 退出码与证据 |
|---|---|
| `OPENSPEC_TELEMETRY=0 npx -y @fission-ai/openspec@2.1.0 validate add-http-fulfillment-v1 --strict` | 0 |
| `npm --prefix server run build` | 0 |
| `npm run check:architecture` | 0 |
| `npm run test:architecture` | 0，22 例通过 |
| `npm run check:migrations` | 0，历史与索引安全检查通过 |
| `git diff --check`、`git diff --check 34b1cfc..HEAD` | 各 0 |
| 参考目录中 `python3 -m unittest test_vectors.py`、`node --test signature.test.mjs`、`go test signature.go signature_test.go` | 各 0，覆盖黄金签名、Python 旧库与合同重放 |
| `npm --prefix server run package:fulfillment -- <临时发行目录>`、`node scripts/package-fulfillment-web.mjs <临时发行目录>`、`node server/scripts/verify-fulfillment-release.mjs <临时发行目录>` | 各 0，119 个独立 core 迁移、购买、交付、退款及 API/worker 热挂载和停用通过 |

本轮首次扩大回归发现 webhook 超时夹具的本地回环 mock 在模块预加载后未生效，已在 `a81e956` 修复。旧的 `paid-reset-checkout.test.ts` 直接写库后立即读详情，按标准后端测试配置关闭 Redis 单独复跑。独立发行验收首次完成迁移后因缺少应用启动测试环境设置退出 1，补齐临时设置后在全新测试库验收通过。

后端回归命令如下。

```sh
REDIS_ENABLED=true REQUIRE_REAL_REDIS_TESTS=true npm --prefix server test -- \
  --config vitest.http-fulfillment.review.config.ts --reporter=dot \
  src/__tests__/http-fulfillment-v1.test.ts src/__tests__/openapi-contract.test.ts \
  src/__tests__/fulfillment-job-engine.test.ts src/__tests__/fulfillment-review.test.ts \
  src/__tests__/order-cancellation-bridge.test.ts src/__tests__/order-lifecycle-review-regressions.test.ts \
  src/__tests__/faka-bridge-order.test.ts src/__tests__/faka-bridge-lifecycle.test.ts \
  src/__tests__/faka-bridge-worker.test.ts src/__tests__/faka-bridge-merchant-offer.test.ts \
  src/__tests__/faka-bridge-offer-integration.test.ts src/__tests__/cache.test.ts \
  src/__tests__/p7b-auto-provision.test.ts src/__tests__/p7b-webhook-security.test.ts \
  src/__tests__/p7b-webhook-timeout.test.ts src/__tests__/structured-delivery.test.ts \
  src/__tests__/subscription-renewal.test.ts src/__tests__/orders.test.ts \
  src/__tests__/checkout-idempotency.test.ts src/__tests__/checkout-verification.test.ts \
  src/__tests__/traffic-reset.test.ts src/__tests__/governance-v1.test.ts \
  src/__tests__/admin-faka-runtime.test.ts src/__tests__/runtime-settings-multi-process.test.ts \
  src/__tests__/faka-bridge-p1-hardening.test.ts src/modules/admin/product-lifecycle.test.ts \
  src/modules/catalog/productWrite.test.ts src/modules/catalog/publicationReadiness.test.ts \
  src/modules/catalog/publicationReadiness.v2.test.ts src/modules/products/publicAvailability.test.ts \
  src/modules/products/recommendations.test.ts src/modules/products/cacheRevocation.test.ts \
  src/modules/productVideos/productVideos.test.ts src/modules/merchant/offerWrite.v2.test.ts

REDIS_ENABLED=false npm --prefix server test -- \
  --config vitest.http-fulfillment.review.config.ts --reporter=dot src/__tests__/paid-reset-checkout.test.ts
```

- 真实 Redis 组退出 0，34 个文件、403 例通过。覆盖 Redis 失效故障注入、Python 服务真实 HTTP 互通、API/worker 双进程、商城 OpenAPI 及 Faka、`demo_license`、商家 webhook 回归。
- 关闭 Redis 的标准兼容组退出 0，1 个文件、19 例通过。
- 临时 PG16 和 Redis 7 容器均已移除，临时连接配置和 Vitest 配置已删除。

## 第二轮审查修复

- `441a133` 保留最后一次执行首次受理后的 pending 状态，直到取消、查询结果不确定或处理超时。活动凭据不可读时拒绝换地址，恢复性轮换核对可读的活动密钥，过期探测保留原版本失败审计。测试覆盖前两次返回 unknown、随后处理中的查询、人工补录守卫、并发探测以及续费缺幂等键返回 400。
- `9351ee1` 对齐新旧建品请求和实际服务。V2 接收首尾空白和 ASCII 大小写，在服务端转换为小写。非 HTTP 规格拒绝外发字段。正反样本均通过真实后台路由及 OpenAPI 校验。

### 第二轮验证记录

使用 `9351ee1d49053303347ef3119ff54d04a8bc3a9b`、Node `v22.23.1`、npm `10.9.8`。临时 Vitest 配置为 `vitest.http-round2.local.config.ts`，继承仓库配置并设置 `envDir: false`，运行时设置 `DOTENV_CONFIG_PATH=/dev/null`。后端回归沿用[第一轮验证](#第一轮审查修复验证记录)的 34 个真实 Redis 文件和 1 个关闭 Redis 的文件。

| 命令 | 退出码与证据 |
|---|---|
| `OPENSPEC_TELEMETRY=0 npx -y @fission-ai/openspec@2.1.0 validate add-http-fulfillment-v1 --strict` | 0 |
| `npm --prefix server run build` | 0 |
| `npm run check:architecture`、`npm run test:architecture` | 各 0，架构测试 22 例 |
| `npm run check:migrations`、`git diff --check`、`git diff --check 3f2873d..HEAD` | 各 0 |
| `npm --prefix server run db:migrate:deploy` | 0，空 PG16 测试库按完整历史应用 129 项迁移 |
| `REDIS_ENABLED=true REQUIRE_REAL_REDIS_TESTS=true npm --prefix server test -- --config vitest.http-round2.local.config.ts --reporter=dot <第一轮真实 Redis 文件清单>` | 0，34 个文件、405 例通过 |
| `REDIS_ENABLED=false npm --prefix server test -- --config vitest.http-round2.local.config.ts --reporter=dot src/__tests__/paid-reset-checkout.test.ts` | 0，1 个文件、19 例通过 |
| 参考目录中 `python3 -m unittest test_vectors.py`、`node --test signature.test.mjs`、`go test signature.go signature_test.go` | 各 0 |
| `npm --prefix server run package:fulfillment -- <临时发行目录>`、`node scripts/package-fulfillment-web.mjs <临时发行目录>`、`node server/scripts/verify-fulfillment-release.mjs <临时发行目录>` | 各 0，119 项独立 core 迁移通过，覆盖购买、交付、退款和 API/worker 热挂载及停用 |

已确认两个临时容器均由 Docker 移除，临时连接配置和 Vitest 配置已删除。

## 第三轮审查修复

- `c48a470` 在实例锁内检查同实例全部已发布修订。拒绝将已发布密钥带到其他规范化地址，无法读取跨地址历史凭据时返回 409。覆盖退役密钥复用、历史密文损坏、普通同址恢复和使用新密钥换址。
- `ec4b63e` 对齐旧版建品供应商 ID 和 Offer SKU 的 ASCII 校验及小写归一化。两个创建入口的 OpenAPI 拒绝非法保留 ID、孤立 SKU 和非法字符，接受 trim 后合法的 64 字符 SKU。PATCH 契约枚举可写字段并要求修改外发字段时提供结账版本，运行时缺版本返回 409。
- `96356fc` 将历史凭据规则写为独立 OpenSpec 场景。

### 第三轮验证记录

后端和签名验证使用 `ec4b63eab69c75042f594ff68923ab1a6ec33349`、Node `v22.23.1`、npm `10.9.8`。Vitest 临时配置 `vitest.http-round3.local.config.ts` 继承仓库配置并设置 `envDir: false`。运行时设置 `DOTENV_CONFIG_PATH=/dev/null`。

真实 Redis 回归沿用[第一轮验证](#第一轮审查修复验证记录)的 34 个测试文件，并追加以下文件。

```text
src/__tests__/offers.test.ts
src/__tests__/admin-product-audit.test.ts
src/__tests__/admin-product-delivery.test.ts
src/modules/admin/offer-v2.test.ts
src/modules/catalog/adminPublicationRoutes.test.ts
src/modules/catalog/deliveryFileOwnership.test.ts
src/modules/catalog/offerWriteInvalidation.test.ts
src/modules/catalog/platformFulfillment.xboard.test.ts
```

| 命令 | 退出码与证据 |
|---|---|
| `OPENSPEC_TELEMETRY=0 npx -y @fission-ai/openspec@2.1.0 validate add-http-fulfillment-v1 --strict` | `96356fc` 上退出 0 |
| `npm --prefix server run build` | 0 |
| `npm run check:architecture`、`npm run test:architecture` | 各 0，架构测试 22 例 |
| `npm run check:migrations`、`git diff --check 76bc1af..HEAD` | 各 0 |
| `npm --prefix server run db:migrate:deploy` | 0，空 PG16 测试库应用 129 项迁移 |
| `REDIS_ENABLED=true REQUIRE_REAL_REDIS_TESTS=true npm --prefix server test -- --config vitest.http-round3.local.config.ts --reporter=dot <上述文件清单>` | 0，42 个文件、455 例通过 |
| `REDIS_ENABLED=false npm --prefix server test -- --config vitest.http-round3.local.config.ts --reporter=dot src/__tests__/paid-reset-checkout.test.ts` | 0，1 个文件、19 例通过 |
| 参考目录中 `python3 -m unittest test_vectors.py`、`node --test signature.test.mjs`、`go test signature.go signature_test.go` | 各 0 |
| `npm --prefix server run package:fulfillment -- <临时发行目录>`、`node scripts/package-fulfillment-web.mjs <临时发行目录>`、`node server/scripts/verify-fulfillment-release.mjs <临时发行目录>` | 各 0，119 项独立 core 迁移以及购买、交付、退款和 API/worker 热挂载与停用通过 |

定向契约首跑的两条成功用例复用了数据库要求唯一的 SKU。改用不同 SKU 后，契约复跑退出 0。OpenSpec 首次严格校验因需求正文超过 500 字符退出 1，拆为独立场景后退出 0。

验收完成后立即执行 `docker rm -f monexus-http-round3-t3b32b-pg monexus-http-round3-t3b32b-redis`，退出 0。已确认两个容器均移除，临时连接配置与 Vitest 配置已删除。

## 第四轮审查修复

- `c97224d` 在 `PlatformOfferWrite` 两个外部供应商绑定分支显式约束 `deliveryMode: "manual_service"`，与 `normalizeProviderOfferBinding` 及 V2/独立创建入口一致；将 `adminOfferPatchSchema` 的 `name`（50）与 `fixedContent`（5000）长度计数统一为 Unicode 码点（`[...value].length`），与 OpenAPI 正则计量单位一致；在 `server/src/__tests__/openapi-contract.test.ts` 补齐两个 POST 入口的非 `manual_service` 绑定反例与 PATCH 非 BMP 字符（`📦`）边界正反用例。

### 第四轮验证记录

验证基于 `c97224d8f1a4efe815785ace4b73e1a265238db9`、Node `v22.23.1`、npm `10.9.8`，使用独立临时容器 `monexus-m1-c97224d-pg`（PG16，loopback 32892）与 `monexus-m1-c97224d-redis`（Redis 7，loopback 32893），临时 Vitest 配置置于 `/tmp` 并设 `envDir: false`、`DOTENV_CONFIG_PATH=/dev/null`。

| 命令 | 退出码与证据 |
|---|---|
| `OPENSPEC_TELEMETRY=0 npx -y @fission-ai/openspec@2.1.0 validate add-http-fulfillment-v1 --strict` | 0 |
| `npm --prefix server run build` | 0（含 `check:build`） |
| `npm run check:architecture`、`npm run test:architecture` | 各 0，架构测试 22 例 |
| `npm run check:migrations`、`git diff --check 76bc1af..HEAD` | 各 0 |
| 参考目录中 `python3 -m unittest test_vectors.py -v`、`node --test signature.test.mjs`、`go test -v signature.go signature_test.go` | 各 0（Python 2 例、Node 4 例、Go 4 例） |
| `npm --prefix server run db:migrate:deploy` | 0，空 PG16 测试库应用全部迁移及并发治理索引 |
| `REDIS_ENABLED=true REQUIRE_REAL_REDIS_TESTS=true API_RATE_LIMIT_MAX=3000 npm --prefix server test -- --config <tmp-cfg> --reporter=dot src/__tests__/openapi-contract.test.ts src/__tests__/offers.test.ts src/modules/admin/offer-v2.test.ts src/__tests__/http-fulfillment-v1.test.ts src/modules/products/cacheRevocation.test.ts` | 0，5 个文件、54 例通过 |

验收脚本退出时经 `trap` 自动移除 `monexus-m1-c97224d-pg`、`monexus-m1-c97224d-redis` 与临时 Vitest 配置文件。

## Milestone 2 · 管理与结账界面

- Milestone 1 的最终独立审查范围为 `76bc1af..49957de`，结论为 `APPROVE`。Milestone 2 的实现由该快照继续。
- `35e77d8` 接入系统配置页的供应商管理、探测和修订历史，按当前购买表单和供应商白名单建立或修改外发字段。购买与续费展示外发范围并透传报价修订，过期时刷新报价和确认。人工核对按服务端动作和冻结模板补录交付。
- `2a2e3b1` 增加独立浏览器验收配置、隔离环境脚本和三条真实履约旅程。 `a5cc1b4` 为补录旅程复用已发布商品的有效模板属性。

### Milestone 2 验证记录

使用 `a5cc1b4570ca200f13f711a8c0678b39fe2842f2`、Node `v22.23.1`、npm `10.9.8`。浏览器验收脚本创建专用 `monexus_test` 数据库及 Redis，容器名前缀为 `monexus-http-e2e-pg-` 和 `monexus-http-e2e-redis-`。前端、API、worker 和 Python 服务各用独立 loopback 端口。脚本执行完整迁移、测试账号种子和后端构建，Python 服务用临时 SQLite；Vite 设置 `envDir: false`，运行时设置 `DOTENV_CONFIG_PATH=/dev/null`。

定向联调先修正了浏览器定位与发布夹具。轮询器按后端契约在 `NODE_ENV=test` 停用，因此验收脚本单独用开发模式启动环境隔离的 worker，并等待轮询器就绪。

| 实际执行命令 | 退出码与证据 |
|---|---|
| `npm run build` | 0，前端 TypeScript 与 Vite 构建通过 |
| `npm --prefix server run build` | 0，由隔离浏览器验收脚本执行 |
| `npm test` | 0，245 个文件、1993 例通过 |
| `npm run check:architecture`、`npm run test:architecture`、`npm run check:migrations` | 各 0 |
| `git diff --check 76bc1af..HEAD` | 0 |
| `OPENSPEC_TELEMETRY=0 npx -y @fission-ai/openspec@2.1.0 validate add-http-fulfillment-v1 --strict` | 0 |
| `./scripts/verify-http-fulfillment-e2e.sh` | 0，迁移、种子、后端构建及独立栈启动完成 |
| 脚本内 `npm run e2e -- --config playwright.http-fulfillment.config.ts --output <临时结果目录>` | 0，3 条旅程均通过 |

浏览器验证了配置、绑定、披露和 worker 交付，供应商收紧白名单后的旧预览 409 与不可售提示，以及查询不确定后按冻结模板人工补录。最后一条旅程确认订单无取消意图、买家可见交付且积分捕获记录只有一条。

最终运行的容器为 `monexus-http-e2e-pg-284462` 和 `monexus-http-e2e-redis-284462`。验收脚本退出时删除容器、SQLite 和临时结果目录。复核时容器列表无该任务实例，worktree 内 API、worker、Vite 和 Python 夹具进程计数为 0。

## 独立审查与最终收口（Milestone 2）

- 2026-11-29 由主控 Agent（Antigravity）独立逐文件审查 `49957de..611ae05` 并完成 `bf8d005f36819d20cdfbbb268171d74736980fc0` 收口（9 个文件 `+114/-22`，后端零改动）：
  - [P1] `src/components/PurchaseModal.tsx`：修复 `price_changed` 与 `agreement_stale` 重拉预览前过早清空 `lastPreview` 导致并存 HTTP 履约披露变化漏提示、未清二次密码及未重置确认态的问题，同时覆盖非 HTTP ↔ HTTP 切换检测。
  - [P1] `src/components/catalog/AdminPlatformProductWizard.tsx`：模板属性联动通过 `coerceDeliverySelection` 离开 `manual_service` 时同步清空外部绑定与 `externalInputKeys`。
  - [P2] `src/components/catalog/AdminOfferManagerModal.tsx`：补充 `providersLoading` 消除编辑已有 HTTP Offer 时「供应商当前不可绑定」误闪烁，并透出商品编辑器加载失败提示。
  - [P2] `src/components/admin/AdminHttpFulfillmentPanel.tsx` 与 `src/components/admin/AdminFulfillmentReview.tsx`：`probe` 遇 `403` 透出权限/MFA 错误文案；`DeliveryReviewForm` 将 `orderId` 纳入幂等指纹并校验结构化交付合并正文 `≤ 5000` 字符。

### 最终验证记录（`bf8d005f36819d20cdfbbb268171d74736980fc0`）

Node `v22.23.1`、npm `10.9.8`，全部命令均退出 `0`：

| 实际执行命令 | 退出码与证据 |
|---|---|
| `OPENSPEC_TELEMETRY=0 npx -y @fission-ai/openspec@2.1.0 validate add-http-fulfillment-v1 --strict` | 0 |
| `npm run build` | 0（`tsc -b && vite build`） |
| `npm --prefix server run build` | 0（`tsc` + `check:build`） |
| `npm run check:architecture`、`npm run test:architecture`、`npm run check:migrations` | 各 0（架构测试 22 例、迁移安全测试 2 例） |
| `git diff --check 76bc1af..HEAD` | 0 |
| `npm test` | 0，245 个文件、1996 例通过 |
| `bash ./scripts/verify-http-fulfillment-e2e.sh` | 0，隔离 PG16 + Redis 7 + API + worker + Vite + Python 供应商，3 条 Playwright 旅程全过（1.5m） |

## 风险与未验证项

- GitHub Actions `CI OK`（未 push、未建 PR；按 `AGENTS.md` §5，创建 PR 时需携带 `run-e2e` 标签以触发完整 E2E 流水线）。
- 一次早先的进程诊断意外显示了另一测试进程的连接串（未落盘）；后续诊断仅限 PID 和状态。

## 下一步

- 等待仓库 Owner 明确授权后再执行 push 与创建面向 `develop` 的 PR（带 `run-e2e` 标签）。
