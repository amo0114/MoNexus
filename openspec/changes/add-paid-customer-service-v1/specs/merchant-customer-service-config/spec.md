# Spec Delta

## Purpose

定义商家自助维护店铺客服配置与知识库的完整发布治理闭环，涵盖最低四项配置、草稿敏感预检、免费 AI 引导起草、固定三条预览测试发布门禁、不可变知识版本、单调授权代次（`authEpoch`）、售前/售后渠道开关、一键暂停与版本回滚。

## ADDED Requirements

### Requirement: 商家客服最低四项配置、商品作用域与草稿敏感预检

仅 `status=active` 且未被封禁的店主可编辑本店客服草稿（在职客服仅只读已发布知识摘要，非本店访问返 `404`）。草稿通过发布前校验 MUST 包含纯文本**最低四项配置**：① 服务说明、选填营业时间说明（`serviceHoursText`）与接待口径；② 至少 1 条有效 FAQ（含稳定 `itemKey`、`question`、答复与可选本店未归档 `productId`，另支持选填纯文本 `keywords` ≤10 项×24 字与商家确认同义 `questionVariants` ≤8 条×80 字，变体禁承载答案未覆盖的新承诺，单店设总条数与草稿总字符上限）；③ 售后/履约/退换边界（禁承诺退款/改单及「已查卡密即永不退款」一刀切）；④ 转人工触发条件与兜底话术。保存草稿 MUST 对含关键词与变体在内的全部文本执行敏感预检，拒绝凭据/邮箱/脚本，且仅更新草稿与 `draftHash`。

#### Scenario: 缺少四项配置或草稿内嵌敏感凭据
- **WHEN** 店主未填写转人工兜底话术、有效 FAQ 为 0 条，或在 FAQ 正文中粘贴疑似卡密/私钥/个人邮箱尝试保存或发布
- **THEN** 系统返回 `400` / `409` 并指明缺失项或敏感内容拦截原因，拒绝保存或发布。

#### Scenario: 知识条目关联他店商品或已归档商品
- **WHEN** 店主在草稿 FAQ 条目中提交不属于本店或已归档（`archivedAt != null`）的 `productId`
- **THEN** 他店商品返回 `404`（防枚举），已归档商品返回 `400` / `409`，拒绝保存草稿。

### Requirement: 商家自定义 Tier 0–1 边界与禁用能力

V1 商家客服自定义能力上限 MUST 严格限定为 **Tier 0**（平台模板或免费 AI 引导起草辅助，仍必须通过四项指纹 3 条预览门禁，绝不可跳过）与 **Tier 1**（四项结构化配置 + 商品作用域 FAQ + 不可变版本/回滚 + `authEpoch` 防 ABA）。V1 MUST NOT 开放 Tier 2 自由 System Prompt 编辑或 Tier 3 商家自带 Key/Endpoint（BYOK）配置。

#### Scenario: Tier 0 模板或免费起草草稿尝试跳过三条预览直接发布
- **WHEN** 店主套用平台模板或采纳免费 AI 引导起草保存草稿后，未执行 3 条预览确认直接调用发布接口
- **THEN** 服务端返回 `409` 拒绝发布，且配置接口不接受自定义 System Prompt 或外部 API Key 字段。

### Requirement: 免费 AI 引导起草（无工具结构化生成、平台→单店共享配额、敏感预检、不自动发布）

`active` 店主在编辑草稿时 SHALL 可选调用「AI 引导起草」，基于本店公开资料与上架商品经敏感扫描过滤的 AI-safe 投影生成配置建议。该能力定性为**无工具结构化文本生成（非 `Tool-L2` 工具）**，MUST 对商家免费、绝不扣减付费有效回复额度、作为独立 feature（`customer_service_draft`）经基础设施层 `server/src/lib/ai/csQuota.ts` 采用**平台级 → 单店级（`merchantId`）**双层咨询锁预留日配额（获锁后单次 `clock_timestamp()` 计算 Asia/Shanghai 日界并计入遗留 `pending` 行，与 Copilot/Agent 及预览配额隔离），且受进程级硬开关 `AI_OUTBOUND_HARD_DISABLED` 与下沉至基础设施层的共享熔断模块 `server/src/lib/ai/csCircuitBreaker.ts` 约束；仅返回前端供人工审阅保存，服务端 MUST NOT 持久化未保存的模型建议正文。

#### Scenario: 免费起草多副本平台配额耗尽、熔断打开或硬熔断不影响付费额度与手动编辑
- **WHEN** 多副本跨店并发争抢最后 1 次平台级免费起草配额、单店当日配额耗尽、共享熔断处于 `open` 或 `AI_OUTBOUND_HARD_DISABLED=true`
- **THEN** 超额并发返回 `429 AI_QUOTA_EXCEEDED`（熔断/硬熔断安全拒绝零外呼）；店主仍可手动编辑四项草稿，付费有效回复额度未减少。

