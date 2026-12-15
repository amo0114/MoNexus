## 1. 现状与行为

- [x] 1.1 对照既有组件、测试和路由，固定范围。
- [x] 1.2 先用组件测试复现旧行为，再完成快捷入口及无障碍状态。

## 2. 验证

- [x] 2.1 运行 `npm test -- src/pages/StorePage.test.tsx src/pages/StorePage.seller-scope.test.tsx`。
- [x] 2.2 运行 `npm run build`、`npm run lint` 以及 `openspec validate mobile-store-quick-filters --strict`。
- [x] 2.3 模拟手机触屏核对筛选排布、排序、筛选恢复、会员/访客以及桌面对照。
