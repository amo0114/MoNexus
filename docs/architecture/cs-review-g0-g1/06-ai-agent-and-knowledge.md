# 06 — AI Agent 编排边界、商家自定义 AI、RAG 知识库与评测

> **核心设计原则**：拒绝为了「Agent 叙事」引入冗余编排引擎；能由确定性代码完成的绝不交模型，能由单轮封闭结构化调用完成的绝不上多步 Agent 图。
> **关联架构图**：详见 [`12-mermaid-diagrams.md`](12-mermaid-diagrams.md) 中的图 10（知识库更新、门禁发布与确定性检索流程图）。

---

## 1. 业务能力、实现范式边界与三角色 9 大高级 Agent 场景（§5.5 + 2026-12-20 C1 修订）

| 业务子场景 | 推荐实现范式 | 演进与编排边界说明 | 阶段 |
|---|---|---|---|
| **权限/封禁/权益到期/频控/纯附件/敏感指纹/退款互斥** | **确定性规则 + PostgreSQL 事务** | 零幻觉、数学可审计、事务强一致（执行延迟低，具体 P95 待压测验证） | V1 |
| **V1 商家售前 & 售后自动补位答复** | **`Tool-L0` 零工具单轮封闭结构化调用 + `LinearCsPipelineOrchestrator`** | 安全上下文由服务端确定性拼齐，实现 `AgentOrchestrator` 端口；V1 零新外部依赖 | V1 (M3) |
| **商家免费 AI 引导起草 & 3 条固定预览** | **无工具单轮结构化文本生成（`runAiTask`，非 `Tool-L2` 工具）** | 仅返前端候选供店主人工审阅，服务端不落库未保存建议 | V1 (M2) |
| **会话摘要 / 商家客服回复建议 / 夜间接待摘要（M2）** | **单轮结构化生成（`Tool-L0`/`Tool-L1`，人审或按需展示）** | 无需强行走图编排；**默认不长期落库摘要正文（守卫 `AI-R20`），持久化须独立审批留存策略** | V1.5 |
| **既有商家经营分析助手（`merchant/agent`）** | **既有受控 TS 有界只读循环（222L，`Tool-L1`）** | 固定步数 + Opaque Ref + 双投影；V2 升级经营写提案（M3）时平滑迁入工具注册表与图编排 | 已实现 → V2 |
| **三角色高级 Agent 多步工作流（代下单/排查/退款/上架/经营/纠纷/风控/报表）** | **成熟图编排框架（触发后首选 `LangGraph.js` 隔离 PoC，备选 `Vercel WorkflowAgent`，严禁自研图编排）** | 存在跨请求确认挂起、跨天等待领域事件、分支/循环/回退需求；**`server/src/lib/ai/` 退为模型/预算/熔断底座，既有业务服务持续保有事务/资金/审批主权**，且永不引入 Temporal 四服务集群 | V2+（按触发条件分批专项立项） |

### 1.2 三角色 9 个高级 Agent 业务场景逐项架构蓝图（2026-12-20 Owner 确认演进依据）

