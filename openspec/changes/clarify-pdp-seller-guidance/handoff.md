# Handoff: clarify-pdp-seller-guidance

- Spec / 契约: `openspec/changes/clarify-pdp-seller-guidance/`（proposal、design、specs/pdp-seller-guidance/spec、tasks）
- 原实施记录如下。PR 与二轮验证见文末。
- 写入负责人：商品详情实现者，2026-12-17；交接后停止写入，待只读复核。
- 分支 / 隔离工作区：`fix/pdp-seller-details` / `monexus-seller-impl`（独立副本）
- Base：`develop@644a9ea60af3741355e8441433df95d5d4c91da2`。代码版本 `a5ee6ffa73d62340b45850c83a1074db24d176f6`，工作区干净；后续提交仅更新本交接与任务勾选。
- 隔离资源：Node 22.23.1 / npm 10.9.8；仅本机 Vite 隔离服务与合成数据，API 由前端测试拦截。最终验证端口 55326、55331、55560、55562。无真实账户登入、库、容器、线上接口或真实工单/支付操作。

## 已完成（附证据）

1. `4944843` 提取交付和售卖方判定。人工服务、自动开通、外部开通、自动发货、未知/冲突分开；库存状态不参与交付判断。
2. `f660721` 三端共享标题下的售卖方行、独立的店铺与商品口碑、售后指引。移除悬停依赖、假邮箱与固定服务时间；游客经既有登录守卫，已登录也不等于已购买。保留真实合作标识、商家 FAQ、自动开通数据披露和平台争议说明。
3. `a5ee6ff` 按同一签名列表中的连续边界切分推荐，保留顺序和追踪事件。补 WebKit 临界宽度的弹窗解锁焦点回归用例；避免在旧布局即将卸载的元素上恢复焦点。

## 待完成

- 独立审查固定版本；若要发 PR，需 Owner 另行授权。未推送、未发布。

## 已批准的设计决策

- Owner 2026-12-17 要求完整落实商家信息及此前指出的问题，边界记录在同目录 proposal.md 与 design.md §Decisions 1–4。保留真实登录和工单入口，不新增在线客服、售前私聊、评价维度、接口或权限；不变更结算、推荐策略、工作流或部署。

## 风险与阻断

- 缺失或矛盾的公开卖家信息不显示进店，不将未知归为自营；未知口碑省略，明确零条才写暂无评价。推荐分类、归属、同店标记或顺序证据不足时回到“相关推荐”；不二次请求或补位。展示位置改变可能改变真实可见率。
- WebKit 768/1024 CSS px 在有非覆盖式滚动条时，弹窗开关会改变媒体查询命中。首次矩阵两处移焦失败（36/38）；修正后两处专项与完整矩阵均通过。旋转、软键盘与系统字号仍需真机体验。
- 发生展示回归优先单独撤回对应提交，注意保留已验证的交付文案与焦点修正；无需数据库回滚。

## 验证记录

下表除特别标注外均对代码版本 `a5ee6ff`，包括提交前内容相同的源码；未修改构建配置、断言等待上限或 CI。

| 实际命令 / 范围 | 结果（退出码） |
| --- | --- |
| `openspec validate clarify-pdp-seller-guidance --strict`、`git diff --check 644a9ea..HEAD` | 通过（各 0） |
| `npm test -- src/components/catalog/productDetail/productDetailContent.test.ts` | 首轮新用例 16 失败、2 通过（1），落实 `4944843` 时 18/18（0） |
| `npm test -- src/pages/ProductDetailPage.recommendations.test.tsx src/hooks/useRecommendationTracking.test.tsx --maxWorkers=2` | 分组实现前 12 失败、25 通过（1）；完成分组并限定标题查询后 37/37（0） |
| `npm test -- src/components/catalog src/pages/ProductDetailPage src/hooks/useRecommendationTracking.test.tsx --maxWorkers=2` | 39 个文件，370/370（0） |
| `npm run build`、`npm run lint`、`npm run check:architecture` | 通过（各 0）。Vite 有 >500 kB 分块提示，ESLint 0 错误、63 警告 |
| `npm test -- --maxWorkers=4` | 与浏览器并行时 2600/2602（1），两条等待断言见下；浏览器回归结束后，保持相同参数重新执行，300 个文件、2602/2602 通过（0） |
| `npm test -- src/pages/AdminPage.products.test.tsx src/components/OrderDetailModal.test.tsx --maxWorkers=1` | 38/38（0），未变更测试或对应业务代码。上次并行运行分别未等到 Gold Plan 和 createOrder 第一次调用 |
| `playwright test --config "$ARTIFACTS/playwright.final.cjs" --grep 'gallery\|video\|narrow viewport\|breakpoints\|centered order help dialog\|scrollbar unlock\|lightbox'` | Chromium 16、WebKit 4，20/20（0）；图库、无障碍、切换断点、Toast、Esc 与 FAQ 落点 |
| `playwright test --config "$ARTIFACTS/playwright.return.cjs" --grep 'URL target\|uses the same recharge\|767px uses the island\|own-review rejection\|scrolled review feedback\|review dialog and nested'` | Chromium 8/8（0）；模拟充值返回原套餐、评价、收藏、结算预览和外部重置目标 |
| `QA_PORT=55560 RESULT=matrix-final node "$ARTIFACTS/matrix.mjs"`、`MODES=order-empty QA_PORT=55562 RESULT=order-empty node "$ARTIFACTS/empty.mjs"` | 38/38 + 2/2（各 0），范围如下 |

