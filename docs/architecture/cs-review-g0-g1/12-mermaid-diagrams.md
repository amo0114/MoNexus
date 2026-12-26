# 12 — 智能客服架构独立评审 12 张 Mermaid 架构图总汇（严格对齐 §15 清单）

> **合规说明**：严格按 Owner §15 清单交付全部 **12 张指定编号架构图**，加 **2 张附录图（三规模成本趋势 + V2 高级 Agent 确认挂起/恢复时序图，共 14 张）**，全部采用标准支持类型（`flowchart` / `sequenceDiagram` / `stateDiagram-v2` / `xychart-beta`），特殊字符节点均用双引号包裹、零 HTML 标签。已同步 2026-12-20 C1 修订（**方案 A″ + S-0**，`lib/ai/agent/` 四件套契约归属、`customerServiceAi/linearCsPipeline.ts` 与未来图编排安全边界）。

---

## 图 1：当前实际架构图（基线 `origin/develop@eae61824`，区分已实现与仅设计）

```mermaid
flowchart TB
  subgraph ProdReady["已合入基座 (对外 CS 开关默认全关, 通知 SSE 默认关)"]
    FE_EXIST["既有前端 4 页 (Support / SupportTicket / MerchantSupport / AdminSupportPanel; 含 E5 撤权清空, 前端尚无 afterMessageId)"]
    API_EXIST["API 进程: preSales(人工) + support(M1扩展含后端 afterMessageId) + notifications/realtime(SSE + cs.sync)"]
    READ_ONLY["只读辅助: customerServiceBilling/readEntitlement + merchantCustomerService/readConfig"]
    TASKS_PROD["纯叶子入队: customerServiceTasks (仅有生产端, 无消费 Worker)"]
    PG_EXIST["PostgreSQL 16 (15 张 CS 新表 + 5 扩展表 + 12 迁移 + 既有业务表)"]
    CRONS_EXIST["M1 Leased Crons (graceClose + claimTimeout) + 6 个异构既有行认领模块"]
    LIB_AI["既有 lib/ai (12 非测试文件 1,034 LOC; 仅接入 Copilot & 商家 Agent)"]
  end

  subgraph DesignOnly["仅设计 / 仓库零代码 (M2 / M3 / M4 暂停待放行)"]
    M2_BILL["M2 计费写链路 (套餐/试用/通用积分购买/退款/停服补偿)"]
    M2_CFG["M2 商家配置写链路 (四项草稿/无工具免费起草/3条预览/不可变发布)"]
    M3_AI["M3 customerServiceAi 运行时 (pgRowLeaseWorker / 外呼许可 / 独立敏感比对器 / Tool-L0 核验 / 熔断 / 回收)"]
    M4_FE["M4 前端新界面 (买家全站入口/售前抽屉/前端 afterMessageId/商家配置计费/管理端面板)"]
  end

  FE_EXIST --> API_EXIST
  API_EXIST --> READ_ONLY
  API_EXIST --> TASKS_PROD
  API_EXIST --> PG_EXIST
  TASKS_PROD --> PG_EXIST
  CRONS_EXIST --> PG_EXIST
  M4_FE -. "待开发" .-> M2_BILL
  M4_FE -. "待开发" .-> M2_CFG
  M3_AI -. "待消费 CustomerServiceAiTask" .-> PG_EXIST
  M3_AI -. "待扩 runSystemAiTask" .-> LIB_AI
```

---

## 图 2：推荐目标架构图（路线 B · 方案 A″ + S-0，含预埋四件套端口与共享出站治理）