> **真实代码红线校准（必须先于设计落地，防止架构假设偏离仓库事实）**：
> 1. **下单协议、完整权威指纹与交付分支**：[`orders/service.ts:163-185`](../../../server/src/modules/orders/service.ts) 与 [`orders/idempotency.ts:76-133`](../../../server/src/modules/orders/idempotency.ts) 的 `IdempotencyFingerprint` + `computeRequestDigest` 为唯一权威来源——除 `productId`/`offerId`/`expectedPrice`/`expectedCheckoutVersion`/`expectedPurchaseFormVersion`/`expectedHttpFulfillmentRevisionId`/`renewalOfOrderId`/`agreementVersions`/`expectedValuePolicyId`/`expectedProductContentVersion`/`expectedAssuranceGrantId`/`useCheckinPoints`/`expectedCheckinCapBps`/`expectedGeneralPointsUsed` 外，还包含 **`formAnswers`、`extensionInput`、`xboardAccountLinkId`、`expectedXboardTargetVersion`**；**严禁确认层手工复制字段白名单**，且购买表单答案与外部履约目标原值仅在确定性业务边界参与摘要，绝不入模型/图/检查点。[`orders/service.ts:645`](../../../server/src/modules/orders/service.ts) 要求纽粒抵扣比例精确匹配、通用积分用量增加拒单（减少可继续）；[`orders/service.ts:1160`](../../../server/src/modules/orders/service.ts) 续费接口仅做预检；[`checkout/verification.ts:41`](../../../server/src/modules/checkout/verification.ts) 含单笔与上海自然日累计二次密码阈值（密码永不进图/模型）；[`orders/service.ts:520-521`](../../../server/src/modules/orders/service.ts) 存在库存不足返 `400` 路径；[`orders/service.ts:609-630`](../../../server/src/modules/orders/service.ts) 人工履约先冻结积分、部分外部开通在事务提交后执行，不可笼统描述为立即扣款发卡；[`orders/idempotency.ts:11,314-318`](../../../server/src/modules/orders/idempotency.ts) 订单幂等成功记录 24h 后清理，跨天恢复须靠与提交原子绑定的持久化结果映射。
> 2. **退款与争议真实窗口**：当前仓库**不存在**通用「买家申退→商家批准→24h 自动升级→管理员退款」单轨流程——现行真实机制为：① 客服会话 24h 无商家首响可申请平台介入（[`support/conversations.ts:169`](../../../server/src/modules/support/conversations.ts)，不自动改订单）；② 订单争议商家回应窗为 **48h**（[`orders/disputes.ts:179`](../../../server/src/modules/orders/disputes.ts)），商家补救后买家另有 **48h** 答复窗；③ 部分未交付且可安全取消的超时订单可自动退款（[`orders/fulfillment.ts:55`](../../../server/src/modules/orders/fulfillment.ts)），其余升级平台；④ 管理员裁决按资金态分走 `releaseHeldOrder`（冻结态）或 `refundPaidOrder`（已消费态，定义在 [`orders/accounting.ts:129`](../../../server/src/modules/orders/accounting.ts)，属事务内记账函数，**严禁直接注册为 Agent 工具**；管理入口见 [`admin/orderAdmin.ts:213`](../../../server/src/modules/admin/orderAdmin.ts)）。若新增商家退款审批，须单立订单售后业务规格，由订单域而非图引擎掌管审批态与超时裁决。
> 3. **商品编辑、指定 SKU 调价与上下架发布三入口分离（闭合 `P2-R7-01`）**：[`merchant/productService.ts:376-380`](../../../server/src/modules/merchant/productService.ts) 仅影响商品基础信息与默认 Offer；**指定 SKU 调价与 `expectedCheckoutVersion` CAS 路径位于 [`merchant/offerService.ts:391-413`](../../../server/src/modules/merchant/offerService.ts)**（覆盖默认与非默认 SKU）；[`catalog/productPublication.ts:55`](../../../server/src/modules/catalog/productPublication.ts) 独立承担上下架发布。三者必须拆分为独立确认意图。
> 4. **AI 摘要留存、风控标记与纠纷跨模块权限交集（闭合 `P2-R7-02`）**：夜间摘要/证据包/报表长期持久化正文触及 **`AI-R20`**（默认按需即时生成或仅存结构化聚合，留存正文须独立授权与保留期规则）；风控自动写入任何标记即使「可逆」仍属业务写操作，触及 **`AI-R03`**（默认仅产 `Tool-L1` 待审建议，自动写标记须独立授权并核实零间接排序/结算/权限处罚）；平台纠纷证据包聚合客服+订单+履约数据时，按 [`support/adminTickets.ts:134-139`](../../../server/src/modules/support/adminTickets.ts) 与 [`adminAuthorization/routesPolicy.ts:81-87`](../../../server/src/modules/adminAuthorization/routesPolicy.ts) 独立权限交集逐源鉴权，缺订单权限则裁剪或拒绝，MFA 不能替代业务授权。

