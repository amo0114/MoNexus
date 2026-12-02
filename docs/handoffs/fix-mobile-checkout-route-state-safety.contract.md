# 移动端结账与路由状态安全（Wave 1A）

- 批准来源为 Owner 确认的 MoNexus Mobile Frontend Optimization Plan，2026-12-02 由上游实施任务转达。
- 基线为 `origin/develop@dae5cf4c94bd6e5b297155c3ba995fcc4c3dbb3e`，实施分支为 `fix/mobile-checkout-route-state-safety`。
- 授权范围为本地计划、实现、隔离验证和本地提交。推送、PR、操作 `master`、部署及生产操作均未授权。

## 范围和验收

| 范围 | 验收 |
|---|---|
| `src/pages/productDetail/`、`src/components/PurchaseModal.tsx` | 未知结果的结账意图按认证会话、商品、套餐和请求指纹保存。关闭弹窗或离开路由后可查看订单、用原凭证重试，或核对订单后放弃。确定业务拒绝后轮换凭证，认证会话变化清除意图。保留现有价格、版本、协议和防双击确认。 |
| `src/pages/ProductDetailPage.tsx` | 商品 A 切换到 B 的首帧显示骨架并清除 A 的弹窗。同一商品的库存刷新不会再次请求评价。路由占位遵循 [web-route-loading](../../openspec/specs/web-route-loading/spec.md)。 |
| `src/pages/ProfilePage.tsx`、`src/components/PointsHistorySheet.tsx` | 关闭积分流水、切换会话或更新请求后，旧响应和清理回调均无权更新当前界面。失败显示错误及重试。 |
| `src/pages/recharge/RechargeCheckout.tsx` | 页面卸载或会话切换后，延迟返回的支付创建结果不能跳转或提交表单。保留当前页面上的支付恢复和幂等行为。 |
| `src/pages/MerchantDashboardPage.tsx` | 订单列表和统计独立加载，统计失败后订单仍可见。 |
| 对应前端回归测试和本任务交接 | 覆盖以上场景，并在 Node 22 / npm 10 下执行依赖安装、定向和全量前端测试、lint、构建、架构测试和检查、diff 检查。 |

非目标包含续费业务逻辑、支付渠道与服务端实现、部署和 Wave 1B。禁止修改 `server/`、`.github/`、Docker 或部署文件，以及 `AdminNav.tsx`、`00-tailwind-layers.css`、`MobileSkuSheet.tsx`、`mobile-bp-extra.css`、`BackToTop.tsx`、`mobile-sku.css`、`StorePage.tsx`、`FluidOrb.tsx`。