```mermaid
flowchart TB
  subgraph Clients["多端前端 (React 18 + Zustand + PanelShell/MerchantShell)"]
    C_BUYER["买家端 (全站入口 / 售前抽屉 / 售后页 / afterMessageId 增量拉取 / 防粘贴提示)"]
    C_MERCH["商家端 (双通道接待台 / Tier 1 配置与 3 条预览 / 套餐账单)"]
    C_ADMIN["管理端 (MFA 套餐/退补/三态开关/熔断/审计)"]
  end

  subgraph Edge["外部反代与站内 Nginx"]
    NGX["web 容器 Nginx (仅监听 80, HTTPS REST + /api/notifications/stream 无缓冲 SSE, 零 WS 升级)"]
  end

  subgraph ApiNode["API 进程 (PROCESS_ROLE=api)"]
    REST["REST 业务服务 (Zod + 404 防枚举 + 计费/配置/会话 + 免费起草与 3 条预览)"]
    SSE["SSE Hub + PG LISTEN 单连接 (零正文 cs.sync + 脱敏通知)"]
  end

  subgraph WorkerNode["Worker 进程 (PROCESS_ROLE=worker)"]
    PGW["lib/pgRowLeaseWorker (薄执行循环: 并发/退避/20s 优雅停机/指标)"]
    CSAI["customerServiceAi/linearCsPipeline (实现 AgentOrchestrator 端口: 外呼许可 + 独立敏感比对器 + Tool-L0 零工具核验)"]
    CRONS["4 个 Leased Crons (entitlement-lifecycle / grace-close / claim-timeout / ai-reaper)"]
    PGW --> CSAI
  end

  subgraph SharedOut["共享 lib/ai 出站治理与 lib/ai/agent 四件套契约 (V2 引入图框架时退为模型/安全底座)"]
    AGENT_PORT["lib/ai/agent 纯契约 (CheckpointSafe / ToolRegistry / ConfirmationGate / ToolAudit / Orchestrator)"]
    LLM["第三方 LLM Provider (V1 无工具, 零正文 AiGeneration, AI_OUTBOUND_HARD_DISABLED + SSRF + 熔断)"]
  end

  subgraph Infra["数据存储"]
    PG["PostgreSQL 16 (postgres:16-alpine, ACID 真源 + 锁 + NOTIFY + 内置 pg_trgm)"]
    REDIS["共享 Redis 7 (仅限流缓存, 故障零丢消息/零丢任务)"]
    S3["私有 MinIO/S3 (仅售后附件, 永不入模型)"]
  end

  C_BUYER --> NGX
  C_MERCH --> NGX
  C_ADMIN --> NGX
  NGX --> REST
  NGX --> SSE
  REST --> PG
  REST --> REDIS
  REST --> S3
  REST -- "M2 免费起草/3条预览 (runAiTask)" --> LLM
  PG -. "pg_notify(cs.sync 零正文)" .-> SSE
  CSAI --> AGENT_PORT
  CSAI --> PG
  CRONS --> PG
  CSAI -- "M3 事务外自动回复 (runSystemAiTask)" --> LLM
```

---

## 图 3：后端模块依赖关系图（单向无环 DAG，严守 `wallet` 单写者）

```mermaid
flowchart TD
  LIB["server/src/lib (csLocks / realtimeCsSync / supportCsSync / businessTime / leasedCron / pgRowLeaseWorker / ai + csQuota + csCircuitBreaker + agent 纯契约)"]
  WALLET["wallet 模块 (全仓唯一积分与 PointLog 写入者, Slot 7.5)"]
  GOV["accountGovernance & merchantGovernance (封禁/停店/撤员)"]
  TASKS["customerServiceTasks (纯叶子: 入队 / 防抖防饥饿 / supersede / 失效)"]
  BILL["customerServiceBilling (套餐 / 试用 / 购买 / 退补互斥 / 额度扣减, Slot 6->7->7.5)"]
  CFG["merchantCustomerService (四项草稿 / 无工具免费起草 / 3条预览 / 不可变版本)"]
  PRE["preSales (售前人工 CRUD / 切品 / 转人工 / 窄 aiPublish)"]
  SUP["support (售后工单 / 接待态 / 转人工 / 窄 aiPublish)"]
  ORD_DB[("Order & OrderStatusEvent 数据库只读投影 (仅经 Prisma tx 读库，support 不 import orders 模块)")]
  CSAI["customerServiceAi (顶层消费者，不被其他业务模块导入: linearCsPipeline / projection / outboundGate / validator / 回收)"]

  TASKS --> LIB
  BILL --> LIB
  BILL --> WALLET
  BILL --> GOV
  BILL --> TASKS

  CFG --> LIB
  CFG --> BILL
  CFG --> TASKS

  PRE --> LIB
  PRE --> GOV
  PRE --> BILL
  PRE --> CFG
  PRE --> TASKS

  SUP --> LIB
  SUP --> GOV
  SUP --> BILL
  SUP --> CFG
  SUP --> TASKS
  SUP -. "tx 读库投影 (零 orders 模块导入)" .-> ORD_DB

  CSAI --> LIB
  CSAI --> BILL
  CSAI --> CFG
  CSAI --> TASKS
  CSAI --> PRE
  CSAI --> SUP
  CSAI -. "只读投影" .-> ORD_DB
```

---