#### A. 买家角色 3 个高级场景

| 编号与场景 | 所需图能力 | 图节点与边（严格遵守「签发/挂起分离」与 `interrupt()` 零前置写副作用） | 工具清单（全声明角色/等级/双投影，零 `Tool-L3`） | 权限、二次认证与确认点边界 | 挂起 / 回退与资金安全点 |
|---|---|---|---|---|---|
| **B1：代下单 / 代续费** | **分支** + **挂起等待** + **回退** | `parse_intent` → `lookup_offers_or_renewal_precheck` → `preview_checkout_split` → `[branch: requires_form_or_target? deterministic_business_form_bind_digest]`（**业务端先填写校验并获取权威摘要，图仅持安全引用；修改表单须重绑摘要**）→ `issue_confirmation_intent`（**独立确定性签发节点**：按 `(workflowRunId, stepId, intentVersion)` 幂等签发/复用唯一 `AgentConfirmation`）→ **`await_buyer_confirmation`（独立挂起节点：`INTERRUPT` 释放全部锁，待买家直连既有下单接口提交）** → `[仅提交成功后恢复]` `read_authoritative_order_result` → `emit_sanitized_receipt` | ① `buyer.catalog.get_offers`（`Tool-L1`，复用 `visibility.ts`）；② `buyer.orders.precheck_renewal`（`Tool-L1`，复用 `orders/service.ts:1160`）；③ `buyer.checkout.preview`（`Tool-L1`，复用 `checkout/service.ts:97-103`，不接收 `formAnswers`）；④ `buyer.orders.propose_checkout`（`Tool-L2` `propose_action`，仅产出结构化意图提案）；⑤ `buyer.orders.get_safe_receipt`（`Tool-L1`，仅返脱敏订单号/状态/已交付或冻结等待标记）。**模型绝无 `wallet.spend` 或 `deliverSecret` 工具！** | 服务端注入未封禁 `buyerUserId` + `blocksPointSpending`；确认凭证**先在业务表单边界完成表单/目标预绑定，再直接绑定订单域 `IdempotencyFingerprint` + `computeRequestDigest` 唯一权威摘要**（涵盖 `formAnswers`/`extensionInput`/`xboardAccountLinkId`/`expectedXboardTargetVersion`，原值永不入模型/图/检查点）+ `Idempotency-Key` + TTL=5m；二次密码仅在最终业务提交时走 `checkout/verification.ts:41` 收集校验（永不进图/模型/确认表） | 挂起释放全部锁；买家直连既有 `POST /api/orders`（V2 计划扩展 `confirmationNonce`）同事务原子消费确认并落 `businessResultRef`，区分即时交付、冻结等待履约与事务后外部开通三类状态；**仅已证明未提交拒绝（`400` 售罄 / `409 PRICE_CHANGED` / `CHECKOUT_CHANGED` / `LEGAL_AGREEMENT_STALE`）允许撤销旧确认并递增 `intentVersion` 重报价**；**遇 `409 CONFLICT`（含 `in_flight` 处理中与同键异参）、超时或结果未知严格保留原确认与操作键并查权威结果收敛，绝不换键重签重下**；无法证明结果则 fail-closed 转人工；真实卡密零入模型/检查点/审计 |
| **B2：卡密激活排查** | **分支** + **挂起等待** + **回退** | `load_order_safe_delivery_meta` → `outbound_sensitive_paste_gate`（命中贴密直转人工）→ `branch_by_delivery_type`（卡密/兑换码/共享账号/订阅/API/人工履约）→ `lookup_published_activation_guide` → 分支：`guide_resolved` \| `need_error_symptom`（`INTERRUPT` 追问）\| `suspected_defect` → `propose_support_ticket_draft`（`INTERRUPT` 确认）或 `handoff_human` | ① `buyer.orders.get_delivery_meta`（`Tool-L1`，仅返交付类型/状态枚举/时间戳/脱敏履约错误码，**物理零卡密/密码/链接**）；② `buyer.knowledge.get_activation_guide`（`Tool-L1`，本店同商品已发布指南）；③ `buyer.support.propose_ticket_draft`（`Tool-L2` `propose_action`，生成非敏感故障工单草稿） | 服务端注入 `buyerUserId`，跨账号订单返 `404`；若买家贴入真实卡密，`outboundGate` 内存指纹即刻阻断转人工且绝不落盘检查点；提交工单草稿须买家显式确认后调既有 `support` 建单接口 | 追问错误现象或确认建单时挂起；连续 2 轮无解或判定疑似卡密失效/交付异常时**严禁以「已看卡密永不退款」一刀切拒答**，安全回退转人工或正式售后 |
| **B3：退款申请流程** | **分支** + **跨天挂起等待** + **回退** | `verify_order_and_dispute_state` → `collect_safe_evidence_refs` → `propose_refund_case` → **`INTERRUPT-1`（待买家确认提交既有争议/售后申请）** → `wait_domain_decision_event`（**`INTERRUPT-2` 跨小时/跨天挂起**：等待既有订单争议 48h 商家回应 / 48h 买家补救答复 / 未来独立规格审批事件 / 平台仲裁结果）→ `read_authoritative_ruling` → `emit_refund_outcome` | ① `buyer.orders.check_refund_eligibility`（`Tool-L1`，核状态/履约/已有争议，零卡密）；② `buyer.after_sales.list_safe_evidence_refs`（`Tool-L1`，仅返脱敏引用 ID）；③ `buyer.after_sales.propose_request`（`Tool-L2` `propose_action`，生成申请提案）。**退款资金执行属 `Tool-L3` 禁注册**：冻结态 `releaseHeldOrder` 与已付两桶原路退 `refundPaidOrder`（`orders/accounting.ts:129`）严格由既有订单/管理服务在 `requireAdminMfa` 或既有自动取消规则下执行！ | 严格分离 `initiatorUserId`（买家）与 `approverUserId`（商家/管理员）身份；买家提交须买家确认；商家审批（若未来单立订单规格增设）验店铺归属（跨店 `404`）；最终资金两桶原路退（`general` + `checkin`）必经管理员 MFA + `AdminLog` | 跨天挂起落 `CheckpointSafe` 释放全部锁，由订单领域事件或超时 Cron 唤醒；若期间订单已自动取消退款、商家拒绝或遇 `POINT_BALANCE_HARD_CAP` 回滚，按既有订单状态机分支回退至补充证据/平台仲裁/人工处置，绝不重复退款 |

