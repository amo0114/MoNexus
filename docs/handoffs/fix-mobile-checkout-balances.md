# Handoff: fix-mobile-checkout-balances

- Spec：[本任务契约](./fix-mobile-checkout-balances.contract.md)；独立审查：见 PR 正文，复核结论 APPROVE。
- 负责人：移动端结算单写者，2026-12-15。分支 `fix/mobile-checkout-balances`；独立工作树 `mxpr-bal-1215`。
- 基线：`develop@0611a8ed4e093cc97e1c3fc266001af9d7787c0d`；回归用例 `e9c4382685179f1071a3db1944ad089e00560841`；初版 `884d289d86c55c7c96dbd26ab63288d1dbd49706`，最终代码 `db36298b735073029b351f0b0b4431d9b1c7517d`。Git 树与测试文件核对一致，仅交接另记。
- 隔离：Node 22.24.0 / npm 10.9.11，前端锁定依赖离线安装；模拟 API、无后端库或支付渠道。

## 完成与决策

- 详情的购买条与套餐抽屉使用同一个当前套餐分桶估算（标为预计），不另发报价、不改客户端计算或充值回跳。受实时余额及比例约束，不能把总余额当作可消费通用积分。访客、已售罄和订单恢复状态不误报。
- 弹窗只读最新服务端预览。上限与可用纽粒取较小值；不足时显示缺口，不再展示虚构的扣款 / 冻结后余额；足额时分列，兼容旧单桶响应。关闭抵扣后可再次勾选。结账重试、版本、拒绝、幂等、身份及交易逻辑不变。

## 验证

| 命令 | 结果（退出码） | revision |
|---|---|---|
| `npm test -- src/components/PurchaseModal.test.tsx src/pages/ProductDetailPage.readonly-audit.test.tsx --maxWorkers=2` | 1，5 例失败、22 例通过，复现错显余额与缺口问题 | e9c4382 |
| `npm test -- src/components/PurchaseModal.test.tsx src/pages/ProductDetailPage.readonly-audit.test.tsx src/components/catalog/ProductDetailPhase3.test.tsx src/lib/pointBuckets.test.ts src/pages/productDetail/checkoutIntent.test.ts src/pages/ProductDetailPage.test.tsx src/pages/ProductDetailPage.order-delivery-session.test.tsx src/styles/dockGlass.test.ts src/styles/mobileSheetMotion.test.ts src/pages/RechargePage.test.tsx --maxWorkers=2` | 0，150/150，含重新报价、临界、拒绝、未知和原凭证重试 | 884d289 |
| `npm run build`、`npm run lint`、`git diff --check` | 均 0；lint 为已有的 63 个警告 | 884d289 |
| `npm test -- src/components/catalog/ProductDetailPhase3.test.tsx -t 'zero deduction' --maxWorkers=2` | 1，新增 3 例全失败；额度为零、上限为零和整数取整为零此前没有标明预估 | 884d289 + 用例 |
| 上述 10 文件测试原命令 | 0，153/153，含新增 3 例 | db36298 |
| `npm run build`、`npm run lint`、`git diff --check` | 均 0；lint 有 63 个已有警告 | db36298 |

本地 Playwright 使用 Chromium 158 及 WebKit 26.5，对打包产物全量拦截接口：每个内核 14 组均通过。320/360/375/390/393/402/412/430 宽度，各核对当前套餐、抽屉与充值回跳；足额、临界、冻结 3 组反复切换核对报价；无抵扣 2 组、访客 1 组。未提交订单。

## 独立审查、风险与下一步

初版的零抵扣预估措辞为 P1；R1 将两处都标明预估，独立只读复核 `0611a8e..db36298` 关闭该项。复核者核对前后端字段和调用链、已跑用例和日志；其单独运行 Chromium 的尝试受只读限制。仅执行者跑了上述浏览器场景。交接单独提交，无额外产品改动。

未使用生产、真机或真实支付。未本地运行完整后端与主 E2E；PR 需 run-e2e、CI OK 及 Owner 决策，禁止自动合并或部署。
