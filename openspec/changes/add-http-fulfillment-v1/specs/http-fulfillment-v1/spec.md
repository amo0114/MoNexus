# Spec Delta

## Purpose

允许平台自营订阅商品通过有签名的 HTTP 契约向多个独立供应商履约，运营可独立暂停新单，购物条款、远端证据与积分结算可追溯。

## ADDED Requirements

### Requirement: 实例与不可变修订

系统 SHALL 保留 `http_` 命名空间，实例以 `http_<slug>` 唯一标识，`slug` 匹配 `^[a-z][a-z0-9_]{0,26}$`，实例不可删除、改名或复用。配置复用 IntegrationConfig 和不可变业务修订。草稿与修订均须严格验证 `protocolVersion: 1`、`label`、`baseUrl`、`keyId`、`supportsCancel`、`allowedInputKeys`。label 最多 60 字符，keyId 匹配 `^[A-Za-z0-9._-]{1,64}$`。白名单按 ASCII 升序保存，最多 16 个不同的 `^[A-Za-z][A-Za-z0-9_]{0,31}$` 键。凭据为 64 位小写十六进制字符串，按草稿或正式修订 ID 加密；换地址（含路径）或密钥须用从未发布的 keyId 并重新探测。旧草稿密文不可读时，可提交从未发布的新 keyId 和密钥恢复。换址 MUST 遵守跨地址历史密钥隔离规则。通过轮换恢复损坏草稿时，新密钥须与可读的活动密钥不同。重新封装不改变业务修订。

#### Scenario: 独立发布与开关
- **WHEN** 管理员创建实例、更新草稿、在事务外探测并发布
- **THEN** 初始版本为 1 且暂停接单，探测只在草稿版本和 ID 未变时记为成功，发布保留开关，显式接单变更只影响该实例新结账。

#### Scenario: 跨地址历史密钥隔离
- **WHEN** 保存实例草稿或轮换密钥，并校验其目标地址和密钥
- **THEN** 检查本实例的全部已发布修订。对规范化地址不同或无法确认地址相同的修订，历史密钥不可读时返回 409，历史密钥与草稿密钥相同时返回 400。普通同址草稿恢复仍可使用从未发布的 keyId 和有效密钥。

#### Scenario: 探测期间草稿并发变更
- **WHEN** 探测失败且回锁时草稿版本或 ID 已变更
- **THEN** 提交原草稿版本及脱敏失败诊断的审计记录，保持测试版本，返回 409。

#### Scenario: 任务冻结和前缀冲突
- **WHEN** HTTP 订单创建或应用新迁移
- **THEN** Job 生成一次 UUIDv4 operationKey，冻结 SKU、输入、同实例配置修订及协议版本；数据库拒绝缺列、异属修订及快照变更，并在迁移预检发现 Offer、Order 或 Job 占用字面前缀时中止，报告数量和 ID。

### Requirement: HTTP v1 传输与身份绑定

Host SHALL 请求规范化地址加 `/v1/probe|execute|query|cancel`；URL 先校验原始 ASCII（最多 2048 字节；规范化后最多 2037），拒绝空白、控制符、反斜线、百分号、查询、片段、用户信息、空端口、空路径段和点段；小写 scheme 和主机、去默认端口和单一尾斜线，保留路径大小写。生产只接受 HTTPS 443，通过公开地址校验、连接 DNS 钉扎、原域名 TLS、无重定向和 10 秒硬时限出站。请求和成功业务应答 MUST 是无 BOM、NUL、重复键或未知字段的 UTF-8 JSON，分别限 32/64 KiB。

#### Scenario: 双向签名和业务去重
- **WHEN** Host 或参考服务收到报文
- **THEN** 按请求原始字节计算 `HMAC-SHA256(secret ASCII, ASCII(t + ".") || rawBytes)`，验证唯一的 `X-MoNexus-Signature: t=<秒>,v1=<小写 hex>` 和 ±300 秒窗口；验证 protocol、dir、op、providerId、完整规范化 aud、keyId、UUIDv4 requestId 和适用的 operationKey。远端按实例、keyId、requestId 原子消费 nonce 至 t+300 秒，业务去重和撤销墓碑按实例与 operationKey 跨 keyId 持久化。供应商须比较 SKU、规范化答案和有序交付字段。同键异合同返回 409，先取消的墓碑仍阻止执行。

#### Scenario: 业务结果与失败
- **WHEN** 接收执行、查询或取消结果
- **THEN** 200 仅映射已验证的严格联合，202 仅映射已验证的 processing，其余状态、截断、网络、签名或 schema 失败均映射脱敏的 unknown；not_found 只允许 query；成功交付必须匹配冻结模板且禁止 expiresAt；只有已验证 failed_without_effect 或 cancelled_before_effect 可据远端结果退款。probe 只接受 200 且 supportsCancel 与草稿一致。传输状态、签名与时间窗、关联字段及内容校验使用各自的脱敏诊断码，失败探测在审计记录该诊断码。

