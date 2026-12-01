# Handoff: recharge-dual-tier-routing

- Spec / 契约：[proposal.md](proposal.md)、[design.md](design.md)、[路由规格](specs/recharge-payment-routing/spec.md)、[tasks.md](tasks.md)、[Stripe 微信规格](../stripe-wechat-pay/specs/stripe-wechat-pay/spec.md)。
- 审查记录：Antigravity（Gemini）完成阶段 0 评审。Owner 批准四项补强及阶段 1–4。阶段 5 独立审查待启动。
- 写入负责人：GPT（Codex，`gpt-6.2-sol`）。更新日期 2026-12-01。
- 分支 / worktree：`feat/recharge-dual-tier-routing` / `/root/projects/worktrees/monexus-recharge-dual-tier`。
- Base：`origin/develop@e0f07d816a29a79b8f21fd0c29834a9ec67bf5c5`。完整已验证代码范围为 `e0f07d816a29a79b8f21fd0c29834a9ec67bf5c5..249213ddeb3d10ea2347d974cfc2f8b30d85b0b0`。阶段 5 审查范围的 HEAD 为随后的 Handoff 资料提交。可用 `git rev-parse HEAD` 对照交付时给出的完整 SHA。
- 隔离资源：PostgreSQL 16.15 容器 `monexus-recharge-dual-tier-tests`，专属可丢弃库 `monexus_test_recharge_dual_tier`，仅监听 `127.0.0.1:43173`。浏览器前端 `43171`，受控 Express API `43172`。后端定向测试、`verify:quick`（含后端测试）与 E2E 按此顺序串行使用同一库。

## 已完成

- `2002abd86141c2c22963daf1e5ef431cf5f799f7` 起草阶段 0 并同步 Stripe 微信入口。`933826d8716159c4a135de5e0ac7ee48ba12b0eb` 写入四项获批补强，提交前两份严格校验退出码均为 0。
- `a4e9ab768416377ee16bdbb80975bcbdc387a689` 实现维护、金额路由、确定失败证据、幂等完结和关联切换。人工恢复在写事件及执行两个事务内复检关联订单。同步 OpenAPI、模块说明和运维说明。
- 同一提交完成买家三品牌入口、主动选择、维护回落及提额、未知结果恢复和后台维护。浏览器用例真实执行后台维护和买家报价／建单，VMQFox 与 Stripe 渠道接口使用受控 fixture，Stripe 收银台跳转由浏览器拦截至测试页面。
- `249213ddeb3d10ea2347d974cfc2f8b30d85b0b0` 补齐不可解析时间偏移的拒绝和已确认 VMQFox 配置拒绝后的重新报价。代码提交对应下表最终验证。

## 待完成

- Antigravity（Gemini）使用全新独立会话进行阶段 5 固定 SHA 终审。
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

Antigravity 在全新会话读取本交接、已批准规格和 `base..head` 固定差异，执行阶段 5 独立审查。