## 图 4：买家发送消息时序图（同事务落库、不截断人工等待的防饥饿调度与 `cs.sync`）

```mermaid
sequenceDiagram
  autonumber
  participant Buyer as "买家客户端"
  participant API as "API 服务 (PreSales/Support)"
  participant PG as "PostgreSQL 16"
  participant SSE as "SSE Hub (API 进程)"
  participant Merch as "商家客户端"

  Buyer->>API: "POST 发消息 (Idempotency-Key + aiDisclosureVersion)"
  API->>PG: "开启短事务 (按 Slot 0/0.5/[1]/2/3/4/5/6/7/8 单调加锁)"
  API->>PG: "先查幂等键重放 -> 验会话正向态与频控 -> 写消息并递增 buyerMessageEpoch"
  API->>PG: "同事务 supersede 旧活跃 AI 任务"
  alt "满足检查点① (正向态 + 披露有效 + 无附件 + 渠道/Key/未熔断 + 额度>=1)"
    API->>PG: "首条与追问统一公式: effMax = max(csAiMaxDebounceWaitSec, debounceSec), upper = max(humanGraceFloor, burstStart + effMax)"
    API->>PG: "scheduledRunAt = max(humanGraceFloor, min(now + debounceSec, upper)) 写入 pending 任务"
  else "处于 waiting_human/human_active 或不满足检查点①"
    API->>PG: "不创建 AI 任务 (纯附件/无披露直转 waiting_human)"
  end
  API->>PG: "同事务写通知并执行 pg_notify(cs.sync 零正文)"
  PG-->>API: "COMMIT (零 Redis 投递依赖)"
  API-->>Buyer: "201 Created (已权威确认落库)"
  PG-->>SSE: "LISTEN 收到 cs.sync(scope=merchant)"
  SSE-->>Merch: "SSE 推送 event: cs.sync (零正文)"
  Merch->>API: "带代际号拉取 GET ?afterMessageId= 增量收敛 (M4 补齐前端)"
  API-->>Merch: "返回最新消息列表并按 message.id 去重上屏"
```

---

## 图 5：商家超时 AI 补位时序图（`HUMAN_FIRST` 与 `Slot -1` 外呼许可线性化）

```mermaid
sequenceDiagram
  autonumber
  participant PG as "PostgreSQL 16"
  participant Runner as "lib/pgRowLeaseWorker"
  participant Adapter as "customerServiceAi 适配器"
  participant Gate as "outboundGate 独立敏感比对器"
  participant LLM as "第三方 LLM Provider"

  Note over PG,Runner: "商家等待下界 humanGraceFloor 与防抖窗口到期, scheduledRunAt <= clock_timestamp()"
  Runner->>Adapter: "分配并发槽触发 claimNext()"
  Adapter->>PG: "短事务(仅 Slot 8): SKIP LOCKED 严格带状态条件 ((status=pending 且 scheduledRunAt<=now) 或 (status=leased 且 leaseUntil<=now)) 且 aiGenerationId IS NULL 且 attemptCount<maxAttempts -> leased + token + leaseUntil"
  PG-->>Adapter: "返回已租任务 (释放 DB 锁)"

  Adapter->>Adapter: "无锁准备: projection.ts 构造最小白名单 AiSafe 载荷 (物理零 S 级/零钱包余额)"
  Adapter->>Gate: "未截断全量原文扫描 (通用敏感模式 + 售后内存指纹比对本单卡密/表单/邮箱) -> 截断 -> 二次复扫"
  alt "敏感闸门命中"
    Adapter->>PG: "短事务(Slot 5->8): 仅当前租约有效时 CAS 终结任务并按代次转 waiting_human (零预算占用/零外呼)"
  else "敏感闸门通过 -> 进入外呼许可线性化短事务 (P1-02)"
    Adapter->>PG: "按序获锁: Slot -1(平台预算锁->店铺预算锁) -> [1] -> 2 -> 3 -> 4 -> 5 -> 6 -> 7 -> 8"
    Adapter->>PG: "获锁后单次读 clock_timestamp(), 重验 token & leaseUntil>now & aiGenerationId IS NULL + 8元组 + 全授权 + 日预算余量"
    alt "任一校验失败 (等待锁期间超租/转人工/撤权/超预算)"
      PG-->>Adapter: "整事务 ROLLBACK (零 AiGeneration / 零外呼，过期旧 Worker 立即停止零写入)"
    else "全部通过"
      Adapter->>PG: "原子写 AiGeneration(pending, createdAt=dbNow) + 更新 task.aiGenerationId -> COMMIT 释放全部 DB 锁"
      Adapter->>LLM: "事务外 HTTPS 调用 (AI_OUTBOUND_HARD_DISABLED 守卫 + Tool-L0 零工具 + maxRetries=0)"
      LLM-->>Adapter: "返回候选 JSON (更新 AiGeneration 零正文元数据)"
      Adapter->>Adapter: "Ajv + 商品作用域 + 禁越权退款/禁卡密已看拒退 + 极性/主体-数值核验"
      Adapter->>PG: "进入图 7 检查点③原子发布与五分支互斥收口"
    end
  end
```

