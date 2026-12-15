# 任务契约：移动端结算双余额说明

- 2026-12-15，Owner 确认继续移动端评审中的结算展示修正。仅授权独立分支 `fix/mobile-checkout-balances` 验证、提交、推送和 PR 至 `develop`，不合并、不发版、不接生产或真实支付。
- 基线为 `develop@0611a8ed4e093cc97e1c3fc266001af9d7787c0d`。这是修复既有双桶展示，不新增支付能力。依据：`docs/handoffs/feat-checkin-points-bucket.contract.md` §1、`docs/handoffs/fix-mobile-checkout-route-state-safety.contract.md`、`docs/specs/product-model-and-checkout.md` 结算预览及 `server/src/modules/checkout/service.ts` 的报价字段。
- 范围：`src/pages/ProductDetailPage.tsx`、`src/components/catalog/ProductDetailMobile.tsx`、移动购买条/套餐抽屉/摘要及关联 CSS、`src/components/PurchaseModal.tsx`、对应单测和本任务交接。禁止改服务端、API、积分算法、购买状态机、支付与充值行为、桌面详情设计、依赖或部署配置。

## 验收

1. 购买条与选套餐共用当前预估；沿用已有整数拆分，注明纽粒实际可抵、需多少通用积分以及通用积分缺口。不能在移动端写死 20%，不把预估当最终报价，不能误导访客或恢复中的买家。
2. 结算弹窗仅使用服务端报价；不足时不显示任何付款/冻结后余额，按报价标明缺口，关闭抵扣后能重选；足够时分列两项余额。保留冻结语义和旧版单桶响应。
3. 测开关、临界、受余额及抵扣比例限制、切套餐与回跳、变价/未知/重试；验证移动窄屏。保留拒绝、重放、授权和防重复确认，关键旅程 PR 启用 run-e2e 并等待 CI OK。
