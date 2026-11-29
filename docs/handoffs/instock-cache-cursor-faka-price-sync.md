# 商城游标与 Faka 价格投影修复交接

- 契约 [instock-cache-cursor-faka-price-sync.contract.md](instock-cache-cursor-faka-price-sync.contract.md)
- 写入负责人为当前 T3 Codex 实现线程。更新时间为 2026-11-29。
- 分支为 `fix/instock-cache-cursor-faka-price-sync`。验证基线为 `76bc1afa658a2d26d95cc1d7389762d5f1ff7d64`，包含本任务未提交的后端实现和测试。
- 验证使用 Node 22.23.1、npm 10.9.8、独立 PostgreSQL 16 库 `monexus_test_stock_price` 和独立 Redis 7。临时 Vitest 配置沿用仓库配置并设置 `envDir: false`，`DOTENV_CONFIG_PATH` 指向 `/dev/null`。

## 结果

- `inStock` 进入列表缓存键，v6 隔离旧版本缓存，分页游标继续随页缓存。游标绑定的搜索、分类、受众、商家、排序和两个布尔筛选在缓存键均有对应维度。是否启用可兑由缓存中的实际 `maxPrice` 区分。
- 后台追加 Faka 规格后，在原事务内同步 `Product` 投影。Faka 同步确认和规格重新绑定已调用投影同步。首次导入仍创建草稿并在发布时同步。本次范围是追加规格的写路径，历史已出现的旧价需要单独处理。

## 验证记录

| 命令 | 退出码与结果 |
| --- | --- |
| `npm --prefix server run build` | 首次 2，已有安装缺少 `web-push` 与类型声明。恢复锁定依赖并重新生成 Prisma Client 后重跑为 0。 |
| `npm --prefix server ci --ignore-scripts --no-audit --no-fund` | 0，恢复锁定依赖。 |
| `prisma generate --schema prisma/schema.prisma` | 0，在临时目录使用复制的 schema，生成到后端依赖目录。 |
| `node server/scripts/migrate-deploy.mjs` | 0，从临时目录执行仓库部署入口，127 个迁移全部应用。 |
| `npm run check:architecture && npm run test:architecture` | 两条均为 0，架构、OpenAPI 引用和 22 个规则测试通过。 |
| `REDIS_ENABLED=false npm --prefix server test -- --config "$TEST_CONFIG" src/lib/productCatalog/publicCache.audience.test.ts` | 0，5 例通过。 |
| `REDIS_ENABLED=false npm --prefix server test -- --config "$TEST_CONFIG" src/modules/products/listOptions.test.ts src/modules/admin/fakaCatalogAdmin.test.ts` | 0，6 例通过。Xboard 容量使用测试替身。 |
| `REDIS_ENABLED=true REQUIRE_REAL_REDIS_TESTS=true REDIS_URL="$TEST_REDIS_URL" npm --prefix server test -- --config "$TEST_CONFIG" src/modules/products/cacheRevocation.test.ts` | 0，5 例通过，0 跳过。 |
| `git diff --check` | 0。 |

全量后端测试、浏览器 E2E 和 CI 留待后续验证。下一步由 Owner 审查工作区改动。
