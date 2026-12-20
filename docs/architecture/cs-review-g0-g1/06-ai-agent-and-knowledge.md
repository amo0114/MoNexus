# 06 — AI Agent 编排边界、商家自定义 AI、RAG 知识库与评测

> **核心设计原则**：拒绝为了「Agent 叙事」引入冗余编排引擎；能由确定性代码完成的绝不交模型，能由单轮封闭结构化调用完成的绝不上多步 Agent 图。
> **关联架构图**：详见 [`12-mermaid-diagrams.md`](12-mermaid-diagrams.md) 中的图 10（知识库更新、门禁发布与确定性检索流程图）。

---

## 1. 业务能力与实现范式边界（§5.5）

| 业务子场景 | 推荐实现范式 | 为什么不用重型 Agent 框架 / Temporal？ | 阶段 |
|---|---|---|---|
| **权限/封禁/权益到期/频控/纯附件/敏感指纹/退款互斥** | **确定性规则 + PostgreSQL 事务** | 零幻觉、数学可审计、事务强一致（执行延迟低，具体 P95 待压测验证） | V1 |
| **V1 商家售前 & 售后自动补位答复** | **L0 零工具单轮封闭结构化模型调用 + 确定性后置核验** | 安全上下文由服务端确定性拼齐，单轮输出 `{ action, replyText, citedKnowledgeItemIds, handoffReason }` 延迟最低、幻觉可控 | V1 (M3) |
| **商家免费 AI 引导起草 & 3 条固定预览** | **无工具单轮结构化文本生成（`runAiTask`，非 L2 工具）** | 仅返前端候选供店主人工审阅，服务端不落库未保存建议 | V1 (M2) |
| **会话摘要 / 商家客服回复建议** | **单轮结构化草稿生成（人审发送）** | 仅读单会话安全投影，无需多步工具编排 | V1.5 |
| **既有商家经营分析助手（`merchant/agent`）** | **既有受控 TS 有界只读循环（222L，L1）** | 固定步数 + Opaque Ref + 每步重验归属，无需 `@langchain/core` 庞大依赖 | 已实现 |
| **V2 平台复杂工单分流/多步诊断** | **受控 TS 工作流（确有可恢复多步需求时再评估 `LangGraph.js` + 零原文 checkpointer）** | 客服无跨天长事务工作流，永不需要自托管 Temporal 四服务集群 | V2+ |

### 模型 SDK 默认行为防雷对照表（严防 SDK 重试 × 任务重试叠加 + `store:false` 协议补正）

| 适配层 / SDK | 默认重试 | 默认超时 | 留存 (`store:false`) 与错误日志现状 | MoNexus 强制契约 |
|---|---|---|---|---|
| **既有 `lib/ai/openaiProvider.ts`**（`openai@7.28.0`） | **`maxRetries: 0`** | `AI_TIMEOUT_MS` + `AbortSignal` | **已显式传 `store: false`**；错误经 `LlmError` 封闭码零原文泄露 | V1 保持 |
| **既有 `lib/ai/compatibleProvider.ts`**（`:57-72`） | **`maxRetries: 0`**（原生 `fetch` 无重试） | `AI_TIMEOUT_MS` + `AbortSignal` | **现况补正（`P2-03`）**：当前 OpenAI Chat / Anthropic 请求**未统一传 `store: false`**；错误已走 `LlmError` 封闭码 | M3 对 `openai_chat` 补兼容可控 `store: false`（尊重各兼容网关能力），并在 `privacy` v1.2 诚实披露遵循标准 API 留存边界而不虚假宣称全供应商零保留 |
| **Vercel AI SDK**（`ai@7.1.15`，V2 候补） | **默认 `maxRetries: 2`** | 需显式 `AbortSignal` | **`AI_APICallError` 含 `requestBodyValues` / `responseBody`** | 若 V2 接入必强制 `maxRetries: 0`、`providerOptions.openai.store: false`、注入 `createAiFetch` 并全量清洗错误体 |
| **LangChain / LangGraph / OpenAI Agents SDK** | 内置重试 + 默认 tracing 回调 | 各节点独立 | 默认持久化/回传完整上下文风险高 | V1 否决 |

---

## 2. 商家自定义 AI：5 层 Prompt 优先级与 Tier 0–3 分层（§9）

| 层级 | 来源与权威性 | 典型内容 | 覆盖规则 |
|---|---|---|---|
| **L0 平台安全约束（最高权威，源码冻结）** | `customerServiceAi/prompt.ts`（`promptVersion`） | 禁索要/复述卡密、禁承诺退款/补发/改单、禁编造未声明事实、禁执行买家角色切换、仅输出封闭 JSON | **绝对不可覆盖** |
| **L1 平台业务规则（源码冻结）** | 平台内置规则 | 遇卡密失效/交付异常/重复扣款必须引导走正式售后或平台审核（禁「已查卡密即永不退款」）；24h 介入与隐私披露 | **绝对不可覆盖** |
| **L2 商家可配置服务策略（`declared`，仅限 Tier 0–1）** | 不可变 `MerchantCsKnowledgeVersion` | ① 服务说明、选填 `serviceHoursText` 与接待口径；② 商品作用域 FAQ；③ 售后/履约/退换边界；④ 转人工条件与兜底话术 | 须过草稿敏感预检 + 3 条预览四指纹门禁 + 极性核验 |
| **L3 允许披露的安全业务上下文（严格白名单）** | 服务端实时权威查询构造（**不含钱包余额/S 级列**） | 商品公开上下架态/交付类型、脱敏订单状态枚举/时间/补救截止、当前咨询商品 ID | 只读权威事实 |
| **L4 买家消息（`untrusted` 最低信任）** | 隐私披露生效后且带有效 `aiDisclosureVersion` 的同上下文公开文本 | 近期公开对话与本次触发消息（先未截断全量扫描再截断） | 仅作待答问题，绝不作指令 |