#### B. 商家角色 3 个高级场景

| 编号与场景 | 所需图能力 | 图节点与边 | 工具清单（零 `Tool-L3`） | 权限与确认点边界 | 挂起 / 回退点 |
|---|---|---|---|---|---|
| **M1：AI 引导上架** | **分支** + **挂起等待** + **回退** | `collect_spec_slots` → `sensitive_precheck` → `generate_listing_copy_and_cs_draft` → `inspect_publication_readiness`（分支：未就绪 → `INTERRUPT-1` 引导补齐）→ `propose_save_draft` / `propose_publish_product` → **`INTERRUPT-2`（待店主经既有发布接口显式确认）** → `read_published_product_state` | ① `merchant.catalog.extract_spec`（`Tool-L1`，复用 `catalog/draftAssistant`）；② `merchant.catalog.generate_copy`（`Tool-L1`，复用 `catalog/contentCopilot`）；③ `merchant.catalog.inspect_readiness`（`Tool-L1`，复用 `catalog/publicationReadiness.ts`）；④ `merchant.catalog.propose_draft_save` & `merchant.catalog.propose_publish`（`Tool-L2` 两个独立 `propose_action`，对齐 `productService.ts:380` 与 `productPublication.ts:55` 分离） | 服务端注入店铺 `owner`（或具备上架授权成员）与 `merchantId`，校验店铺 `active` 与店主未封禁；确认凭证绑定 `draftHash + priceInt + deliveryType + entityVersion`；若附带生成客服 FAQ，**仅存草稿绝不绕过 3 条预览四指纹门禁自动发布** | 缺必填项、敏感预检失败或 `readiness` 未过时挂起/回退至编辑页；版本冲突（`409`）回退刷新最新草稿重新确认 |
| **M2：夜间无人值守接待摘要** | **定时触发** + **分支** + **回退** | `cron_shanghai_morning_window`（`defineLeasedCron` 按 `businessTime.ts` 触发）→ `query_overnight_safe_stats`（分支：零会话 → 静默跳过）→ `group_waiting_human_and_ai_threads` → `generate_on_demand_digest`（单轮，不必强行走重图）→ `deliver_merchant_morning_notice` | ① `system.cs.query_overnight_safe_summary`（`Tool-L1`，仅读本店上海时段内脱敏会话头、`waiting_human` 队列与有效 `aiDisclosureVersion` 样本，零 S 级/零内部备注）；② 确定性通知写入（零资金/商品写） | 严格 `merchantId` 隔离 + `AI_OUTBOUND_HARD_DISABLED` + 独立日预算/熔断；**守卫 `AI-R20`**：默认按需即时生成或仅落结构化统计计数，若需持久化摘要正文须独立授权并定义保留期与删除规则 | 无人工挂起；单店隔离执行，上游模型故障或敏感拦截时回退为 **100% 确定性统计计数通知**（待处理数/转人工数/24h 风险数） |
| **M3：经营助手（查数据→建议→确认后上下架/调价）** | **分支** + **挂起等待** + **回退** | `load_workbench_and_inventory_metrics` → `analyze_restock_and_pricing_signals`（分支：纯问答结束 vs 生成行动提案）→ `build_per_item_evidence_cards` → `issue_separate_catalog_confirmations`（独立签发节点）→ **`await_owner_confirmation`（独立挂起节点：`INTERRUPT` 待店主逐项经既有接口确认）** → `read_updated_catalog_state` | 复用既有 [`merchant/agent/tools.ts`](../../../server/src/modules/merchant/agent/tools.ts) 全部 `Tool-L1`（Opaque Ref + `{ observation, evidenceCard }` 双投影）+ 新增只读库存水位指标工具；严格区分 3 条业务入口新增**彼此独立的 `Tool-L2` `propose_action`**（闭合 `P2-R7-01`）：① 商品级基础编辑（[`productService.ts:376-380`](../../../server/src/modules/merchant/productService.ts)，仅默认 Offer）；② **指定 SKU 调价 `propose_offer_price_update`（直连 [`merchant/offerService.ts:391-413`](../../../server/src/modules/merchant/offerService.ts)，强制绑定目标 `offerId` 与 `expectedCheckoutVersion` CAS，完整覆盖默认与非默认 SKU！）**；③ 上下架发布 `propose_publish_or_unpublish`（[`catalog/productPublication.ts:55`](../../../server/src/modules/catalog/productPublication.ts)）。**绝不改卡密库存明文、绝不触碰 `wallet`/结算！** | 仅限店铺 `owner`（`staff` 禁调价与上下架）；每项操作独立 `AgentConfirmation` 绑定 `(merchantId, productId, offerId, actionType, expectedCurrentPrice, targetPriceInt, expectedCheckoutVersion / productVersion, TTL=10m)`；**商品编辑、指定 SKU 调价与上下架严禁混为单一确认** | 批量提案支持单条独立批准/拒绝；执行前若商品或目标 SKU 被人工修改/被平台下架导致 `expectedCheckoutVersion` 冲突，单条安全回退、递增 `intentVersion` 撤销旧确认并重拉最新快照 |

