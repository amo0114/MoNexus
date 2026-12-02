# 移动端结账与路由状态安全交接

- 契约 [Wave 1A](fix-mobile-checkout-route-state-safety.contract.md)
- 写入负责人 Codex（2026-12-02）。
- 分支 `fix/mobile-checkout-route-state-safety`，worktree `/root/.t3/worktrees/MoNexus-new/t3-fe162d7f-1c76178f102f797e`。
- 基线 `origin/develop@dae5cf4c94bd6e5b297155c3ba995fcc4c3dbb3e`。
- 已验证的实现提交 `273b2a3945d40d14030636089da74cf29ec3e2d6`。验证使用与该提交相同的前端源码和测试。
- 隔离资源为当前前端 worktree。验证未使用数据库、容器或监听端口。

## 实现和回归覆盖

- 商品兑换保持原订单参数及幂等键，按认证会话、商品、套餐和请求指纹归属。回归覆盖确定拒绝轮换、超时、503、处理中冲突、重放前置拒绝、关闭弹窗、卸载后返回、原单重放成功、会话变化及过期后显式放弃。
- 商品详情按路由与认证会话挂载。回归在 A → B 首次提交时检查骨架、旧商品内容、图库、购买按钮和结账弹窗，并验证同商品库存刷新不会再次请求评价。
- 积分流水按最新请求与认证会话归属。回归覆盖关闭重开后两种回包顺序、切换会话、错误提示和重试恢复。
- 充值请求仅在原组件和原会话有效时处理支付动作。回归覆盖卸载后的外部跳转、表单提交、内部导航和未知结果导航，以及切换会话后的外部跳转。
- 商家订单独立加载。回归验证统计仍在等待和统计失败后，订单列表保持可见。

## 实现决策

- 兑换恢复状态仅保留在当前应用实例内存，刷新页面会结束该实例。登录密码需要重新输入。存在待确认意图时，同商品的购买入口先进入恢复流程。
- 重放遭遇幂等记录检查之前可能返回的拒绝时，仍保留原凭证。安全重放受到服务端 24 小时记录窗口约束，凭证过期后可查看订单或核对后显式放弃。

## 验证记录

使用 Node `v22.23.1` 和 npm `10.9.8`。

| 命令 | 退出码 | 结果 |
|---|---:|---|
| `npm ci --no-audit --no-fund` | 0 | 安装 443 个包 |
| `npm test -- src/components/PurchaseModal src/components/PointsHistorySheet src/pages/ProductDetailPage src/pages/ProfilePage src/pages/RechargePage src/pages/MerchantDashboardPage` | 0 | 12 个文件，169 个测试通过 |
| `npm test` | 0 | 253 个文件，2,062 个测试通过 |
| `npm run lint` | 0 | 0 错误，63 条警告 |
| `npm run build` | 0 | TypeScript 和 Vite 构建通过，Vite 报告部分 chunk 超过 500 kB |
| `npm run test:architecture` | 0 | 22 个测试通过 |
| `npm run check:architecture` | 0 | 架构边界和 OpenAPI 引用检查通过 |
| `git diff --check` | 0 | 实现及交接均通过空白检查 |

## 待完成

- 独立审查基线至实现提交。尚未运行浏览器 E2E、后端集成或真实支付验证，本地工作范围为所列前端验证。
- 当前授权仅限本地提交，未推送或操作 PR。
