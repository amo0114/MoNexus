## 1. 现状与行为

- [x] 1.1 对照既有组件、测试和路由，固定范围。
- [x] 1.2 先用组件测试复现旧行为，再完成快捷入口及无障碍状态。

## 2. 验证

- [x] 2.1 运行 `npm test -- src/components/BottomTabBar.test.tsx src/App.navigation.test.tsx`。
- [x] 2.2 运行 `npm run build`、`npm run lint` 以及 `openspec validate mobile-buyer-order-tab --strict`。
- [x] 2.3 模拟手机触屏验证订单、积分、我的、抽屉排行、层叠避让与历史恢复；`npm run e2e:mobile-island` 覆盖移动端关键路径。