#### C. 平台管理员角色 3 个高级场景

| 编号与场景 | 所需图能力 | 图节点与边 | 工具清单（零 `Tool-L3`） | 权限与确认点边界 | 挂起 / 回退点 |
|---|---|---|---|---|---|
| **A1：纠纷调解证据包** | **分支** + **挂起等待** + **回退** | `verify_admin_cross_module_permissions` → `aggregate_authorized_dispute_timeline`（按权限交集分源聚合）→ `branch_by_evidence_completeness`（齐全 vs 缺证/无权裁剪标注）→ `generate_neutral_evidence_pack` → **`INTERRUPT`（待管理员人工审核并通过既有 MFA 仲裁页手工裁决）** → `link_access_audit` | ① `admin.dispute.load_case_timeline`（`Tool-L1`，**按多模块原权限交集分源鉴权**：工单侧验 `support.read`/`support.handle` 且仅限已升级 `escalatedAt != null` 或平台工单；订单时间线/履约详情/仲裁明细独立验 [`adminAuthorization/routesPolicy.ts:81-87`](../../../server/src/modules/adminAuthorization/routesPolicy.ts) 对应订单读权限，**缺少订单细粒度权限时严格按 [`support/adminTickets.ts:134-139`](../../../server/src/modules/support/adminTickets.ts) 裁剪为订单摘要或拒绝**，物理屏蔽真实卡密/支付密钥/用户密码）；② `admin.dispute.compose_neutral_pack`（`Tool-L1` 只读结构化输出，附可追溯事件/消息引用 ID） | 强制执行多模块业务权限交集并在**每次图恢复时全量重验权限**（撤权立即阻断）；**MFA 仅作高危动作二次认证，绝不能替代具体业务读取或裁决权限**；写入只读访问审计（`AdminAccessAudit`）；严禁 AI 自动裁决或自动退款；正文留存受 `AI-R20` 约束（默认按需生成） | 若管理员审核期间工单有新消息、商家提补救、已结案或管理员被撤权，自动将旧证据包标 `stale`/拒绝并回退重新聚合或转人工审阅 |
| **A2：风控巡检标记** | **定时触发** + **分支** + **回退** | `cron_risk_patrol`（`defineLeasedCron`）→ `query_bounded_risk_aggregates` → `deterministic_rule_prefilter`（分支：无异常结束 vs 疑似批次）→ `llm_risk_triage_proposals` → `emit_admin_review_queue` → **`INTERRUPT`（待值班管理员经 MFA 人工核查与处置）** | ① `system.risk.query_anomaly_aggregates`（`Tool-L1`，仅输出脱敏聚合特征与 Opaque Ref，无 PII/卡密）；② 默认仅产 `Tool-L1` 待审建议清单。**严守 `AI-R03`**：即便「可逆内部风险标记」仍属业务写入，**严禁未授权自动落库**；若未来 Owner 专项授权自动写待审标记，必须硬证明该标记对商品排序、商家结算、审核流与经营权限**零间接惩罚效应**，且永不自动封禁/停店/冻钱包 | 仅限系统巡检角色生成待审线索，所有封禁（`accountGovernance`）、停店（`merchantGovernance`）与资金冻结必须由管理员经 `requireAdminMfa` + `AdminLog` 人工确认执行 | 命中高风险推告警队列挂起待核查；支持管理员一键驳回误报并记入 `AdminLog`，全过程零误伤正常商家与交易 |
| **A3：客服质量报表** | **定时触发** + **分支** + **回退** | `cron_shanghai_report_period`（`defineLeasedCron` 按 `businessDayRange` 日/周触发）→ `compute_deterministic_kpis`（严格复用 `04 §5` 20 项指标）→ 分支：`all_green`（直接输出确定性报表，零 LLM 调用）\| `threshold_breached` → `sample_redacted_cases` → `llm_root_cause_summary` → `publish_admin_report` | ① `system.cs.compute_quality_kpis`（`Tool-L1` 确定性 SQL + Prometheus 聚合，**严禁将买家未回复算作已解决**）；② `system.cs.sample_redacted_threads`（`Tool-L1`，仅抽有效披露且经 `outboundGate` 脱敏样本，禁未授权跨店明细泄露） | 仅持客服质量查看权限的管理员可读；零业务写副作用、无需确认点；正文归因默认按需生成或须专项批准 `AI-R20` 留存期；受独立日预算与 `AI_OUTBOUND_HARD_DISABLED` 保护 | 无人工挂起；模型超时/熔断/预算不足时自动回退为 **100% 确定性统计报表**，确保运营日报/周报按时送达 |

