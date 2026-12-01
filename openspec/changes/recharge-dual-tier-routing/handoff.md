# Handoff: recharge-dual-tier-routing

- Spec / 契约：[proposal.md](proposal.md)、[design.md](design.md)、[路由规格](specs/recharge-payment-routing/spec.md)、[tasks.md](tasks.md)、[Stripe 微信规格](../stripe-wechat-pay/specs/stripe-wechat-pay/spec.md)。
- 审查记录：待 Antigravity（Gemini）评审阶段 0。
- 写入负责人：GPT（Codex，`gpt-6.2-sol`）。更新日期 2026-12-01。
- 分支 / worktree：`feat/recharge-dual-tier-routing` / `/root/projects/worktrees/monexus-recharge-dual-tier`。
- Base：`origin/develop@e0f07d816a29a79b8f21fd0c29834a9ec67bf5c5`。阶段 0 审查快照为本文件的首次提交，使用 `git log -1 --format=%H --diff-filter=A -- openspec/changes/recharge-dual-tier-routing/handoff.md` 定位。校验针对该提交的规划产物。
- 隔离资源：仅使用上述 worktree。阶段 0 未分配测试库、端口或容器。实施前按 [工作流 §3](../../../docs/agent-workflow.md#3-worktree-与环境隔离) 另行登记。

## 已完成

- 依据 Owner 2026-12-01 的决定起草 V1 路由、开关 C、切换与测试契约。本提交包括四份新规划产物、OpenSpec scaffold 和本交接。
- 在仍开放的 `stripe-wechat-pay` change 中同步微信入口场景，保留渠道方式、最低额与商户版本绑定，以及历史付款确认和退款场景。两份 change 严格校验退出码均为 0。
- 对照 [充值规格](../../../docs/specs/recharge-payment-platform-v1.md) §5.2、§7.1、§8、§10、§12、[运行时配置 §2C](../../../docs/specs/runtime-settings-phase2.md#2c支付账号与配置版本)、[充值模块契约](../../../server/src/modules/recharge/README.md) 和 [管理模块契约](../../../server/src/modules/admin/README.md)，以基线代码及 [VMQFox 运维说明](../../../docs/operations/vmqfox-runbook.md) 复核。差异见下。

## 待完成

- Antigravity（Gemini）评审规格与交互，Owner 批准 OpenSpec。
- 批准后由当前 GPT 线程继续 [tasks.md](tasks.md) 的阶段 1–4，再交 Gemini 全新独立会话对固定 SHA 终审。

## 已批准的设计决策

- Owner 2026-12-01 确定同品牌满额重叠默认 VMQFox，可主动选择或安全切换至 Stripe。三主入口加更多选项，更新 Stripe 微信入口说明，V1 和开关 C 同批交付。见 [proposal.md](proposal.md#what-changes)。
- Owner 2026-12-01 确定方案 1A。GPT 全栈单写，Antigravity 负责阶段 0 规格与交互评审及后续独立终审。本轮授权限阶段 0 的本地提交，实施待 Owner 批准。

## 风险与阻断

- [报价请求 OpenAPI](../../../docs/superpowers/specs/monexus-api-openapi.json) 的 `POST /api/recharge/quotes` provider 枚举漏 `vmqfox`，而 [请求 schema](../../../server/src/modules/recharge/schema.ts) 已采用包含该值的渠道枚举。阶段 1 对齐契约。本轮保留存量文件。
- [运行时配置 §2C](../../../docs/specs/runtime-settings-phase2.md#2c支付账号与配置版本) 开头的「没有凭据版本」描述的是实施前状态。基线 [Prisma schema](../../../server/prisma/schema.prisma) 已有报价、订单、attempt、event 的版本引用。方案遵循同节的不可变版本、停收与历史处理约束。
- [充值规格 §8.5](../../../docs/specs/recharge-payment-platform-v1.md#85-取消过期与迟到支付) 对已有终态 attempt 要求查询确认，[现有建单](../../../server/src/modules/recharge/orderLifecycle.ts) 的确定创建失败分支会在远端支付引用为空时直接释放额度，并使用较宽的 HTTP 4xx 分类。阶段 0 草案要求有明确未创建远端付款的证据才走早期失败路径，已存在远端付款仍须确认不可支付终态。请 Antigravity 与 Owner 重点确认这个边界及 VMQFox 离线响应可提供的证据。缺少证据时按未知恢复。
- 重点评审维护提交与建单的事务顺序、Stripe 不支持已选品牌时的提示，以及来源／后继曾发生异常迟到支付时人工恢复的防重复校验。

## 验证记录

以下 `openspec` 使用 `OPENSPEC_TELEMETRY=0` 和固定版本 `2.1.0`，可执行文件为 `$HOME/.local/openspec-2.1.0/node_modules/.bin/openspec`。

| 命令 | 结果（退出码） | revision |
| --- | --- | --- |
| `openspec --version` | 0，输出 2.1.0 | 阶段 0 工具版本 |
| `openspec validate recharge-dual-tier-routing --strict` | 0 | 阶段 0 规格产物 |
| `openspec validate stripe-wechat-pay --strict` | 0 | 阶段 0 规格产物 |

## 未运行 / 无法验证

- 业务测试、构建、迁移、E2E、真实渠道和 CI 均未运行。当前授权范围只覆盖规划产物和严格格式校验。
- 规格审批与独立代码终审待对应阶段完成。

## 下一步

将本文件首次提交的 `base..head` 交 Antigravity 做只读阶段 0 规格与交互评审，评审后提交 Owner 批准。