---

## 图 6：人工接管并发时序图（AI 生成中真人认领/回复/撤权竞争与旧 Worker 零写入）

```mermaid
sequenceDiagram
  autonumber
  participant Staff as "真人客服"
  participant API as "API 服务"
  participant PG as "PostgreSQL 16"
  participant Worker as "CS AI Worker (在途生成)"

  Note over Worker: "Worker 已持 Task1 (status=leased), 正在事务外等待或刚拿到 LLM 返回"
  Staff->>API: "POST 认领或直接回复消息"
  API->>PG: "短事务按 Slot 3 -> 3.5(merchant-staff) -> 4 -> 5(会话) -> [7 售前] -> 8(任务) 获锁"
  API->>PG: "验成员活跃未封禁 -> 置 receptionStatus=human_active + 写真人回复/清 claimExpiresAt"
  API->>PG: "同事务将 Task1 置 status=superseded + 发 cs.sync"
  PG-->>API: "COMMIT"
  API-->>Staff: "200 OK (接管成功)"

  Worker->>PG: "检查点③尝试发布 (按 Slot [1]->2->3->4->5->6->7->8 顺序获锁)"
  PG-->>Worker: "检出 Task1.status=superseded (已终态)"
  Worker->>PG: "按五分支规则 1: 无条件停止, 零数据库写入 (绝不覆写 discarded_stale), 零公开消息, 零扣额"
```

---

## 图 7：AI 回复发布与额度扣减原子事务图（检查点 ③ 严格区分过期旧 Worker 与有效持有者）

```mermaid
flowchart TD
  START["模型候选返回 -> 开启检查点③短事务"]
  LOCKS["全局单调锁序: [Slot 1 Order SHARE] -> 2(平台配置 SHARE) -> 3(账号治理 SHARE ASC) -> 4(Merchant SHARE) -> 5(会话 UPDATE) -> 6(MerchantCsConfig SHARE) -> 7(PeriodGroup/Entitlement UPDATE id ASC) -> 8(AiTask UPDATE)"]
  LEASE_CHK{"分支1校验: status=leased 且 leaseToken 匹配 且 leaseUntil > clock_timestamp()?"}
  STALE_STOP["分支1 (过期/token 不匹配/已终态): 旧 Worker 无条件停止, 零数据库写入, ROLLBACK"]

  BIZ_CHK{"分支2校验: 8元组完整 + 全授权未撤权 + 版本/商品/订单摘要未变 + 核验通过 + remainingReplies >= 1?"}
  VALID_ABORT["分支2 (当前租约有效但业务/核验失效): 持有者 CAS 终止为 discarded_stale 或 handoff; 仅最新代次正向态转 waiting_human; 零公开消息, 零扣额"]

  WRITE_MSG["1. 写公开 AI 消息 (aiTaskId UNIQUE, 绑定 knowledgeVersionId + citedKnowledgeItemIds; 售后禁改 firstRespondedAt/status)"]
  BRANCH{"action 类型"}
  DEDUCT["2a. action=reply: 扣 1 有效额度 (remainingReplies-1) + 写 QuotaLedger(aiTaskId UNIQUE); 若 trial 归 0 同事务置 expired + PeriodGroup=grace(dbNow+7d)"]
  CLARIFY["2b. action=clarify: 零扣额, clarifyConsecutive+1, clarifyCountTotal+1 (连续<1, 累计<2)"]
  UPDATE_STATE["3. 更新任务 status=published, 会话 receptionStatus=ai_replied (reply 清零 clarifyConsecutive)"]
  NOTIFY["4. 同事务写通知 + pg_notify(cs.sync 零正文)"]
  COMMIT["COMMIT (全成功)"]
  ROLLBACK["任一步异常 -> 整事务 ROLLBACK (零消息 / 零扣额 / 零流水)"]

  START --> LOCKS --> LEASE_CHK
  LEASE_CHK -- "否" --> STALE_STOP
  LEASE_CHK -- "是" --> BIZ_CHK
  BIZ_CHK -- "否" --> VALID_ABORT
  BIZ_CHK -- "是" --> WRITE_MSG --> BRANCH
  BRANCH -- "reply" --> DEDUCT --> UPDATE_STATE
  BRANCH -- "clarify" --> CLARIFY --> UPDATE_STATE
  UPDATE_STATE --> NOTIFY --> COMMIT
  WRITE_MSG -. "失败" .-> ROLLBACK
  DEDUCT -. "失败" .-> ROLLBACK
  NOTIFY -. "失败" .-> ROLLBACK
```

