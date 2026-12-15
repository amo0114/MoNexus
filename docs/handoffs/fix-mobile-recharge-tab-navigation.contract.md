# 任务契约：移动端充值遮挡与底栏导航

- 来源与授权（2026-12-15）：Owner 批准移动端评审第一项修复及移动回归，授权在独立 `fix/` 分支提交并向 `develop` 开 PR；不合并、不发布、不操作生产或真实交易。
- 基线：`develop@0611a8ed4e093cc97e1c3fc266001af9d7787c0d`。这是现有行为缺陷修复，不新增产品能力。依据 `docs/specs/mobile-ui-polish.md` §4、§6、V2-M3 及 `openspec/specs/web-fallback-and-recovery/spec.md` 的精确匹配、错误恢复约束。

## 范围与验收

1. 充值：在移动端将 `/recharge` 的悬浮底栏收回页面正常文档流，避让整个表单，同时保留可点击的导航。触屏直接点推荐金额中心，应填入对应金额，不跳出、不丢失回跳参数。覆盖短视口与上下安全区；无需真实下单。
2. 导航：未匹配目的地的页面不能把「首页」当成已到达；订单页点「我的」须进入 `/profile`。相同页面重复点击不应新增历史记录，离开已选路由时不残留高亮。商品详情让位给购买条、未知子路径的常规导航、其他角色入口及页内分段控件原有行为不变。
3. 仅允许修改 `src/components/{BottomTabBar,Layout}.tsx`、`src/components/ui/FluidSegmentedControl.tsx`、`src/utils/routeMatch.ts`、相关组件测试、`e2e/mobile-chrome.spec.ts` 和本任务的契约/交接。禁止改变商城首页设计、底栏入口顺序、桌面布局、后端、充值报价/交易/回跳逻辑、依赖和 CI。
4. 验证：先在修复前复现，再运行受影响的 Vitest、`npm run build` 与使用模拟 API 的 Playwright 移动套件。指针命中在浏览器验证，不用自动滚动后的点击替代。合并前需独立审查与 CI OK。