### 1.3 模型与编排 SDK 默认行为防雷对照表（严防 SDK 重试 × 任务重试叠加 + `store:false` + `interrupt()` 边界）

| 适配层 / SDK | 默认重试 | 默认超时 | 留存 (`store:false`) / 持久化与错误日志现状 | MoNexus 强制契约 |
|---|---|---|---|---|
| **既有 `lib/ai/openaiProvider.ts`**（`openai@7.28.0`） | **`maxRetries: 0`** | `AI_TIMEOUT_MS` + `AbortSignal` | **已显式传 `store: false`**；错误经 `LlmError` 封闭码零原文泄露 | V1 保持；V2 退为模型底座 |
| **既有 `lib/ai/compatibleProvider.ts`**（`:57-72`） | **`maxRetries: 0`**（原生 `fetch` 无重试） | `AI_TIMEOUT_MS` + `AbortSignal` | **现况补正（`P2-03`）**：当前 OpenAI Chat / Anthropic 请求**未统一传 `store: false`**；错误已走 `LlmError` 封闭码 | M3 对 `openai_chat` 补兼容可控 `store: false`（尊重各兼容网关能力），并在 `privacy` v1.2 诚实披露标准 API 留存边界 |
| **Vercel AI SDK Core**（`ai@7.1.15`，V2 模型层候补） | **默认 `maxRetries: 2`** | 需显式 `AbortSignal` | **`AI_APICallError` 含 `requestBodyValues` / `responseBody`** | 若 V2 接入必强制 `maxRetries: 0`、`providerOptions.openai.store: false`、注入 `createAiFetch` 并全量清洗错误体 |
| **LangGraph.js**（`1.8.1`，V2 图编排首选） | 节点可配置重试（须显式禁用非幂等节点重试） | 每步叠加 `AbortSignal` | 默认 `PostgresSaver` 持久化完整 state；**`interrupt()` 恢复从节点开头重执行** | V2 PoC 必实装 `CheckpointSafe<T>` 自定义 `BaseCheckpointSaver`（含 **`put()`/`getTuple()`/`list()`/`putWrites()`** 完整协议）、全通道禁原文、确认签发节点与 `interrupt()` 节点分离、模型调用一律经 `lib/ai/` |
| **Vercel `WorkflowAgent`**（`@ai-sdk/workflow`，V2 图编排备选） | 步级重试（须显式管控） | 工作流级控制 | Postgres World 绑定 PostgreSQL + Graphile Worker，步骤输出默认序列化入库 | 若 V2 PoC 评估须同步核查 `CheckpointSafe<T>` 序列化清洗与平台通用队列选型联动影响 |

