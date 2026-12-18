# Handoff: add-paid-customer-service-v1

- Spec / 契约: `openspec/changes/add-paid-customer-service-v1/`（同步修订 `docs/specs/ai-foundation.md` §3.4）
- 审查记录:
  - Round 1（`19b3e529..53d2bbb8`，固定 Astra review 线）：`REQUEST_CHANGES`（3 P0 + 9 P1 + 4 P2 + 1 P3）。
  - Round 2（`53d2bbb8..da5f13c8`，固定 Astra review 线）：`REQUEST_CHANGES`（关闭 9 项，剩余/新归并 3 P0 + 6 P1 + 2 P2 = 11 findings），已全量修订至 Round 3 快照待终审复核。
- 写入负责人: Neon 主线程（更新时间 2026-12-19）
- 分支 / worktree: `feat/add-paid-customer-service-v1` / `/root/projects/worktrees/paid-customer-service-spec`
- Base: `origin/develop@19b3e5290a23e97366ff59c67c3f0d87ae46446f`；已验证 revision: 待提交 Round 3 修订快照
- 隔离资源: 仅规格提案变更，未连接测试库、未启动开发服务或容器

## 已完成（附证据）

- 完成 Round 1（17 findings）与 Round 2（11 findings）全部独立审查缺陷的根治修订：
  - **P0-R2-01**：全额退款强制 `revokeEntitlement=true`（传 `false` 返 `400`），规范化 `reasonCategory`（`outage_refund` 必填 `outageEventId`），冻结 FIFO 补偿额度消耗（`usedBonusReplies = max(0, usedReplies - includedReplies)`）与延长天数已使用判定（`dbNow > originalEndsAt && endsAt > originalEndsAt`），已消耗补偿禁全额退。
  - **P0-R2-02**：严禁单笔退款级联吊销另一笔独立已付款购买单；吊销当前 `active` 时若存在已付 `scheduled`，同事务无缝提前激活 `scheduled` 保留其完整天数与额度。
  - **P0-R2-03**：核实基线锁常量后，将 `pg_advisory_xact_lock_shared(20261008, 1)`（与 `admin/aiSettings.ts:67` 串行）与 `pg_advisory_xact_lock_shared(20260727, uid)`（按 `uid ASC`，与 `accountGovernance/service.ts:30`、`merchantGovernance/lifecycle.ts` 串行）纳入全局无死锁偏序与发布检查点 ③；三检查点显式补全渠道开启谓词（售前 `preSalesEnabled && preSalesAiEnabled`、售后 `afterSalesAiEnabled`）并明确在途网络请求撤权禁写回。
  - **P1-R2-01**：区分正常 worker 写回（强校验 `leaseUntil > clock_timestamp()`）与专用超限过期任务回收器 `cs-ai-task-reaper`（独立过期 CAS：`status='leased' AND leaseToken=$expected AND leaseUntil <= clock_timestamp() AND attemptCount >= maxAttempts`，按 `会话→任务` 锁序释放槽位并受代次守卫）。
  - **P1-R2-02**：统一自然到期收尾锚点为原 `entitlement.endsAt`（绝不因 cron 延迟延长）；试用归零与即时吊销锚定 `dbNow`；未回填期间所有准入/上限/AI 判定一律按服务段逻辑有效状态执行。
  - **P1-R2-03**：恢复 `action='reply'` 非空 1–800 字、`action='clarify'` 非空 1–200 字、`action='handoff'` `replyText=null` 强约束，增加极性一致性与主体-数值配对校验（拦截否定反转与数值错配，必要时回退预批准标准答复或转人工）。
  - **P1-R2-04**：明确 `aiDisclosureVersion` / `aiDisclosureEffectiveAt` 可执行告知锚点（老会话历史消息与旧客户端消息绝不外发给模型、不阻塞人工）；冻结「先扫描完整未截断原文 → 再截断 → 再复核最终载荷」顺序；任务 7.1 显式纳入既有售后页面 `SupportTicketPage.tsx` 改造。
  - **P1-R2-05**：以三态开关（`csPreSalesMode`/`csTrialMode`/`csPaidPurchaseMode`: `off | pilot | all`）与 `customerServiceAiAudience` 交叉强校验重构 M1–M4 准入矩阵，下单事务二次校验店铺实际交付资格。
  - **P1-R2-06**：`CustomerServiceOutageCompensation` 增加 `@@unique([purchaseOrderId, idempotencyKey])`，退款与补偿统一“先重放 → 后互斥/CAS”顺序。
  - **P2-R2-01**：`runSystemAiTask` 获锁后单次读取 `clock_timestamp()` 同用于上海日界统计与显式写入 `AiGeneration.createdAt`。
  - **P2-R2-02**：`design.md` 补全 13 行完整接待状态与计时字段转移表（明确组合等待窗、真人回复清空 `claimExpiresAt`、仅存在未回应买家新消息超时才释放失联、`clarifyConsecutive` 归零时机）。

## 待完成

- 运行 `openspec validate add-paid-customer-service-v1 --strict` 与 `git diff --check`。
- 提交 Round 3 快照，发给固定 Astra review 线执行 Round 3 终审复核，拿到最终评审结论后推送分支并创建 PR 到 `develop`。

## 已批准的设计决策

- Owner 拍板（2026-12-19）全部 5 条。
- Astra 方案线对齐与 Astra review 线 Round 1 / Round 2 全部修订意见。

## 风险与阻断（及核查到的存量基线差异）

- **核查到的存量代码/文档差异（遵循 AGENTS.md §1，未顺手改写无关章节，上报 Owner）**：
  1. `docs/specs/ai-foundation.md` §15.1 要求 `AI_ENABLED=true` 缺 Key 时启动 `process.exit(1)`，而实际 `server/src/config/index.ts:958-960` 故意不做启动中止、改由 `runtimeConfig.ts:10` 运行时置 `credentialError=true`。
  2. `AiRuntimeConfig.merchantAgentAudience` 与 `Merchant.agentPilot` 已合入代码但未写入 `ai-foundation.md` §15.2；`server/package.json` 固定 `undici@7.30.2` 而文档 §6.2 写 `7.29.0`；`ai-foundation.md` §6.1 代码片段与 §14 指标表略落后于实现；`server/src/lib/ai/README.md` 过时。
  3. 既有通知链路中 `notifications/realtime/protocol.ts:26` 等 4 处白名单缺失 `'support'` 导致工单通知目前未走 SSE，已纳入任务 2.2 联动修复。
- **试点留白参数（待 Owner/运营试点前定稿）**：套餐定价/天数/有效额度、试用时长与额度、防抖与认领失联默认时长、免费起草/预览日配额与熔断阈值、V1 售前是否开放图片附件。

## 验证记录

| 命令 | 结果（exit code） | revision |
|---|---|---|
| `openspec validate add-paid-customer-service-v1 --strict` | PASS（exit 0，零 warning） | `53d2bbb8`、`da5f13c8`、本次 Round 3 提交 |
| `git diff --check` | PASS（exit 0） | `53d2bbb8`、`da5f13c8`、本次 Round 3 提交 |

## 未运行 / 无法验证

- 本次仅提交 OpenSpec 规格提案与 `ai-foundation.md` §3.4 修订，不修改业务代码与迁移，故未运行编译、单测、集成测试或 E2E。

## 下一步

- 校验并提交 Round 3 快照，经固定 Astra review 线终审确认后推送分支并创建 PR 至 `develop`。