---

## 图 8：会话接待状态机（与售后工单状态及 24h SLA 解耦）

```mermaid
stateDiagram-v2
  [*] --> unclaimed: "买家新建售前或商家售后会话"

  unclaimed --> ai_replied: "AI 检查点③通过发布 (reply/clarify)"
  unclaimed --> human_active: "真人客服首次认领或回复"
  unclaimed --> waiting_human: "买家转人工 / 纯附件 / 敏感拦截 / 核验失败 / 无披露确认 / 故障降级"

  ai_replied --> ai_replied: "买家追问 -> 防抖+防饥饿 -> AI 再次发布成功"
  ai_replied --> human_active: "真人客服认领或回复 (立使在途任务 superseded)"
  ai_replied --> waiting_human: "买家转人工 / 额度归零 / 澄清封顶 / 订单变化 / 外呼未知 / 熔断"

  waiting_human --> human_active: "真人客服认领或回复 (本态永不自动恢复 AI)"

  human_active --> waiting_human: "认领超时 claim-timeout / 员工离职 revokeStaff / 认领人或店主释放"
  human_active --> human_active: "真人回复清 claimExpiresAt / 买家重击转人工幂等 / 同人重复认领幂等"

  ai_replied --> [*]: "售前收尾关闭 / 售后关闭或无回复结案"
  waiting_human --> [*]: "售前收尾关闭 / 售后关闭或无回复结案"
  human_active --> [*]: "售前收尾关闭 / 售后关闭 (无回复结案清空认领字段)"
```

---

## 图 9：售后工单与平台介入状态机（三段独立 SLA 计时）

```mermaid
stateDiagram-v2
  [*] --> open_unclaimed: "买家发起商家订单售后 (启动商家 24h 首响计时)"

  open_unclaimed --> open_ai_only: "AI 自动回复 (firstRespondedAt 仍为 NULL, 24h 计时不停止)"
  open_ai_only --> open_human_responded: "商家真人首次回复 (写入 firstRespondedAt, 商家首响 SLA 达标)"
  open_unclaimed --> open_human_responded: "商家真人首次回复 (写入 firstRespondedAt)"

  open_ai_only --> escalated_pending: "满 24h 未真人首响 -> 标红并解锁买家申请平台介入 (写 escalatedAt, 永久停商家 AI)"
  open_unclaimed --> escalated_pending: "满 24h 未真人首响 -> 申请平台介入 (写 escalatedAt, 永久停商家 AI)"
  open_human_responded --> escalated_pending: "争议升级或申请平台介入 (写 escalatedAt, 永久停商家 AI)"

  escalated_pending --> escalated_platform_replied: "管理员首次响应 (写 platformRespondedAt; 介入满 24h 未响管理端标红)"
  open_human_responded --> resolved: "商家/买家标记解决 (无回复结案清空认领字段并废除在途 AI)"
  escalated_platform_replied --> resolved: "管理员裁决或标记解决 (含 AdminLog)"

  resolved --> open_reopened_human_only: "工单重开 (强制锁死 receptionStatus=waiting_human, 永不触发 AI)"
  open_reopened_human_only --> resolved: "真人继续处理解决"

  resolved --> closed: "自动关闭或终结"
  closed --> [*]
```

---

## 图 10：知识库更新、门禁发布与确定性检索流程图