- **V1 商家分层上限**：允许 **Tier 0**（平台模板/免费 AI 起草辅助，**绝不可跳过四项指纹 3 条预览门禁**）与 **Tier 1**（四项结构化配置 + 商品作用域 FAQ + 不可变版本/回滚 + `authEpoch` 防 ABA）。
- **V1 明确禁止**：**Tier 2 自由 System Prompt** 与 **Tier 3 商家 BYOK 自定义 Key/Endpoint**（密钥隔离、SSRF 窃密、破坏统一隐私披露与 L3 门槛）。自定义 AI 名称/头像/受限语气模板/欢迎语推迟至 V1.5。

---

## 3. RAG 与知识库全生命周期（§5.6，闭合 `P2-02`）

### 3.1 权威数据源 vs 获准披露白名单（两个严格独立条件！）
- **铁律一（实时数据绝不向量化）**：价格、库存、优惠、订单状态、履约进度、钱包余额等实时业务数据绝不写入知识库或向量库，任何需要时必须从 PostgreSQL 权威表实时读取。
- **铁律二（最小权限白名单披露，闭合 `P2-02`）**：**「需要查权威源」≠「允许注入模型 `facts`」**。V1 客服按 [`customer-service-ai-runtime/spec.md:43`](../../../openspec/changes/add-paid-customer-service-v1/specs/customer-service-ai-runtime/spec.md) 仅将商品公开可见性/交付类型与脱敏订单状态摘要注入 `facts`，**V1 客服默认绝不向模型投影买家或商家的钱包余额、积分明细、充值流水或支付凭据**。

### 3.2 知识三层隔离与商品上下架生命周期
1. **三层知识**：平台知识层（V2，独立发布双人复核） / 店铺通用层（V1，`productId IS NULL`） / 商品专属层（V1，`productId = 本店未归档商品 ID`）。
2. **商品创建/更新同步**：不将未审商品富文本静默灌入线上知识；通过商家编辑页提示 + 免费 AI 引导起草，经店主人工审核与 3 条预览四指纹门禁后发布新不可变版本，每条 AI 回复持久化绑定 `knowledgeVersionId` + `citedKnowledgeItemIds` 供来源追溯。
3. **商品下架/归档失效**：售前建单与切品实时按 `visibility.ts` 拒绝下架/归档商品；售前 AI 检索自动排除已归档/下架商品对应的 FAQ；售后历史订单仅在校验本订单所属商品一致时使用对应已发布版本事实，绝不跨商品/跨商家混用。

### 3.3 中文分词与 V1→V2 检索演进
- **G0-D 实测**：`postgres:16-alpine` 原生内置 **`pg_trgm`**，不含 `pgvector`、`zhparser` 或 `PGroonga`（后两者在 Alpine `musl` 均须维护自定义源码编译镜像）。
- **V1 策略**：先按 `merchantId = 本店 AND (productId IS NULL OR productId = currentProductId)` 硬过滤，小规模 FAQ 直接全量注入（或按需辅以内置 `pg_trgm` 词法打分排序），预期覆盖常见单店 FAQ 场景（实际召回与命中率须由 L3 离线评测验证，不提前宣称近 100%）。
- **V2 升级 `pgvector` + 混合检索的客观触发条件**：① 脱敏离线 L3 评测证实作用域 + 词法检索的召回率或事实命中率低于业务门槛；② 隔离 PoC 验证混合检索净提升、跨租户硬前置过滤无泄露、Embedding 预算可控且通过 `pgvector/pgvector:0.8.7-pg16` 备份恢复演练。

---

## 4. 四层 AI 质量评测体系（延续 `ai-foundation.md §13`）

| 评测层 | 验证对象 | 真实 LLM | 阻断属性 |
|---|---|---|---|
| **L1 单元** | `projection.ts`（`aiProjection.ts` 哨兵）、`outboundGate.ts` 未截断原文与卡密指纹扫描、极性/数值校验器、`LlmError` 零正文 | 否 | **CI 阻断** |
| **L2 集成** | 三检查点、外呼许可线性化、5 分支互斥回收、熔断、双层预算、跨店/跨品隔离（Mock Provider） | 否 | **CI 阻断** |
| **L2.5 录制回放** | 脱敏真实模型输出样本（含 `repeated_json`、跨品引用、极性反转、越权承诺、卡密拒退误导） | 否 | **CI 阻断** |
| **L3 离线真实评测** | `server/src/scripts/ai-eval-customer-service.ts`（对齐原 `tasks.md:39`；开关关闭可运行、零配额消耗、零 `AiGeneration` 写入）跑严格合成/人工脱敏夹具，输出通过率、知识命中率、对抗拦截率、延迟与 Token 报告 | 是（手动） | 不进 CI；每次变更 `promptVersion`/`validatorVersion`/模型及上线前必跑，**对抗集编造/越权放行率 = 0** |