`$ARTIFACTS` 代表本地临时验收目录，配置与矩阵脚本不是生产依赖。仓库内可复跑的断点用例在 `e2e/mobile-island-quality.spec.ts`（scrollbar unlock、centered order help dialog）；画廊在 `e2e/product-gallery-interactions.spec.ts`；回跳和订单目标见 `e2e/mobile-island-audit-core.spec.ts`、`e2e/paid-reset-checkout.spec.ts`。临时配置只使用本地开发服务、受控接口和一个 worker，不启用仓库全量重置/播种。

- 浏览器矩阵：Chromium、WebKit × 320 / 390 / 767 / 768 / 1023 / 1024 / 1280 / 1440 CSS px × 普通 / 深色长文本与根字号 200%（32）。检查售卖方早于套餐、唯一进店、44px 点击区域、评分、切换交付、键盘及焦点、横向溢出、无新增订单预读和推荐重复请求。
- 390px 分别补两种引擎的原单新会话、已有会话、自营联系平台（6）及无单（2）。验证到已有路由或空态，不创建会话。另在 390px 验证访客登录、店铺不可用后返回、转屏时关闭弹窗。

## 未运行 / 无法验证

- 无 iPhone Safari / Android Chrome 真机；根字号 200% 不等于系统字体或浏览器所有缩放方式。未使用实际账户、真实生产可见集合、真实交易、数据库、后端全套或全链路工单。无 GitHub CI 结果。

## 下一步

独立审查以 `git diff 644a9ea..HEAD` 核对产品切换、登录/换号失效、外部开通、评价空态、跟踪与焦点。获授权后按 `docs/testing-policy.md` 在创建 PR 时带 `run-e2e`，核对对应 HEAD 的 CI OK 再由 Owner 决定。

## 2026-12-18 二轮接管

- Codex 单写 `fix/pdp-seller-details`。Owner 本轮授权修复并推送原 PR 分支。[#489](https://github.com/amo0114/MoNexus/pull/489) 实际基线 `644a9ea`，原 head `209e1dea`（含订阅 E2E 修正）的 CI OK 与两片主 E2E 成功。首轮 Muse 已审，修复后待 Muse 在新提交复核并重查 CI。
- 按 `docs/specs/product-detail-polish.plan.md` §1、`server/src/modules/legal/documents.ts` 退款政策及订单状态规则，补回平台 FAQ 的即时交付争议、退款与人工履约解冻说明。保留商家问答，外部及未知开通不追加这些承诺。平板章节导航和正文共用相同的 FAQ。澄清 merchant 显式 null 与字段缺失。服务端先截取至多六条再签名（`server/src/modules/products/service.ts`），维持原始六个位置，不从第七条补位。
- 验证基于 `209e1dea` 加本提交源改动，Node 22.22.0、npm 10.9.4。退款两项与平板导航一项分别在修复前失败（exit 1）。`npm test -- src/components/catalog src/pages/ProductDetailPage src/hooks/useRecommendationTracking.test.tsx --maxWorkers=2` 39 文件 372/372（exit 0）。`npm run build`、改动文件 ESLint、`git diff --check`、`openspec validate clarify-pdp-seller-guidance --strict`（2.1.0）均 exit 0。
- 复用移动端测试桩，独占本机 5192。`playwright test --config <临时双引擎配置> --grep 'centered order help dialog|scrollbar unlock'`（仅 mobile-island-quality.spec.ts，单 worker，Chromium 148 和 WebKit 26.4）6/6，exit 0。覆盖售后弹窗、FAQ 焦点及 768/1024px 解锁。未运行后端、真实订单、全量 E2E 或真机验收，本次仅改前端展示。