```mermaid
flowchart TD
  subgraph Authoring["1. 商家草稿与发布治理 (仅 active 未封禁店主, Tier 0-1)"]
    EDIT["编辑四项结构化草稿 (服务说明/营业时间 + 商品作用域 FAQ + 售后边界 + 转人工兜底) 或用无工具免费 AI 引导起草"]
    PRECHECK["草稿敏感预检 (拒卡密/私钥/邮箱/HTML + 验商品归属非归档)"]
    HASH["保存草稿并更新 draftHash (自动作废旧预览通过记录)"]
    PREVIEW["运行 3 条固定预览测试 (常规事实 / 越权退款拒答 / 提示注入拦截; 独立免费日配额, 零候选落库)"]
    FP["绑定四项指纹 (draftHash + promptVersion + validatorVersion + previewSuiteVersion) + 店主显式确认"]
    PUB_VER["生成不可变 MerchantCsKnowledgeVersion + 同事务递增 authEpoch + 批量作废在途 AI 任务 (防 ABA)"]
  end

  subgraph Retrieval["2. V1 运行时最小白名单投影与确定性检索 (零 pgvector / 零跨店泄露)"]
    SYNC["实时权威源仅查白名单字段: 商品公开上下架态/交付类型 + 脱敏订单状态摘要 (绝不向量化, V1 默认绝不投影钱包余额)"]
    FILTER["硬前置过滤: merchantId = 本店 AND (productId IS NULL OR productId = currentProductId), 自动排除下架/归档商品 FAQ"]
    RANK["小规模全量注入 或 内置 pg_trgm 词法排序 -> 标为 declared 进入 5 层 Prompt (Prompt-L0->Prompt-L4)"]
    CITE["模型必须引用本作用域合法 itemId; 无法可靠核验即转人工"]
  end

  subgraph Future["3. V2 升级触发门禁 (仅评测驱动)"]
    V2_GATE["仅当离线脱敏 Test-L3 评测证实词法/作用域召回不足 -> 隔离 PoC 验证 pgvector 净提升 + 租户硬过滤 + 备份演练"]
  end

  EDIT --> PRECHECK
  PRECHECK -- "通过" --> HASH --> PREVIEW --> FP --> PUB_VER
  PUB_VER --> FILTER
  SYNC --> RANK
  FILTER --> RANK --> CITE
  RANK -. "V2 评测触发" .-> V2_GATE
```

---

## 图 11：故障恢复流程图（五分支互斥回收、熔断降级与独立于 DB 的灾备隔离）

```mermaid
flowchart TD
  subgraph CrashFlow["A. Worker 崩溃与五分支互斥回收 (S1b / P1-03 / P1-R3-01 / P0-10)"]
    CRASH["Worker 崩溃 / 超时 / main.ts 20s 停机强杀"]
    EXPIRE["前置硬过滤: status = 'leased' 且 leaseUntil <= clock_timestamp (已终态行绝不命中!)"]
    CHECK_GEN{"task.aiGenerationId IS NOT NULL?"}
    PRE_FAIL["未达外呼许可 (status='leased' 且 aiGenerationId IS NULL)"]
    RETRY_CHK{"attemptCount < maxAttempts?"}
    RECLAIM["分支3: 新 Worker SKIP LOCKED 重新认领并换发新 leaseToken"]
    UNKNOWN["分支4 (无论 attemptCount): 禁止重认领! 属外呼结果未知"]
    EXHAUST["分支5 (无尝试且已达上限): 发送前尝试耗尽"]
    REAP["cs-ai-task-reaper (Slot 5 -> 8): CAS 核对 status='leased' & leaseToken=$expected & leaseUntil<=now 置 failed_terminal 释放唯一活跃槽，仅最新代次正向态转 waiting_human"]
  end

  subgraph CircuitFlow["B. 上游故障与熔断降级 (P0-18)"]
    UP_ERR["上游超时 / 429 / 5xx 触发 PG CustomerServiceAiCircuitState = open"]
    DEGRADE["检查点①②及 M2 免费起草/预览直接短路: 人工售前与既有售后 100% 畅通, 零扣商家额度"]
    RECOVER["冷却半开恢复或管理员 MFA 复位 (仅影响新任务)"]
  end

  subgraph RestoreFlow["C. 灾备恢复与混合副本应急停售协同 (S2 / P1-04 / P1-R4-02, 独立于恢复库数据)"]
    STOP_W["1. 正常事故首选 Slot 2 排他锁原子停 AI 与停售；应急仅改 env 先全量滚动排空旧 API 确认 0 旧实例接流再停 Worker"]
    HARD_ENV["2. API 与 Worker 双角色均注入并核验生效 AI_OUTBOUND_HARD_DISABLED=true (同拦自动回复/起草/预览及新建购买/试用零扣款)"]
    RESTORE["3. 恢复前全停两类副本并配隔离出口，执行 portable-backups 或快照恢复 (原备份开启 AI/收费仍零外呼零扣款)"]
    CLEANUP["4. 运维批量将历史 pending/leased 置 discarded_stale + 核对授权/三态开关/版本/预算/披露"]
    RESUME["5. 反向恢复: 先撤硬开关重启 Worker 并确认交付健康，再放行 API 恢复售卖"]
  end

  CRASH --> EXPIRE --> CHECK_GEN
  CHECK_GEN -- "否" --> PRE_FAIL --> RETRY_CHK
  RETRY_CHK -- "是" --> RECLAIM
  RETRY_CHK -- "否" --> EXHAUST --> REAP
  CHECK_GEN -- "是" --> UNKNOWN --> REAP

  UP_ERR --> DEGRADE --> RECOVER
  STOP_W --> HARD_ENV --> RESTORE --> CLEANUP --> RESUME
```