### Requirement: 通用工作进程和定向裁决

Host SHALL 在 worker/all 角色运行单一轮询器，api 角色不进行业务外呼。任务在 Order → Job 锁序下认领和用租约令牌写回；execute 受最大次数约束，首次验证 processing 后写入 remoteAcceptedAt，从此仅 query/cancel。重试始终使用冻结修订，不读取当前接单开关，本地修订损坏记 CONFIG_UNAVAILABLE 并延迟，仅本地未开始外呼的情况可免计执行次数。远端诊断码不改变既有派发事实。已受理任务查询结果未知、找不到，或受理满 30 分钟仍在处理中，进入 needs_reconcile，继续按五分钟间隔核对。停机停止认领并等待在途任务写回。

#### Scenario: 最后一次执行收到受理
- **WHEN** 待处理任务的最后一次 execute 首次收到已验证的 processing，且买家尚未申请取消
- **THEN** 保持 pending，按 retryAfterMs（如有）调度首次 query。之后的 processing 在受理窗口内仍保持 pending，人工交付守卫继续拒绝补录。

#### Scenario: 独立收敛与迟到成功
- **WHEN** 实例暂停、凭据轮换、订单取消或供应商迟到返回成功
- **THEN** 已受理任务使用原修订且不阻塞其他实例；按持久化订单和 Job 归属定向裁决，商家 ProvisionTask 独立评估；Faka 全局用户权益订阅保留；已退款/关闭时保存成功证据并告警人工撤销，避免二次交付或扣款。

### Requirement: 结账条款与公开可售性

HTTP Offer SHALL 仅用于平台自营 subscription@1，创建须显式声明最多 6 个外发键；键均属于活动修订白名单和 Product.purchaseForm。只有 HTTP checkoutVersion 包含该数组。购买与续费 MUST 包含幂等键、价格、结账摘要、购买表单与 HTTP 修订预期值；先重放已完成命令。幂等键缺失返回 400，报价或修订过期在密码二次验证前返回 409。共享实例锁下重新核对后，只冻结买家实际提交、已清洗且声明外发的字段，拒绝额外扩展输入。预览返回供应商名称、修订及按购买表单顺序排列的外发字段。

#### Scenario: 白名单收紧和缓存异常
- **WHEN** 发布更窄白名单，或暂停某个供应商，即使主动失效未能送达 Redis
- **THEN** 保留绑定及历史任务，收紧发布返回失配 Offer 标识，商品发布拒绝失配，预览标为不可购买，旧下单/续费返 CHECKOUT_CHANGED，公开套餐标为 unavailable。列表和详情缓存通过原有 live SQL 校验内容版本与 HTTP 实例状态并回源变化商品，其他可售规格继续销售。

### Requirement: 管理权限、审计与人工交付

后台管理 SHALL 提供实例列表、详情、草稿、轮换、探测、发布、接单开关、修订历史及重新封装，要求 MFA 和 settings.manage；写命令使用 AdminCommandReceipt 幂等与审计，探测每管理员 10 分钟最多 5 次；响应不得公开凭据、签名或原始远端响应。商品选择器要求 MFA 和 catalog.write，对路径大小写变体也适用，仅列出可绑定配置。通用未完成任务 SHALL 参与运营队列与商品保护。

#### Scenario: 人工核对补录交付
- **WHEN** 具备 MFA 和 orders.resolve 的管理员带幂等键，提交证据和匹配冻结模板的正文，Order 尚待交付且无 DeliveryRecord，唯一执行方是无有效租约的 needs_reconcile 通用 Job
- **THEN** 在收据 → Order → Job 顺序下原子推进 Job、交付、扣除冻结积分并审计；正文只进 DeliveryRecord，收据只记录脱敏结果。重复命令重放 delivered，失败整体回滚，详情动作与提交共用守卫。

### Requirement: 参考实现与界面交付

Milestone 1 SHALL 提供独立供应商 OpenAPI、Python 3 标准库参考服务、SQLite 持久去重和故障注入，以及 Python、Go、Node 双向签名片段和黄金向量。

#### Scenario: 后续买家和运营界面
- **WHEN** Milestone 1 通过独立审查并进入 Milestone 2
- **THEN** 运营可管理供应商、配置商品外发字段及按冻结模板补录交付；买家可在购买与续费前查看外发字段，关键跨端旅程有浏览器验证。
