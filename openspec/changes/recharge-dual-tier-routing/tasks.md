# Tasks

进入以下任务前由 Antigravity（Gemini）完成阶段 0 规格评审，并由 Owner 批准本 change。GPT（Codex）是唯一写入负责人。

## 1. 后端、迁移与接口契约

- [ ] 1.1 增加 VMQFox 维护状态和前向兼容迁移。实现后台读写、版本校验、UTC 到期和同事务审计。后端集成测试验证默认关闭、授权拒绝、结束时间边界、两个管理员竞争及写入失败回滚。
- [ ] 1.2 在配置、报价和建单中接入同一 VMQFox 准入规则，扩展每条路径的有效金额范围与维护投影。后端集成测试验证遗留和数据库两种模式、停收优先级、金额交集、跨实例读取、维护与建单的两个提交顺序，以及旧单恢复。
- [ ] 1.3 扩展稳定原因码，保留 VMQFox 离线与配置拒绝的分类，将未识别报文归为未知。持久化结构化证据，在确定无远端付款时同事务释放占额并完结幂等记录。409 含本人订单 ID 和原因。用受控渠道响应覆盖确定拒绝、未知、远端仍可付和原请求重放，验证同一远端请求标识。
- [ ] 1.4 实现来源订单绑定报价、唯一后继和建单中的交易状态复查。后端集成测试验证两组报价及幂等键竞争、404、报价失效、金额／币种／品牌错配、额度并发、成功事实先到及迟到对账。验证历史订单和后继可恢复查询，并验证人工恢复入队和实际执行按相同锁顺序校验后继。
- [ ] 1.5 同步 OpenAPI 的配置、维护读写、报价来源、结果状态、停收及失败响应，补齐已被请求校验接受的 `vmqfox` 枚举项。用 `npm run check:architecture` 及定向接口测试核对路由和示例，更新相关模块契约及运维说明。

## 2. 充值及后台界面

- [ ] 2.1 接入充值配置 DTO，按金额和「微信支付」「支付宝」「银行卡」组织入口，保留更多选项。前端组件测试覆盖满额默认 VMQFox、用户手选 Stripe、动态有效最低额、区间空档、品牌不可用、USD 和沙箱入口。
- [ ] 2.2 实现维护态的同品牌满额回落、小额保留和合法提额，处理停收后的单次静默重拉，并覆盖仅 VMQFox 维护态和小额 monitor_offline 重试／提额。前端组件测试覆盖无额度时隐藏建议、旧响应不覆盖新选择、金额和条款变化需重新确认。
- [ ] 2.3 在付款失败和结果页接入切换资格、原请求重放、同品牌切换报价和 Stripe 跳转。用组件测试验证确定失败可见、未知结果保持处理中、新报价使用新幂等键、保留安全返回目标及报价重新确认。
- [ ] 2.4 在后台支付设置提供 VMQFox 一键维护和可选结束时间。前端组件测试覆盖正常、权限拒绝、过期版本、读回最新状态和维护与停收叠加提示。

## 3. 关键旅程与集成验证

- [ ] 3.1 按 [测试策略 §2–5](../../../docs/testing-policy.md) 为支付与后台高危配置留一条跨端浏览器冒烟。覆盖管理员开启维护、买家同品牌满额报价及走到受控 Stripe Checkout 跳转。优先扩展满足条件的既有用例，缺少时添加一条。运行 `npm run e2e -- <选定的-spec-路径>`，只使用独立测试库与服务端口和受控渠道 fixture，全量门禁在获准创建 PR 时带 `run-e2e` 标签。
- [ ] 3.2 对完成的迁移在可丢弃的 `monexus_test` 库执行 `npm --prefix server run db:generate`、`DATABASE_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy`。后端以一个进程执行 `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/recharge-user-api.test.ts src/__tests__/recharge-concurrency.test.ts src/__tests__/payment-runtime-settings.test.ts src/__tests__/recharge-events-credit.test.ts`，加上本次新增的定向用例。用退出码以及拒绝／未知／重放断言记录证据。
- [ ] 3.3 前端运行 `npm test -- src/pages/RechargePage.test.tsx` 及本次涉及的后台维护组件用例。运行 `npm run verify:quick` 复核受影响的测试。记录实际使用的文件、隔离库名、退出码和提交 SHA。

## 4. 构建、仓库检查与审查交接

- [ ] 4.1 运行 `npm --prefix server run build`、`npm run build`、`npm run test:architecture`、`npm run check:architecture` 和 `npm run check:migrations`。用固定版本运行 `openspec validate recharge-dual-tier-routing --strict` 与 `openspec validate stripe-wechat-pay --strict`。将实际命令、退出码、SHA 和未执行项写入 [handoff.md](handoff.md)。
- [ ] 4.2 冻结 `base..head`，在 [handoff.md](handoff.md) 记录验证和测试环境证据，交由 Antigravity（Gemini）在全新独立会话终审。写入负责人修复发现，审查者在新 SHA 复核。阶段结束以审查记录及最终 `CI OK` 为证据。