---

## 图 12：Docker Compose 生产部署拓扑图（精确对齐 `docker-compose.prod.yml` 与 `nginx.conf`）

```mermaid
flowchart TB
  USER["公网买家 / 商家 / 管理员 (Mobile / PWA / Desktop)"]
  EXT_PROXY["外部边缘反代 (Cloudflare / OpenResty, 终结 HTTPS 443 TLS)"]

  subgraph Host["生产宿主机 (docker-compose.prod.yml)"]
    WEB["web 容器: Nginx (仅监听容器端口 80, SPA 静态资源 + /api/notifications/stream 无缓冲 SSE)"]
    API["server 容器: Node 22 (PROCESS_ROLE=api, 1 GiB, stop_grace=15s; HTTP + SSE + PG LISTEN + 免费起草/预览出站)"]
    WORKER["server-worker 容器: Node 22 (PROCESS_ROLE=worker, 1.5 GiB, stop_grace=25s; pgRowLeaseWorker + Leased Crons)"]
    PG["postgres 容器: postgres:16-alpine (2 GiB, 唯一事务/任务/锁/NOTIFY 真源, 内置 pg_trgm)"]
    REDIS["redis 容器: redis:7-alpine (256 MiB, 仅限流/缓存, CS 不强依赖)"]
    MINIO["minio 容器 (可选自托管私有对象存储, 仅售后附件)"]
    OBS["可选监控 profile: Prometheus v3.5 + Alertmanager v0.30 (抓取 /api/metrics 零正文指标)"]
  end

  EXT_LLM["外部 HTTPS LLM 供应商 (受 AI_OUTBOUND_HARD_DISABLED + DNS-Pinning SSRF 治理)"]
  SENTRY["外部 Sentry (仅封闭错误码与路径, 零正文)"]

  USER --> EXT_PROXY --> WEB
  WEB --> API
  WEB -. "私有签名代理 /uploads" .-> MINIO
  API --> PG
  API --> REDIS
  API --> MINIO
  API -- "M2 免费起草/3条预览 (runAiTask)" --> EXT_LLM
  WORKER --> PG
  WORKER --> MINIO
  WORKER -- "M3 事务外自动回复 (runSystemAiTask)" --> EXT_LLM
  API -. "零正文错误上报" .-> SENTRY
  WORKER -. "零正文错误上报" .-> SENTRY
  OBS -. "scrape /api/metrics" .-> API
  OBS -. "scrape /api/metrics" .-> WORKER
```

---

## 附录图 A：三规模架构月度成本对比（方案 A″ V1 vs 叠加 Langfuse/独立 Redis，均衡模型档估算）

```mermaid
xychart-beta
  title "V1 三规模月度总成本对比 (USD/月: 柱=方案A''推荐, 线=叠加Langfuse与独立Redis)"
  x-axis ["小规模(100店/1k DAU)", "中等规模(1k店/10k DAU)", "较大规模(10k店/100k DAU)"]
  y-axis "月度总成本 (USD)" 0 --> 1800
  bar [4, 102, 967]
  line [240, 390, 1700]
```

---

## 附录图 B：未来 V2 高级 Agent 图编排、表单预绑定与确认点挂起/恢复时序图（买家代下单 B1 范例）

