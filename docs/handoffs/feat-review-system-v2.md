# Handoff: feat-review-system-v2

- Spec / 契约: [`docs/handoffs/feat-review-system-v2.contract.md`](feat-review-system-v2.contract.md)
- 审查记录: 无（方案经 `gpt-6.2-astra (high, priority)` 两轮评审定稿）
- 写入负责人: `gpt-6.2-sol (high)`（后端实施中，2026-11-30）
- 分支 / worktree: `feat/review-system-v2` / `/root/projects/MoNexus-new`
- Base: `origin/develop@113e4fd06f7d5276438afa346f33b6e0c2231ea2`；已验证 revision: 待首提交后更新
- 隔离资源: 测试库 `monexus_test_reviews_v2`（本地 PostgreSQL，Node 22 位于 `/root/.nvm/versions/node/v22.23.1/bin`），Redis 测试关闭（`REDIS_ENABLED=false`）

## 已完成（附证据）
- 两轮架构与契约讨论（`gpt-6.2-astra` high + priority）收敛定稿，契约已写入 `docs/handoffs/feat-review-system-v2.contract.md`。
- 新建本地分支 `feat/review-system-v2` 与独立可丢弃测试库 `monexus_test_reviews_v2`。

## 待完成
- [ ] **后端完整实现（`gpt-6.2-sol` high）**：Prisma schema + 迁移 + 回填 + 共享库 `server/src/lib/reviews/` + 评价/订单/商家/商品/店铺/管理/通知/限流实现 + OpenAPI 补齐 + 完整后端集成/并发/权限/契约测试 + 构建与架构检查。
- [ ] **前端完整设计与实现（Antigravity / Gemini）**：买家评价弹窗/追评/匿名/标签/有用票/举报 + 商品详情评价汇总/筛选/排序（桌面/平板/移动）+ 订单页待评 Tab/卡片快捷操作/`?focusReview` + 商城好评排序 + 店铺口碑 + 商家评价管理页 `/merchant/reviews` + 后台评价治理面板与 `admin-navigation.json`/`adminAccess.ts` 同步 + 前端单测 + 构建与架构检查。
- [ ] 独立审查与收尾验证报告。

## 已批准的设计决策
- 见 [`docs/handoffs/feat-review-system-v2.contract.md`](feat-review-system-v2.contract.md) 第一至七节（2026-11-30 定稿）。

## 风险与阻断
- 无阻断；注意所有本地 Node/npm 命令需使用 Node 22（`PATH="/root/.nvm/versions/node/v22.23.1/bin:$PATH"`）。

## 验证记录
| 命令 | 结果（exit code） | revision |
|---|---|---|
| 待后端实施完成后填写 | — | — |

## 未运行 / 无法验证
- 尚未开始编码，迁移/构建/测试待实施后执行。

## 下一步
- `gpt-6.2-sol (high)` 依照 `docs/handoffs/feat-review-system-v2.contract.md` 实施完整后端并完成后端全量定向验证。
