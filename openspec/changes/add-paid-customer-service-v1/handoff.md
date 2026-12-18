# Handoff: add-paid-customer-service-v1

- Spec / 契约: `openspec/changes/add-paid-customer-service-v1/`（同步修订 `docs/specs/ai-foundation.md` §3.4）
- 审查记录: 待进入 Astra review 线首轮独立评审
- 写入负责人: Neon 主线程（更新时间 2026-12-19）
- 分支 / worktree: `feat/add-paid-customer-service-v1` / `/root/projects/worktrees/paid-customer-service-spec`
- Base: `origin/develop@19b3e529`；已验证 revision: 待首轮快照提交
- 隔离资源: 仅规格提案变更，未连接测试库、未启动开发服务或容器

## 已完成（附证据）

- 源码与规格基线核查（`origin/develop@19b3e529`）：核对 `support`、`orderConversations`、`merchandising/promotions`、`wallet`、`lib/ai`、`admin/aiSettings`、`legal`、`notifications/realtime`、`middlewares/auth.ts`、`merchantGovernance/accessPolicy.ts`、`scripts/architecture-rules.mjs` 与 `docs/specs/ai-foundation.md`。
- 与固定 Astra 方案线完成 6 项核心架构拍板点对齐（修正 3 项 P0 边界：售后 AI 发布前置 `Order FOR SHARE` 锁序、`aiTaskId` 三层独立防重、`ai-foundation.md` §3.4 同步覆盖正式公开消息内容留存例外）。
- 完成 OpenSpec 提案全套产物：`proposal.md`、5 份能力规格 `specs/*/spec.md`、`design.md`、`tasks.md`，以及 `docs/specs/ai-foundation.md` §3.4（v1.4.0）同步修订。

## 待完成

- 运行 `openspec validate add-paid-customer-service-v1 --strict` 与 `git diff --check` 校验格式。
- 提交固定快照并交由固定 Astra review 线执行首轮独立只读评审。
- 吸收评审意见修订提案并复验，推送分支并创建 PR 到 `develop`（仅提案文档，不实现代码、不合并、不部署）。

## 已批准的设计决策

- Owner 拍板（2026-12-19，本任务指令）：
  1. 售前必须登录 + 无条件强制验证邮箱才能发问（不受全局 `emailVerificationRequiredForValue=0` 放宽）。
  2. 按店固定服务期，含售前售后两渠道 + 有效回复额度（价格/试用时长/额度数值留白试点定）。
  3. 商家用通用积分（`general` 桶）主动购买，独立服务购买单冻结快照，扣款与权益写入同事务。
  4. 批准 AI 自动发言专属例外（店主预发布知识授权 → 模型纯候选 → 确定性核验后仅写公开消息，不持有退款/订单/权限/结案能力），并同步修订 `docs/specs/ai-foundation.md` §3。
  5. 服务期到期后 7 天人工收尾、之后会话关闭、续费开新会话；试用期有效额度耗尽时服务期同步结束。
- Astra 方案线对齐确认（2026-12-19）：
  - 售后 AI 发布锁序固定为 `Order FOR SHARE → SupportTicket FOR UPDATE → CustomerServiceEntitlement FOR UPDATE → CustomerServiceAiTask FOR UPDATE`。
  - 即时主动购买余额不足整事务回滚不留 `payment_failed` 脏单据；成功重放优先于当前价格/资格重检。
  - `SupportTicketMessage` 新增 `senderType`（回填存量系统事件为 `system`），AI 发布通过独立窄接口保持原状态、不写 `firstRespondedAt`。
  - 独立无反向依赖叶子模块 `customerServiceTasks` 承载入队/失效以避开 `AG-05` 模块环。
  - 三本独立计数（免费起草/预览日配额、上游生成尝试预算与熔断、付费有效回复额度）；免扣 `clarify` 受确定性硬上限与形态校验约束，不由模型自定计费。

## 风险与阻断（及核查到的存量基线差异）

- **核查到的存量代码/文档差异（遵循 AGENTS.md §1，未顺手改写无关章节，特此上报 Owner）**：
  1. `docs/specs/ai-foundation.md` §15.1 要求 `AI_ENABLED=true` 缺 Key 时启动 `process.exit(1)`，而实际 `server/src/config/index.ts:958-960` 故意不做启动中止、改由 `runtimeConfig.ts:10` 运行时置 `credentialError=true`。
  2. `AiRuntimeConfig.merchantAgentAudience`（`pilot | all`）与 `Merchant.agentPilot` 已合入代码但未写入 `ai-foundation.md` §15.2；`server/package.json` 固定 `undici@7.30.2` 而文档 §6.2 写 `7.29.0`；`ai-foundation.md` §6.1 代码片段与 §14 指标表略落后于 §6.4/实现；`server/src/lib/ai/README.md` 过时。
  3. 既有通知链路中 `notifications/realtime/protocol.ts:26` 等 4 处白名单缺失 `'support'` 导致工单通知目前未走 SSE，已纳入本提案任务 2.2 联动修复。
- **试点留白参数（待 Owner/运营试点前定稿）**：套餐档位定价/天数/有效额度、试用时长与额度、防抖合并窗口与认领失联默认时长、免费起草/预览日配额与熔断阈值、V1 售前是否开放图片附件。

## 验证记录

| 命令 | 结果（exit code） | revision |
|---|---|---|
| `openspec validate add-paid-customer-service-v1 --strict` | PASS（exit 0，零 warning） | 首轮待审快照 |
| `git diff --check` | PASS（exit 0） | 首轮待审快照 |

## 未运行 / 无法验证

- 本次仅提交 OpenSpec 规格提案与 `ai-foundation.md` §3.4 修订，不修改业务代码与迁移，故未运行前后端编译、单测、后端集成测试或 E2E。

## 下一步

- 运行 `openspec validate add-paid-customer-service-v1 --strict`、提交首轮提案快照并发送至固定 Astra review 线执行独立评审。
