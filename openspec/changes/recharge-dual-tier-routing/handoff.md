# Handoff: recharge-dual-tier-routing

- Spec / 契约：[proposal.md](proposal.md)、[design.md](design.md)、[路由规格](specs/recharge-payment-routing/spec.md)、[tasks.md](tasks.md)、[Stripe 微信规格](../stripe-wechat-pay/specs/stripe-wechat-pay/spec.md)。
- 审查记录：Antigravity（Gemini）完成阶段 0 评审。Owner 批准四项补强及阶段 1–4。阶段 5 Round 2 已核验关闭 Round 1 七项发现，并就本轮新增 P1 和 P3 出具 `REQUEST_CHANGES`。两项已修复并通过本地验证，待 Round 3 复审。
- 写入负责人：GPT（Codex，`gpt-6.2-sol`）。更新日期 2026-12-01。
- 分支 / worktree：`feat/recharge-dual-tier-routing` / `/root/projects/worktrees/monexus-recharge-dual-tier`。
- Base：`origin/develop@e0f07d816a29a79b8f21fd0c29834a9ec67bf5c5`。完整已验证代码范围为 `e0f07d816a29a79b8f21fd0c29834a9ec67bf5c5..80b8c6ce0e84c98da35011c3d9a00f645727f47f`。Round 3 增量和验证见文末。
- 隔离资源：PostgreSQL 16.15 容器 `monexus-recharge-dual-tier-tests`，专属可丢弃库 `monexus_test_recharge_dual_tier`，仅监听 `127.0.0.1:43173`。浏览器前端 `43171`，受控 Express API `43172`。后端定向测试、`verify:quick`（含后端测试）与 E2E 按此顺序串行使用同一库。

## 已完成

- `2002abd86141c2c22963daf1e5ef431cf5f799f7` 起草阶段 0 并同步 Stripe 微信入口。`933826d8716159c4a135de5e0ac7ee48ba12b0eb` 写入四项获批补强，提交前两份严格校验退出码均为 0。
- `a4e9ab768416377ee16bdbb80975bcbdc387a689` 实现维护、金额路由、确定失败证据、幂等完结和关联切换。人工恢复在写事件及执行两个事务内复检关联订单。同步 OpenAPI、模块说明和运维说明。
- 同一提交完成买家三品牌入口、主动选择、维护回落及提额、未知结果恢复和后台维护。浏览器用例真实执行后台维护和买家报价／建单，VMQFox 与 Stripe 渠道接口使用受控 fixture，Stripe 收银台跳转由浏览器拦截至测试页面。
- `249213ddeb3d10ea2347d974cfc2f8b30d85b0b0` 补齐不可解析时间偏移的拒绝和已确认 VMQFox 配置拒绝后的重新报价。代码提交对应下表最终验证。

## 待完成

- Antigravity（Gemini）使用全新独立会话对 Round 2 修复做 Round 3 固定 SHA 复审。
- 根据独立审查结论处理发现。PR、CI 与发布由 Owner 的后续授权推进。

## 已批准的设计决策