```mermaid
sequenceDiagram
  autonumber
  participant Buyer as "买家前端 (鉴权会话与业务表单)"
  participant Graph as "图编排器 (V2 PoC 首选 LangGraph.js)"
  participant LibAI as "lib/ai 模型与安全底座 (maxRetries=0)"
  participant Ckpt as "CheckpointSafe 存储 + AgentConfirmation"
  participant OrderSvc as "既有 orders/checkout/wallet 权威服务"

  Buyer->>Graph: "发起代下单或代续费意图 (服务端注入 buyerUserId)"
  Graph->>OrderSvc: "Tool-L1 只读查询商品/库存/续费预检/结算预览 (checkout 预览不含 formAnswers)"
  OrderSvc-->>Graph: "返回脱敏报价与双投影 (observation 进图，evidenceCard 供前端)"
  Graph->>LibAI: "经 lib/ai 预算/熔断/硬开关调用模型生成 Tool-L2 结构化意图提案"
  LibAI-->>Graph: "返回结构化购买意图提案 (零 Tool-L3 执行权)"
  opt "商品需要购买表单答案或外部履约目标"
    Buyer->>OrderSvc: "买家在确定性业务表单填写 formAnswers / extensionInput / xboardAccountLinkId (原值永不进模型/图/检查点)"
    OrderSvc-->>Graph: "确定性服务校验通过，仅向图返回订单域唯一权威 IdempotencyFingerprint 安全摘要引用 (改表单须重绑)"
  end
  Graph->>Ckpt: "独立确定性签发节点: 按 (workflowRunId, stepId, intentVersion) 幂等签发/复用唯一 AgentConfirmation (绑定权威摘要 + 稳定 confirmationNonce/businessOperationKey)"
  Note over Graph,Ckpt: "独立挂起节点执行 interrupt() 并释放全部 DB 事务与行锁 (签发与挂起分离，重执行零多签、零前置写库副作用)"
  Graph-->>Buyer: "展示待确认订单卡片 (最终提交时收集必要登录密码，密码永不进图/检查点)"

  Buyer->>OrderSvc: "真人点击确认，直连既有 POST /api/orders (V2 计划扩展 confirmationNonce + Idempotency-Key + 表单/目标原值 + 必要登录密码)"
  alt "已证明未提交拒绝: 400(售罄) / 409 PRICE_CHANGED / CHECKOUT_CHANGED / LEGAL_AGREEMENT_STALE"
    OrderSvc-->>Buyer: "零扣款，撤销旧确认并递增 intentVersion，回退重报价或重绑表单后由确定性服务重签"
  else "409 CONFLICT (含原请求 in_flight 处理中与订单层同键异参) / 超时 / 结果未知"
    OrderSvc-->>Buyer: "严格保留原确认与原操作键，禁止自动换键/重签/重下，查询 businessResultRef 收敛，无法证明则 fail-closed 转人工"
  else "确认层 409 IDEMPOTENCY_KEY_REUSED"
    OrderSvc-->>Buyer: "拒绝本次异参请求，保留原有效确认意图的独立结果核查路径"
  else "即时自动交付单 -> 既有单事务提交成功"
    OrderSvc->>OrderSvc: "单事务原子消费 AgentConfirmation 并落持久化 businessResultRef (覆盖跨天恢复窗，不依赖 24h 订单幂等表) + 双桶扣款/锁库/发卡密/结算"
    OrderSvc-->>Buyer: "201 Created (前端在鉴权订单页查看真实卡密，卡密绝不回流图或模型)"
    Buyer->>Graph: "确认提交成功后恢复图执行 (Command resume)"
    Graph->>Ckpt: "恢复节点仅只读查询原子绑定的 businessResultRef (重执行零二次扣款)"
    Ckpt-->>Graph: "返回脱敏回执 (订单号/已交付标记，零卡密/密码)"
    Graph->>Ckpt: "写入零明文 AgentToolCallAudit 与终态 CheckpointSafe"
    Graph-->>Buyer: "输出脱敏下单完成回执"
  else "人工履约或事务后外部开通单 -> 单事务冻结/创建成功"
    OrderSvc->>OrderSvc: "单事务原子消费 AgentConfirmation + 写 businessResultRef + 冻结积分/创建 processing 订单 (外部开通在事务提交后异步执行)"
    OrderSvc-->>Buyer: "201 Created (processing/冻结等待履约，不宣称即时发卡)"
    Buyer->>Graph: "确认提交成功后恢复图执行 (Command resume)"
    Graph->>Ckpt: "恢复节点只读查询 businessResultRef 并写入零明文审计与终态 CheckpointSafe"
    Graph-->>Buyer: "输出脱敏等待履约回执"
  end
```
