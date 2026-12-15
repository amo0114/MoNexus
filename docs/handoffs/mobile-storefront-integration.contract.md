# 任务契约：移动端改动单一集成 PR

- 2026-12-15 Owner 追加要求将已完成的移动端 PR 汇总为一个可审查、可验证的 PR。目标 `develop@0611a8ed4e093cc97e1c3fc266001af9d7787c0d`；独立集成分支 `feat/mobile-storefront-integration`。原分支与 PR 保留，不改、不关，不合并至长期分支，不发布或部署。
- 输入与规格（保留已审查提交）：#475 `2bde9a8df0135c92ca2ef96252a430da934abbe1` 已在 #478 `10350996afef63261e69a24bf2c6cb8b57305851` 中，仅纳入一次，沿用 `docs/handoffs/fix-mobile-recharge-tab-navigation.contract.md` 与 `openspec/changes/mobile-buyer-order-tab/`；#476 `929ee3234a715212c2014e7eb4592779cb886c02` 沿用 `docs/handoffs/fix-mobile-checkout-balances.contract.md`；#477 `3a5fe11b803a01db79a6c0e7e3cbb799778269b6` 沿用 `openspec/changes/mobile-store-quick-filters/`；排行榜 `814326405889ad5bc7575a031c687f8b1859783f` 沿用 `docs/handoffs/fix-mobile-leaderboard-rank-anchor.contract.md`。
- 边界：只汇总上述差异、接合共享的 `e2e/mobile-chrome.spec.ts` 及本契约、同名交接。不得修改其他 PR、后端、积分/支付规则、桌面设计、基础设施或依赖。只用本地夹具，不做真实交易。
- 验收：证明 #475 是 #478 的祖先；其余源提交均可从组合分支追溯，产品代码与输入一致、无漏项或重复；验证手机充值与导航、订单与排行、积分和纽粒展示、首页筛选、默认动画吸底，以及受影响的桌面布局；执行构建、测试、差异检查、独立复核、PR CI，不自动合并。
