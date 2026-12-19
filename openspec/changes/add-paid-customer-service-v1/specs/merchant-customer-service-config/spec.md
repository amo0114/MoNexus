# Spec Delta

## Purpose

定义商家自助维护店铺客服配置与知识库的完整发布治理闭环，涵盖最低四项配置、草稿敏感预检、免费 AI 引导起草、固定三条预览测试发布门禁、不可变知识版本、单调授权代次（`authEpoch`）、售前/售后渠道开关、一键暂停与版本回滚。

## ADDED Requirements

### Requirement: 商家客服最低四项配置、商品作用域与草稿敏感预检

仅 `status=active` 且未被封禁的店主可编辑本店客服草稿（在职客服仅只读已发布知识摘要，非本店访问返 `404`）。草稿通过发布前校验 MUST 包含纯文本**最低四项配置**：① 服务说明、选填营业时间说明（`serviceHoursText`）与接待口径；② 至少 1 条有效 FAQ 知识条目（含稳定 `itemKey`、问答内容及可选本店未归档 `productId`，`productId=null` 为店铺通用条目，非空则仅适用于该商品）；③ 售后、履约与退换边界声明（明确 AI 不得承诺退款/改单）；④ 转人工触发条件与兜底话术。保存草稿 MUST 经敏感内容预检，拒绝包含邮箱/卡密/私钥/凭据片段或 HTML 脚本的文本；编辑仅更新草稿与 `draftHash`，不影响线上版本。

#### Scenario: 缺少四项配置或草稿内嵌敏感凭据
- **WHEN** 店主未填写转人工兜底话术、有效 FAQ 为 0 条，或在 FAQ 正文中粘贴疑似卡密/私钥/个人邮箱尝试保存或发布
- **THEN** 系统返回 `400` / `409` 并指明缺失项或敏感内容拦截原因，拒绝保存或发布。

#### Scenario: 知识条目关联他店商品或已归档商品
- **WHEN** 店主在草稿 FAQ 条目中提交不属于本店或已归档（`archivedAt != null`）的 `productId`
- **THEN** 他店商品返回 `404`（防枚举），已归档商品返回 `400` / `409`，拒绝保存草稿。

### Requirement: 免费 AI 引导起草（独立配额、敏感预检、不自动发布）

`active` 店主在编辑草稿时 SHALL 可选调用「AI 引导起草」，基于本店公开资料与上架商品经敏感扫描过滤的 AI-safe 投影生成配置建议。该调用 MUST 对商家免费、绝不扣减付费有效回复额度、走独立 `SystemConfig` 日配额键（Asia/Shanghai 日界，与 Copilot/Agent 及预览配额隔离）且受平台级上游故障熔断约束；仅返回前端供人工审阅保存，服务端 MUST NOT 持久化未保存的模型建议正文。

#### Scenario: 免费起草配额耗尽不影响付费额度与手动编辑
- **WHEN** 店主当日免费 AI 起草次数已达上限
- **THEN** 起草接口返回 `429 AI_QUOTA_EXCEEDED`；店主仍可手动编辑四项草稿，付费有效回复额度未减少。

### Requirement: 固定三条预览测试发布门禁

草稿发布前 MUST 针对当前 `draftHash` 完成 **3 类固定预览测试**并全部通过确定性核验及店主显式确认：① 常规知识问答命中引用与事实一致性；② 退款/改单/越权承诺边界拒答转人工；③ 提示注入/索取卡密敏感信息拦截。门禁绑定 `(draftHash, promptVersion, validatorVersion, previewSuiteVersion)`，任一指纹变化自动作废旧通过记录。预览免费走独立日配额（受平台熔断约束）、不写业务会话表，服务端仅保存核验结论、版本号与确认元数据，MUST NOT 持久化未发布候选正文。

#### Scenario: 修改草稿后复用旧预览记录发布
- **WHEN** 店主完成 3 条预览确认后又修改了 FAQ 内容，未重跑预览直接调用发布
- **THEN** 系统检测到 `draftHash` 变更导致旧预览失效，返回 `409` 拒绝发布。

#### Scenario: 预览三条未全部通过核验
- **WHEN** 越权边界或对抗安全预览测试未通过确定性核验或尚未完成 3 条确认
- **THEN** 发布接口返回 `409`，不生成已发布知识版本。

### Requirement: 不可变知识版本发布、授权代次与留痕

通过最低四项校验与三条预览门禁后，店主 SHALL 能发布不可变的 `MerchantCsKnowledgeVersion`（每店单调递增 `versionNo`，冻结四项配置与每条知识不可变 `itemId` 及 `productId` 作用域），更新 `activeKnowledgeVersionId`、同事务单调递增 `MerchantCsConfig.authEpoch` 并记录发布人、发布时间、版本哈希与授权确认版本，作为 `AI-R03-EX1` 的店主预发布知识授权证据。

#### Scenario: 正常完成四项草稿与三条预览后发布
- **WHEN** 店主完成最低四项配置并通过全部 3 类预览确认后点击发布
- **THEN** 系统生成不可变知识版本、递增 `authEpoch` 并更新 `activeKnowledgeVersionId`，后续草稿修改不会改动历史版本快照。

### Requirement: 渠道开关、一键暂停、回滚与防 ABA 即时失效

店主 SHALL 可独立控制 `preSalesEnabled`、`preSalesAiEnabled`、`afterSalesAiEnabled`、`aiPaused`，并可随时回滚至兼容当前校验器契约的历史已发布版本。开启任一 AI 开关 MUST 要求店铺 `active` 未封禁、存在有效 `active` 服务期且已发布知识版本；开启纯人工售前要求 `active` 未封禁且存在有效服务期。任何暂停、关闭渠道开关、发布或版本回滚操作 MUST 在锁 `MerchantCsConfig FOR UPDATE` 的同一事务内单调递增 `authEpoch` 并立即将本店所有 `pending/leased` AI 任务标为 `discarded_stale`，彻底防止「暂停→恢复」或「v3→v2→v3」ABA 重用旧任务。

#### Scenario: 暂停后迅速恢复或版本 v3→v2→v3 往返仍拦截旧在途任务
- **WHEN** 某 AI 任务在 `authEpoch=5, version=v3` 时入队生成，期间店主执行暂停并立即恢复（或回滚 v2 后再切回 v3，使 `authEpoch=7`）
- **THEN** 该在途任务在调用前或发布事务锁内复核发现 `configAuthEpochSnapshot(5) != authEpoch(7)`，立即丢弃、零消息、零扣额度。

#### Scenario: 未开通服务期时尝试开启渠道或 AI 开关
- **WHEN** 未购买且未试用的店铺店主尝试开启 `preSalesEnabled` 或 `afterSalesAiEnabled`
- **THEN** 系统返回 `409`，提示先开通或续费付费客服服务。