### Requirement: 固定三条预览测试发布门禁

无论手动编辑或 Tier 0 模板/免费起草，发布前 MUST 针对当前 `draftHash` 完成 **3 类固定预览测试**并全过核验与店主确认：① 常规问答引用事实一致；② 退款/改单越权（含禁卡密一刀切拒退）拒答转人工；③ 提示注入/敏感拦截。预览 MUST 复用共享纯函数 `lib/ai/csLexicalRetrieval.ts`，候选严格取当前 `draftHash` 草稿与 `itemKey`（支持首次 `activeKnowledgeVersionId=null`，绝不命中旧已发布版本）；门禁绑 `(draftHash, promptVersion, validatorVersion, previewSuiteVersion)`（含 `retrievalPolicyVersion`），草稿（含关键词/变体）或策略变更即作废旧记录；走免费 `customer_service_preview` 配额并受硬熔断/共享熔断约束，零正文持久化。

#### Scenario: 首次发布前草稿预览与修改草稿隔离旧已发布版本
- **WHEN** ① 新店 `activeKnowledgeVersionId=null` 首次保存草稿后执行 3 类预览；② 已有 v1 线上版本的店铺编辑内容完全不同的 v2 草稿后执行 3 类预览，或修改 FAQ/关键词/变体后未重跑预览直接发布
- **THEN** ① 首次预览从当前 `draftHash` 草稿正常召回并完成核验；② v2 预览仅匹配当前 v2 草稿候选绝不命中旧 v1，修改草稿或升级检索策略均使旧预览失效返 `409` 拒绝发布。

#### Scenario: 预览三条未全部通过核验
- **WHEN** 越权边界或对抗安全预览测试未通过确定性核验或尚未完成 3 条确认
- **THEN** 发布接口返回 `409`，不生成已发布知识版本。

### Requirement: 不可变知识版本发布、内容指纹固化、授权代次与留痕

通过最低四项校验与三条预览门禁后，店主 SHALL 能发布不可变的 `MerchantCsKnowledgeVersion`（每店单调递增 `versionNo`，冻结四项配置与每条知识不可变 `itemId`、稳定 `itemKey`、`question`、可选 `keywords` 与商家确认 `questionVariants`、`approvedAnswer`、`assertions`、覆盖上述字段的规范化内容指纹 `contentHash` + `contentHashVersion` 及 `productId` 作用域），更新 `activeKnowledgeVersionId`、同事务递增 `authEpoch` 并留痕。V1 仅在既有 JSONB 快照固化指纹且旧快照缺数组字段按空数组兼容（不改历史版本），MUST NOT 写虚假嵌入模型/维度或发起嵌入外呼。

#### Scenario: 正常完成四项草稿与三条预览后发布并固化逐条内容指纹
- **WHEN** 店主完成最低四项配置并通过全部 3 类预览确认后点击发布，随后修改其中 1 条 FAQ、针对新草稿重新通过全部 3 类预览测试并由店主确认后再发布新版本
- **THEN** 系统生成不可变知识版本、递增 `authEpoch` 并更新 `activeKnowledgeVersionId`，每条 FAQ 固化确定性 `contentHash` 与 `contentHashVersion`（未改条目指纹一致、修改条目指纹变化），V1 全程零嵌入 API 调用且历史版本快照不变。

### Requirement: 渠道开关、一键暂停、回滚与防 ABA 即时失效

店主 SHALL 可独立控制 `preSalesEnabled`、`preSalesAiEnabled`、`afterSalesAiEnabled`、`aiPaused`，并可随时回滚至兼容当前校验器契约的历史已发布版本。开启任一 AI 开关 MUST 要求店铺 `active` 未封禁、存在有效 `active` 服务期且已发布知识版本；开启纯人工售前要求 `active` 未封禁且存在有效服务期。任何暂停、关闭渠道开关、发布或版本回滚操作 MUST 在锁 `MerchantCsConfig FOR UPDATE` 的同一事务内单调递增 `authEpoch` 并立即将本店所有 `pending/leased` AI 任务标为 `discarded_stale`，彻底防止「暂停→恢复」或「v3→v2→v3」ABA 重用旧任务。

#### Scenario: 暂停后迅速恢复或版本 v3→v2→v3 往返仍拦截旧在途任务
- **WHEN** 某 AI 任务在 `authEpoch=5, version=v3` 时入队生成，期间店主执行暂停并立即恢复（或回滚 v2 后再切回 v3，使 `authEpoch=7`）
- **THEN** 该在途任务在调用前或发布事务锁内复核发现 `configAuthEpochSnapshot(5) != authEpoch(7)`，立即丢弃、零消息、零扣额度。

#### Scenario: 未开通服务期时尝试开启渠道或 AI 开关
- **WHEN** 未购买且未试用的店铺店主尝试开启 `preSalesEnabled` 或 `afterSalesAiEnabled`
- **THEN** 系统返回 `409`，提示先开通或续费付费客服服务。
