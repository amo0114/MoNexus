# 交接 · 服务端依赖安全更新与推荐事件批次上限

- Owner 于 2026-12-02 授予本地实施、验证和提交权限。[任务契约](chore-deps-server-security-quick.contract.md)
- Codex 为本轮唯一写入负责人，更新日期 2026-12-02。独立审查待执行。
- 分支 `chore/deps-server-security-quick`，工作树 `/root/.t3/worktrees/MoNexus-new/t3-371008f1-90073620316c9cfa`，基线 `origin/develop@4c9a177591758eb898253b9af2c5b90bc6a03ce4`。
- 已验证的实现提交为 `a6a5f64d58b244d3dd867023c3b6c21296a8e9b5`。验证期间的实现文件与该提交一致。最终 HEAD 为交接文档提交，可用 `git log -1 --format=%H -- docs/handoffs/chore-deps-server-security-quick.md` 定位。

## 实施

- `server/` 将 Ajv 精确固定为 `8.20.0`，Vitest 声明升级为 `^4.1.12` 并锁定 Vitest 与同版本的 `@vitest/*`。服务端 Vite 为 `8.4.0`。
- npm 10 原位更新 Vitest 时出现 Arborist `edgesOut` 异常，显式指定现有 Vite 版本后仍出现。使用 `--legacy-peer-deps` 在临时副本生成 Vitest 条目，最终锁文件只吸收相关条目，保留现有 Vite、Prisma 和其他包的锁条目。标准 `npm ci` 验证最终锁文件通过。
- `POST /api/recommendations/events` 在可选认证后、Zod 校验前检查 `events` 长度，和 schema 共用 12 条限制。超限时返回 `400 VALIDATION_ERROR`，详情保留 `body.events` 和原有的上限消息。回归覆盖 12 条通过并写入，以及超限时跳过校验与服务调用。
- 三个官方 tarball 的实际 SHA-512 与锁文件相符，包内均无 `preinstall`、`install`、`postinstall`、`prepare` 或包根目录的 `binding.gyp`，锁条目均无 `hasInstallScript`。Ajv 带 `prepublish` 构建脚本。[Ajv tarball](https://registry.npmjs.org/ajv/-/ajv-8.20.0.tgz)、[Vitest tarball](https://registry.npmjs.org/vitest/-/vitest-4.1.12.tgz)、[mocker tarball](https://registry.npmjs.org/@vitest/mocker/-/mocker-4.1.12.tgz)。
- 2026-12-02 对照 `npm --prefix server audit --json`，8 项降为 5 项，Ajv、Vitest、`@vitest/mocker` 的 3 项中危条目消失。剩余 5 项高危条目为 `@prisma/config`、`deepmerge-ts`、`effect`、`prisma` 和 `zod`。[GHSA-2g4f-4pwh-qvx6](https://github.com/advisories/GHSA-2g4f-4pwh-qvx6)、[GHSA-82fw-gwwq-j7x9](https://github.com/advisories/GHSA-82fw-gwwq-j7x9)、[GHSA-qxg6-89mg-rqv8](https://github.com/advisories/GHSA-qxg6-89mg-rqv8)。

## 验证记录

本地验证使用 Node `22.23.1`、npm `10.9.8`。PostgreSQL 16 容器 `monexus-deps-server-quick-tests` 使用动态端口 `127.0.0.1:32769`，专属测试库为 `monexus_test_deps_server_quick`。`TEST_DATABASE_URL` 和 `DIRECT_URL` 均指向该测试库，`DOTENV_CONFIG_PATH=/dev/null`。测试运行期间为减少 `TRUNCATE` 的磁盘同步等待，仅在专属容器内关闭 `fsync`，进程退出后移除容器。

| 命令 | 退出码与结果 |
| --- | --- |
| `npm ci --no-audit --no-fund`、`npm --prefix server ci --no-audit --no-fund` | 均为 0。服务端使用标准参数安装 |
| `npm --prefix server ls ajv vite vitest @vitest/mocker` | 0，依赖树无 `ELSPROBLEMS` |
| `DOTENV_CONFIG_PATH=/dev/null npm --prefix server run db:generate` | 0，Prisma Client `6.19.3` |
| `DATABASE_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy` | 0，应用 137 条迁移，治理索引就绪 |
| `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/modules/recommendationEvents/events.test.ts src/lib/productCatalog/templates/validate.test.ts src/modules/catalog/templates/schema.integration.test.ts src/modules/catalog/contentCopilot/ src/modules/catalog/draftAssistant/ src/modules/merchant/agent/ src/__tests__/{product-content-copilot,product-draft-assistant,merchant-agent,ai-merchant-agent-foundation,business-time-boundaries}.test.ts` | 0，13 个文件、208 项通过 |
| `NODE_OPTIONS=--max-old-space-size=4096 npm --prefix server run build` | 0，TypeScript 与后续模板注册表加载均通过 |
| `npm run test:architecture`、`npm run check:architecture`、`npm run check:migrations` | 均为 0，22 项架构测试与 2 项迁移安全测试通过 |
| `npm --prefix server audit --json` | 基线和更新后均为 1，剩余高危条目 5 项 |
| `git diff --check`、`git diff --cached --check` | 均为 0 |
| `docker rm -f monexus-deps-server-quick-tests` | 0，`docker ps -a` 按容器名筛选为空 |

## 交付范围

本轮交付本地提交，工作树干净。完整后端套件、Playwright E2E 和 GitHub CI 超出定向验证范围。Dependabot 告警在合入后由 GitHub 刷新。下一步由独立审查者核对基线到最终 HEAD 的差异。