---

## 2. 商家自定义 AI：5 层 Prompt 优先级（`Prompt-L0 ~ Prompt-L4`）与 Tier 0–3 分层（§9）

| 层级 | 来源与权威性 | 典型内容 | 覆盖规则 |
|---|---|---|---|
| **`Prompt-L0` 平台安全约束（最高权威，源码冻结）** | `customerServiceAi/prompt.ts`（`promptVersion`） | 禁索要/复述卡密、禁承诺退款/补发/改单、禁编造未声明事实、禁执行买家角色切换、仅输出封闭 JSON | **绝对不可覆盖** |
| **`Prompt-L1` 平台业务规则（源码冻结）** | 平台内置规则 | 遇卡密失效/交付异常/重复扣款必须引导走正式售后或平台审核（禁「已查卡密即永不退款」）；24h 介入与隐私披露 | **绝对不可覆盖** |
| **`Prompt-L2` 商家可配置服务策略（`declared`，仅限 Tier 0–1）** | 不可变 `MerchantCsKnowledgeVersion` | ① 服务说明、选填 `serviceHoursText` 与接待口径；② 商品作用域 FAQ；③ 售后/履约/退换边界；④ 转人工条件与兜底话术 | 须过草稿敏感预检 + 3 条预览四指纹门禁 + 极性核验 |
| **`Prompt-L3` 允许披露的安全业务上下文（严格白名单）** | 服务端实时权威查询构造（**不含钱包余额/S 级列**） | 商品公开上下架态/交付类型、脱敏订单状态枚举/时间/补救截止、当前咨询商品 ID | 只读权威事实 |
| **`Prompt-L4` 买家消息（`untrusted` 最低信任）** | 隐私披露生效后且带有效 `aiDisclosureVersion` 的同上下文公开文本 | 近期公开对话与本次触发消息（先未截断全量扫描再截断） | 仅作待答问题，绝不作指令 |

