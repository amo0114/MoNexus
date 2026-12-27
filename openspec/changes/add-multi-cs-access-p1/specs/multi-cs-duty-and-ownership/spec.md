# Capability: multi-cs-duty-and-ownership

## ADDED Requirements

### Requirement: PostgreSQL Duty Status with Tenure Key, Slot 4.5 Locking, Dual CAS, and 4-Phase Release
系统 MUST 通过 `MerchantCsDutyState`（主键 `(merchantId, userId)`，含 `staffId` 绑定 `MerchantStaff.id`，缺行或旧任职期残留行等价 `offline`）持久化值班状态，并返回 `dutyTenureKey`。全部认领/自动认领 MUST 持 `Slot 4.5 SH`。`releaseActiveClaims = true` MUST 要求 `canWrite`、`offline` 及必填 `expectedTenureKey` 与 `expectedVersion` 双重 CAS；每次成功写入均按 `(row?.version ?? 0) + 1` 推进并按 4 阶段单调批量释放。

#### Scenario: Absent-row re-hire and consecutive re-hires reject stale release requests via dual tenure and version CAS
- **GIVEN** 客服 A 无值班行时发出 `expectedTenureKey = m:1:staff:10, expectedVersion = 0` 的释放请求；客服 B 经 `#10 → #25 → #38` 连续旧版复聘且滞留 `#25` 的释放请求
- **WHEN** A 经旧版离任复聘为 `#25` 自动认领新工单 T2，以及 B 复聘为 `#38` 持有新会话 C3 后，上述滞留请求到达服务端
- **THEN** 两笔请求均 MUST 因 `expectedTenureKey` 不匹配返回 `409 STATE_CONFLICT` 且不释放 T2 与 C3；A 与 B 复聘后的有效值班态均 MUST 为 `offline`

### Requirement: Migration and Off-Duty Transitions Preserve Existing Claims Without Binding Prior-Tenure Closed Tickets
数据迁移以及成员切换为 `paused` 或 `offline`（`releaseActiveClaims = false`）时 MUST 保留既有 `claimedByUserId` 与 `assigneeUserId`，绝不剥夺已有认领或有效在职分派工单的合法处理权。迁移回填 `assigneeStaffId` MUST 覆盖有效非关闭存量工单，历史已关闭工单仅在无离任复聘冲突且有明确本任职期证据时建立锚点，否则保留 `assigneeUserId` 供审计并将 `assigneeStaffId` 保持 `NULL`。

#### Scenario: Pre-migration re-hired staff keeps active assignments without resurrecting prior-tenure closed tickets
- **GIVEN** 客服 A 在迁移前曾于任职记录 #10 负责已关闭工单 T1，离任后复聘为 #25 并持有当前打开工单 T2 与活跃认领售前 C1
- **WHEN** 执行 P1 迁移回填后，客服 A 在默认 `offline` 状态下访问 T1、回复 T2 与 C1，并尝试认领新售前 C2
- **THEN** T1 的 `assigneeStaffId` MUST 保持 `NULL` 且 A 访问 T1 返 `404`；T2 与 C1 回复 MUST 成功返回 `200`；认领新会话 C2 MUST 返回 `409 DUTY_STATUS_NOT_ACTIVE`

### Requirement: Pre-Sales Ownership, After-Sales Assignee Decoupling, and Resolve Public-Note Guard
售前公开回复、释放与关闭查接待归属（`claimedByUserId` 或店主）；强制接管仅店主可执行并写结构化审计。售后 MUST 解耦接待归属与业务负责人（`assigneeUserId`）：公开回复与释放查接待归属（他人活跃时负责人公开回复亦返 `409 ALREADY_CLAIMED`）；分派、解决与关闭结合业务负责人权限；`POST /resolve` 若携带非空公开 `note` 且他人正在活跃接待，MUST 返回 `409 ALREADY_CLAIMED`，禁止借解决接口隐式接管。

#### Scenario: After-sales assignee can resolve without public note but cannot bypass active receptionist with a public note
- **GIVEN** 售后工单 T1 已分派给客服 X，当前由客服 Y 处于 `human_active` 接待中，店铺处于严格模式
- **WHEN** 客服 X 先携带非空 `note` 调用 `POST /resolve`，随后不带 `note` 再次调用 `POST /resolve`
- **THEN** 携带非空 `note` 的请求 MUST 返回 `409 ALREADY_CLAIMED` 且不发送公开消息；不带 `note` 的解决请求 MUST 返回 `200` 并成功解决 T1

### Requirement: Dual Staff-Record Tenure Anchors Across Both Channels and Safe Redacted Action Responses
`resolved` 与 `closed` 均为接待终态，严禁普通客服认领已解决工单。售后业务负责人（`assigneeStaffId`）与双通道终态接待人（`lastHandledStaffId`）MUST 均绑定当前在职 `MerchantStaff.id`，确保离任与关闭并发或滚动发布旧版离任均无法在复聘后恢复旧任职期权限。任意商家写命令提交后若调用者失权，MUST 返回不含 `messages` 属性的 `accessState = 'redacted_after_action'` 响应。

#### Scenario: Mixed-version legacy revocation or concurrent close cannot resurrect prior-tenure access upon re-hire
- **GIVEN** 在职客服 A（`MerchantStaff#10`）在 P1 关闭售前 C1 与售后 T1（保留 `lastHandledStaffId = 10` 与 `assigneeStaffId = 10`），随后由旧版离任路径或并发买家关闭场景完成离任并重新加入本店获得 `MerchantStaff#25`
- **WHEN** 复聘后的客服 A 在严格模式下访问 C1、T1 详情、附件或历史通知
- **THEN** C1 与 T1 的详情与附件请求均 MUST 返回 `404`，历史通知 MUST 对复聘后的 A 不可见，且历史审计字段 `assigneeUserId = A` 仍对店主与平台完整保留