- Owner 2026-12-01 确定同品牌满额优先 VMQFox、三主入口加更多选项、同步 Stripe 微信入口说明、V1 与开关 C 同批交付。见 [proposal.md](proposal.md#what-changes)。
- Owner 2026-12-01 确定 GPT 全栈单写、Antigravity 阶段 0 评审与阶段 5 独立终审，并批准确定失败证据及幂等完结、固定锁顺序、人工恢复两次复查和补充交互。见 [design.md](design.md)。

## 风险与阻断

- VMQFox 首次调用的明确监控离线拒绝可证明这次请求未创建付款。同一远端键先收到超时或已有并发恢复，再收到离线拒绝时，原结果仍按未知处理并保留额度。见 [orderLifecycle.ts](../../../server/src/modules/recharge/orderLifecycle.ts) 及定向测试。
- [OpenAPI](../../../docs/superpowers/specs/monexus-api-openapi.json) 已补齐 `vmqfox` 并对修改的充值及维护契约验证 OAS 3.0.3。全文件扫描发现基线已有 27 处缺少 `type` 的 `nullable: true` 和 9 处 `$ref` sibling，当前与基线的位置及类型集合完全相同。
- 重点复核来源／后继的关联锁顺序、迟到成功、人工防双补发及首次确定拒绝与重放的竞态。

## 验证记录

除另有标注，均在干净的代码提交 `249213ddeb3d10ea2347d974cfc2f8b30d85b0b0` 通过。使用现有 Node 22.23.1 和 npm 10，后端构建用 `NODE_OPTIONS=--max-old-space-size=4096`，避免默认 Node 堆耗尽。

| 命令 | 退出码与结果 |
| --- | --- |
| `npm --prefix server run db:migrate:deploy` | 0，专属 PostgreSQL 16 空库成功应用全部 132 条迁移。该命令在 `a4e9ab768416377ee16bdbb80975bcbdc387a689` 运行，最终代码提交通过 `verify:quick` 再次执行确认无待应用迁移 |
| `npm --prefix server run db:generate` | 0，包含在最终 `verify:quick` |
| `npm --prefix server test -- --reporter=verbose src/__tests__/recharge-user-api.test.ts src/__tests__/recharge-concurrency.test.ts src/__tests__/payment-runtime-settings.test.ts src/__tests__/recharge-events-credit.test.ts src/__tests__/openapi-contract.test.ts src/__tests__/recharge-payment-routing.test.ts src/__tests__/recharge-reconcile-resolution.test.ts src/modules/payment/providers/vmqfox/vmqfox.test.ts` | 0，8 文件 137 项通过 |
| `npm test -- src/pages/RechargePage.test.tsx src/styles/tailwindVarOpacity.test.ts src/components/admin/VmqfoxMaintenancePanel.test.tsx` | 0，3 文件 36 项通过 |
| `NODE_OPTIONS=--max-old-space-size=4096 npm --prefix server run build` | 0 |
| `npm run build` | 0，输出既有分包体积提示 |
| `npm run test:architecture` | 0，22 项通过 |
| `npm run check:architecture` | 0 |
| `npm run check:migrations` | 0，2 项通过及历史迁移检查通过 |
| `npm run verify:quick` | 0，后端直接变更 2 文件 65 项，前端受影响 13 文件 101 项 |
| `CI=1 E2E_BASE_URL=http://127.0.0.1:43171 RECHARGE_E2E_API_PORT=43172 npm run e2e -- e2e/recharge-payment-routing.spec.ts --workers=1 --retries=0 --trace=off` | 0，Chromium 1 项通过 |
| `openspec validate recharge-dual-tier-routing --strict` | 0，阶段 4 规划产物 |
| `openspec validate stripe-wechat-pay --strict` | 0，阶段 4 规划产物 |
| `git diff --check origin/develop..HEAD` | 0 |

专属测试库通过 `TEST_DATABASE_URL` 与 `DATABASE_URL` 显式指定。运行 `verify:quick` 时，在 PATH 前放置仅拦截该脚本三条 Docker 引导命令的临时包装，避免创建默认库。包装检查专属库连通，脚本继续执行实际迁移及测试。默认阈值识别到 275 个受影响的后端文件，按脚本规则执行直接变更的 2 个文件。前端浏览器使用 `npm run dev -- --host 127.0.0.1 --port 43171 --strictPort`。

## 未运行 / 无法验证

- 后端全量、完整 E2E 套件、GitHub CI 和真实三方收付款未运行。定向 E2E 验证实际应用到受控 Stripe 跳转，不涉及真实渠道资金。
- OpenAPI 全文件遗留格式问题及独立审查结论见上。

## 下一步

Antigravity 在全新会话读取本交接、已批准规格和 Round 3 固定差异，独立核验 Round 2 两项发现。

## Round 1 修复与 Round 2 交接

Antigravity Round 1 对 `e0f07d816a29a79b8f21fd0c29834a9ec67bf5c5..160f8f038b9fcc8238fcaa1a3fcb7e6464d37463` 出具 `REQUEST_CHANGES`。以下修复由写入负责人落实，发现关闭由 Round 2 独立复审确认。

- **P1 #1** 轮询、关单和支付完成共用终态事实核验及证据写入，按订单、意图、尝试锁定。在有效终态前保留额度，`reconcile_required` 继续由对账处置。首次确定创建失败保存证据，重复请求的拒绝仍保留原未知结果。
- **P1 #2** 管理端订单详情、列表和对账返回两端关联状态，包含付款、入账时间及入账标识。两处人工恢复复检可将阻断订单及其状态定位到 409 错误详情。
- **P1 #3** 新增已验证成功先落库、维护提交顺序及历史版本恢复、时间相等和权限、报价失效、额度、幂等冲突、轮询终态与后继未付后放行的回归。组件覆盖手选 Stripe、金额区间空档、日／月额度、乱序报价和权限拒绝。
- **P2 #4** 买家订单列表与详情使用同一关联查询和切换投影。
- **P2 #5** 维护期间当前金额已有可付款方式时不展示提额建议。
- **P2 #6** 维护面板重载后清理读取错误，冲突提示保留到下次操作。上海时间输入兼容分钟、秒及浏览器自动补零。
- **P3 #7** 订单详情和取消 200 响应引用 `RechargeOrder`，由真实路由集成测试做严格 OAS 3.0.3 校验。OpenAPI 扫描未增加 `$ref` sibling 或无类型的 `nullable: true`。

### 固定快照

- Round 1 → 已验证修复提交 `160f8f038b9fcc8238fcaa1a3fcb7e6464d37463..8e63f4ed8f04995a37ba45a46da334f1e2c77d49`。
- 完整累计代码范围 `e0f07d816a29a79b8f21fd0c29834a9ec67bf5c5..8e63f4ed8f04995a37ba45a46da334f1e2c77d49`。Round 2 最终 HEAD 为添加本节的 Handoff 提交，由 `git log -1 --format=%H -- openspec/changes/recharge-dual-tier-routing/handoff.md` 定位。

### Round 1 修复验证

代码检查在干净提交 `8e63f4ed8f04995a37ba45a46da334f1e2c77d49` 执行。专属容器 PostgreSQL 16.15 在 `43173`，专属库为 `monexus_test_recharge_dual_tier`，浏览器前端 `43171`，受控 API `43172`。定向后端、`verify:quick` 与 E2E 串行使用该库。沿用前文所述 Docker 引导隔离方式。Node 22.23.1，构建用 `NODE_OPTIONS=--max-old-space-size=4096`。

| 命令 | 退出码与结果 |
| --- | --- |
| `npm --prefix server run db:migrate:deploy` | 0，验证启动时从空库应用 132 条迁移，`verify:quick` 在修复 SHA 重核 |
| `npm --prefix server test -- --reporter=verbose src/__tests__/recharge-user-api.test.ts src/__tests__/recharge-concurrency.test.ts src/__tests__/payment-runtime-settings.test.ts src/__tests__/recharge-events-credit.test.ts src/__tests__/openapi-contract.test.ts src/__tests__/recharge-payment-routing.test.ts src/__tests__/recharge-reconcile-resolution.test.ts src/modules/payment/providers/vmqfox/vmqfox.test.ts` | 0，8 文件 145 项 |
| `npm test -- src/pages/RechargePage.test.tsx src/components/admin/VmqfoxMaintenancePanel.test.tsx src/styles/tailwindVarOpacity.test.ts src/components/admin/recharge/AdminRechargeOrders.test.tsx src/components/admin/recharge/AdminRechargePage.test.tsx` | 0，5 文件 55 项 |
| `npm --prefix server run build` | 0 |
| `npm run build` | 0，既有构建分包提示 |
| `npm run test:architecture` | 0 |
| `npm run check:architecture` | 0 |
| `npm run check:migrations` | 0 |
| `npm run verify:quick` | 0，后端 73 项、前端 125 项 |
| `CI=1 E2E_BASE_URL=http://127.0.0.1:43171 RECHARGE_E2E_API_PORT=43172 npm run e2e -- e2e/recharge-payment-routing.spec.ts --workers=1 --retries=0 --trace=off` | 0，Chromium 1 项 |
| `openspec validate recharge-dual-tier-routing --strict` | 0 |
| `openspec validate stripe-wechat-pay --strict` | 0 |
| `git diff --check` | 0 |

真实渠道付款、全量端到端和 GitHub CI 留待后续。Round 2 审查以固定快照和本交接为输入。

## Round 2 修复与 Round 3 交接

- **P1** 微信直连仅接受 `mchid`、`appid` 均匹配的未付终态。只有 `CLOSED`、`REVOKED`、`PAYERROR` 可在省略金额时写入终态证据并释放额度。显式无效金额降为未知。微信返回正金额和其他渠道继续严格校验实付金额。回归覆盖买家取消、后台轮询、错误金额与身份、日月额度释放和 VMQFox 的零金额反例。
- **P3** 对账批次执行结果和已完成批次重放的预览项均加载充值订单的切换关联。后台路由回归覆盖两种响应携带同一后继关联及入账状态。
- 已验证增量 `3880953645c48cb2fde52a4d742493db2c10114d..80b8c6ce0e84c98da35011c3d9a00f645727f47f`。最终 HEAD 为添加本节的纯文档提交，用 `git log -1 --format=%H -- openspec/changes/recharge-dual-tier-routing/handoff.md` 定位。

### Round 2 修复验证

除准备环境和修复前复现外，下表在干净代码提交 `80b8c6ce0e84c98da35011c3d9a00f645727f47f` 运行。Node 22.23.1，后端构建和测试使用 `NODE_OPTIONS=--max-old-space-size=4096`。后端定向测试串行使用专属 PostgreSQL 容器 `monexus-recharge-dual-tier-tests`、专属库 `monexus_test_recharge_dual_tier`、端口 `127.0.0.1:43173` 和 `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000`。测试结束后容器已停止。

| 命令 | 退出码与结果 |
| --- | --- |
| `npm --prefix server run db:migrate:deploy` | 0，专属空库应用 132 条迁移 |
| `npm --prefix server test -- src/__tests__/recharge-payment-routing.test.ts -t 'WeChat reservations\|exposes both links'` | 1，修复前预期失败，复现未付关单仍占额、非法金额或身份未降级及预览关联缺失 |
| `npm --prefix server test -- src/__tests__/recharge-user-api.test.ts src/__tests__/recharge-concurrency.test.ts src/__tests__/payment-runtime-settings.test.ts src/__tests__/recharge-events-credit.test.ts src/__tests__/openapi-contract.test.ts src/__tests__/recharge-payment-routing.test.ts src/__tests__/recharge-reconcile-resolution.test.ts src/modules/payment/providers/vmqfox/vmqfox.test.ts src/modules/payment/providers/wechatPay/wechatPay.test.ts` | 0，9 文件 171 项通过 |
| `npm --prefix server run build` | 0 |
| `npm run build` | 0，输出构建提示 |
| `npm run test:architecture` | 0，22 项通过 |
| `npm run check:architecture` | 0 |
| `npm run check:migrations` | 0，2 项通过及历史迁移检查通过 |
| `git diff --check` 和 `git diff --check 3880953645c48cb2fde52a4d742493db2c10114d..HEAD` | 0 |

本轮按指定范围复验。E2E、`verify:quick`、全量测试和 GitHub CI 未重跑。微信响应由测试夹具提供，未验证真实渠道交易。

## PR #420 CI 修复

按 Owner 授权，将 `origin/develop@c6a313e631d7d0ee547ef68ebcbe3f79a163a8cc` 普通合并到功能分支，合并提交为 `2741d74eece6ca099f8eed464dfaeb522d439c9e`。修复提交为 `046a092ab3e3a9249b8439eaec58a35e8b57048b`。

- 充值路由迁移纳入历史重放排除清单，保留已合入的支持工单迁移。升级测试校验旧行值及新增可空字段。共享的后端测试清理显式清空维护状态和切换关联表。
- 将 Playwright 受控服务移入 `server/src/__tests__/rechargeRoutingE2eFixture.ts`，更新 fork 路径。夹具文件名不匹配 Vitest 执行规则 `src/**/*.test.ts`。GitHub CodeQL 告警状态以推送后的检查为准。

### 本轮验证

以下代码检查对应修复提交的文件内容。后端 shard、定向迁移重放、Chromium E2E 使用专属容器 `monexus-recharge-dual-tier-tests` 与专属库 `monexus_test_recharge_dual_tier` 串行执行。数据库为 `127.0.0.1:43173`，浏览器前端为 `43171`，夹具 API 为 `43172`。E2E 前重启专属容器并重新应用迁移，结束后容器及临时服务均已停止。

| 命令 | 退出码与结果 |
| --- | --- |
| `git fetch origin`、`git merge --no-edit origin/develop` | 均为 0，无合并冲突 |
| `npm ci --no-audit --no-fund`、`npm --prefix server ci --no-audit --no-fund` | 均为 0，使用合入后的锁文件 |
| `npm --prefix server run db:generate` | 0 |
| `DATABASE_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy` | 两次均为 0，各应用 137 条迁移 |
| `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- --shard=3/6` | 0，完整 shard 58 文件、540 项通过，耗时 290.23 秒，零失败 |
| `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/recharge-migration-replay.test.ts` | 0，1 文件、3 项通过 |
| `CI=1 E2E_BASE_URL=http://127.0.0.1:43171 RECHARGE_E2E_API_PORT=43172 npm run e2e -- e2e/recharge-payment-routing.spec.ts --workers=1 --retries=0 --trace=off` | 0，Chromium 1/1 |
| `NODE_OPTIONS=--max-old-space-size=4096 npm --prefix server run build`、`npm run build` | 均为 0 |
| `npm run test:architecture`、`npm run check:architecture`、`npm run check:migrations` | 均为 0 |
| `openspec validate recharge-dual-tier-routing --strict`、`openspec validate stripe-wechat-pay --strict` | 均为 0，CLI 2.1.0 |
| `git diff --check`、`git diff --cached --check`、`git diff --check HEAD` | 均为 0 |