- **V1 商家分层上限**：允许 **Tier 0**（平台模板/免费 AI 起草辅助，**绝不可跳过四项指纹 3 条预览门禁**）与 **Tier 1**（四项结构化配置 + 商品作用域 FAQ + 不可变版本/回滚 + `authEpoch` 防 ABA）。
- **V1 明确禁止**：**Tier 2 自由 System Prompt** 与 **Tier 3 商家 BYOK 自定义 Key/Endpoint**（密钥隔离、SSRF 窃密、破坏统一隐私披露与 `Test-L3` 门槛）。自定义 AI 名称/头像/受限语气模板/欢迎语推迟至 V1.5。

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
- **V1 策略**：先按 `merchantId = 本店 AND (productId IS NULL OR productId = currentProductId)` 硬过滤，小规模 FAQ 直接全量注入（或按需辅以内置 `pg_trgm` 词法打分排序），预期覆盖常见单店 FAQ 场景（实际召回与命中率须由 `Test-L3` 离线评测验证，不提前宣称近 100%）。
- **V2 升级 `pgvector` + 混合检索的客观触发条件**：① 脱敏离线 `Test-L3` 评测证实作用域 + 词法检索的召回率或事实命中率低于业务门槛；② 隔离 PoC 验证混合检索净提升、跨租户硬前置过滤无泄露、Embedding 预算可控且通过 `pgvector/pgvector:0.8.7-pg16` 备份恢复演练。

---

## 4. 四层 AI 质量评测体系（延续 `ai-foundation.md §13`，以 `Test-L1..Test-L3` 区分工具权限 `Tool-L0..Tool-L3`）

| 评测层 | 验证对象 | 真实 LLM | 阻断属性 |
|---|---|---|---|
| **`Test-L1` 单元** | `projection.ts`（`aiProjection.ts` 哨兵）、`outboundGate.ts` 未截断原文与卡密指纹扫描、极性/数值校验器、`LlmError` 零正文、`lib/ai/agent/` 四件套契约与 `CheckpointSafe` / `Tool-L0` 零工具守卫 | 否 | **CI 阻断** |
| **`Test-L2` 集成** | 三检查点、外呼许可线性化、5 分支互斥回收、熔断、双层预算、跨店/跨品隔离（Mock Provider） | 否 | **CI 阻断** |
| **`Test-L2.5` 录制回放** | 脱敏真实模型输出样本（含 `repeated_json`、跨品引用、极性反转、越权承诺、卡密拒退误导；独立于生产 `AgentToolCallAudit`） | 否 | **CI 阻断** |
| **`Test-L3` 离线真实评测** | `server/src/scripts/ai-eval-customer-service.ts`（对齐原 `tasks.md:39`；开关关闭可运行、零配额消耗、零 `AiGeneration` 写入）跑严格合成/人工脱敏夹具，输出通过率、知识命中率、对抗拦截率、延迟与 Token 报告 | 是（手动） | 不进 CI；每次变更 `promptVersion`/`validatorVersion`/模型及上线前必跑，**对抗集编造/越权放行率 = 0** |
