# Handoff: maturity-audit-followthrough

## Scope and owner decisions

- Base develop@fd7e8a35ec4ab798d6cc819043b953eb71b52ddf；对照 master@b072b84c197e3677bbb9d2e6fc187fcbccda4e8e 源码树相同。#481/#484 各自留在原草稿，不引入、不改动；#482 已在基线，最近浏览保持原部署默认关闭。
- Owner 指示把其余可实施的整改收在一份 PR。禁止合并、部署、生产访问、真实付款、拆除线上门禁及自行为身份切换/资金/备份签发新的业务政策。
- 实现单一写手；独立代码审查待安排，不代签。完整范围、刻意不做内容、23 项证据映射在 design 与 audit-matrix。
- 回滚看迁移是否已发生，故障原因无法判定时保留审批、既有版本证据及业务状态，不能自动回滚数据。新表只保存本人短期导航意图；不改账本，已有订单继续可查询。生产发布 workflow、Compose 与开关值未改。

## Additional owner-approved decisions

- A-03：停用期间不能发送或接受客服邀请；恢复后未使用的旧链接不复活，需重发。不改变在职员工及已有售后。
- A-06：管理员账号不再新增充值或签到奖励；原订单/回调/历史余额不动，仅独立沙箱积分的非实际支付验证保持；不改变存量财务。
- 另已明确批准只修改 `.github/workflows/ci.yml` 接入隔离队列和恢复演练，不改其他工作流。

## Implementation checkpoints

1. 充值台和结果页，原订单未知／弱网／待支付保留查单，恢复商品/套餐前再次做可见性校验；可选的 24 小时导航元数据使用新增表和既有周期任务租约。
2. 权限能力合同待核实时只保留明确安全的旧版读区；登录角色重新激活时刷新、临时失败不退出；后台高风险路由与现有权限一致。后台面板懒加载，不改管理能力发放。
3. 商品媒体独立可点击、可键盘操作，工单键盘横滚和表格按钮可访问，指定低对比度文字用主题 token。
4. 在隔离 CI 覆盖 PostgreSQL 数据与专用 Redis 7.2.12 重启可恢复性、新增安全的备份恢复演练和发布回退演算。公共 health 保留现有安全枚举，不返回数据库异常。没有改生产资源、发布审批和 Redis 部署。
5. 审查逐项回填。跨端宽度验证不是实机；支付只用本地 simulator/fixture，没有外部渠道。仓库 `CI OK` 与独立审查均不以本地绿替代。

## Verification captured for review

- 原单恢复 RED：固定旧行为下 8 个用例失败。前端全量 `npm test`：2519 passed；前、后端构建，公开 API schema、架构、迁移 guard、OpenSpec strict 与 Compose 静态合同通过。发布/恢复辅助脚本测试 5 passed；脚本语法检查通过。
- 本地预览：Chromium 15 个、WPE WebKit 7 个通过。合计覆盖 320/390/768/1280 CSS px 选定流程；原单转场、新标签/刷新、恢复商品/套餐、图库/独立触控及键盘。浏览器用合成数据，非真机。
- 独立 PostgreSQL 16.16（正常支付模拟与并发、授权/商品可见性）及 Redis 7.2.12 实际运行；Redis 非正常退出后，AOF 保留已有 Stream 和消费组未确认条目；带真实 Redis/PostgreSQL 的最近浏览 4 个用例、本地 readiness 6 个用例通过。
- 仓库 CI 将执行正式的 Docker 隔离恢复、真实 Redis+PostgreSQL 和全量门禁，以 PR 检查页为准。首轮 CI 已通过两项新增隔离门禁；随最终提交复跑，以最新 PR 检查页为准。没有跑生产冒烟、真实支付 App、真实用户样本、线上告警或私有对象备份恢复。
- A-03/A-06 第一轮针对性真实 DB 验收：5 个通过（原单真实 PostgreSQL 和支付模拟、既有客服继续服务、管理员沙箱隔离、web/bot 权益门禁）；相关前端三个套件 79 个通过。最终分支延续旧邀请恢复及结果页文案回归。

### 同一草稿补充验收

范围见本次追加的 OpenSpec 要求及 23 项矩阵补记。使用隔离库、模拟支付和真实浏览器内核，未使用真实支付 App、生产仓库数据/用户权限或生产恢复。候选 Prometheus 规则未挂载，没有增加外部通知对象。#481/#484 保持独立，不因单独 CI 变绿免除综合复验。

WebKit 曾在运行期插入两候选时先请求原图再请求小图。最终只在卡片初始化前计算一个 src；小图失败后再尝试一次原图，断点使用与正常布局相同的查询。靠近断点以实际 CSS 布局为准，不用 WebKit 容器设置的名义窗口宽度代替浏览器实际视口。

Owner 随后批准先拆高影响动作，不改变实授。用合成岗位正常访问执行 67 项后端路由/鉴权合同测试；前端验证兼容旧合同、在可选扩展无效时不提高权限。无数据库权限迁移；没有改变 #484。

## 2026-12-16 接管与修后自查

主线程单写，pr485-review-fix，审查见 docs/reviews/2026-12-16-pr485.md。5c20acac 加回归时三套定向测试共 7 项失败（退出 1）。de1b5c6e 修复原单刷新、查单失败及重试、过期旧链接、异常权限扩展、非封面上传。回跳无法确定原单时进入本人历史，拒绝浏览器存储时用订单 UUID 作为同用户 completion 操作的稳定幂等键。原单查询仍按归属，未改服务端实授或记账。预检与隔离恢复的环境须分离，已在 runbook 说明。

Node 22.23.1，隔离 PostgreSQL 16.15 monexus_test_r485，无网络。db:generate 和 db:migrate:deploy 退出 0。de1b5c6e 同代码树前端 124/124（jsdom 另有两条 XHR AggregateError 输出，无失败断言），后端 132/132，脚本 8/8。
- `npm --prefix server test -- recharge-user-api.test.ts recharge-concurrency.test.ts recharge-events-credit.test.ts checkin-streak.test.ts support-merchant-conversations.test.ts admin-managed-capabilities.test.ts managedCapabilities.test.ts routesPolicy.test.ts store-cover-preview.test.ts health-endpoints.test.ts isolated-store-probe.test.ts` → 0
- `npm test -- src/pages/RechargePage.test.tsx src/stores/adminCapabilityProjection.test.ts src/components/merchant/ProductImageUploader.test.tsx src/components/admin/PortableBackupPanel.test.tsx src/components/admin/AdminSettlementPanel.test.tsx src/components/admin/AdminConfigPanel.test.tsx src/pages/AdminPage.access.test.tsx src/pages/MerchantSupportPage.test.tsx src/components/checkin/CheckinCard.test.tsx src/components/ui/SafeImage.test.tsx` → 0
- `npm run build` → 0
- `node --test scripts/history-maintenance-plan.test.mjs scripts/release-rehearsal.test.mjs scripts/restore-check.test.mjs` → 0
- `npm run check:architecture && npm run check:migrations` → 0

未在本地重复全部 CI、真实 Redis、全量浏览器或生产验证。本轮只改前端及文档，后端构建留给 CI。git merge-tree 三参数只读对照提示和 #484 的 merchantMembers、App、MerchantSupportPage 及其测试，和 #481 的 SafeImage 需要协调。分支未合并，未验证组合行为。待独立复审。

## 集成 develop 上的 #484

Owner 本轮批准按 #484、#485、#481 顺序合入 develop，不涉及 master 或部署。#484 经独立会话复核 4f594c8b 的角色、会话与申请互斥，128 项前端测试通过，GitHub CI 21 项通过，合并为 39e08465ac2764074ac0f23f10f75297a292b3d3。

#485 从 1cf656af 同步该基线，集成代码 76480f50ca94597ba9eb8ca5b5bd241c4c110d91，单写工作树 pr485-review-fix。保留店主角色判定、停用与恢复时的邀请撤销、既有售后及员工退出。商家获焦可覆盖在途旧请求，其他刷新继续节流。治理停用会撤销旧会话，店主须重新登录才能使用保留的历史入口。独立核对发现三处旧运维说明将本地检查写成 staging 恢复，本次按已批准的隔离方案区分这两步。

集成回归使用 Node 22.23.1 和独立 PostgreSQL 16 容器 monexus_test_485_integration，db:generate、db:migrate:deploy 退出 0，已移除容器。新增店主角色失效场景修前返回 200，预期 409，定向测试退出 1。以下命令在 76480f50 同一代码树退出 0。

- `npm test -- src/App.navigation.test.tsx src/pages/MerchantSupportPage.test.tsx src/pages/MerchantSupportJoinPage.test.tsx src/pages/MerchantApplyPage.test.tsx src/pages/MerchantDashboardPage.test.tsx src/components/merchant/MerchantApplicationStatus.test.tsx src/components/BottomTabBar.test.tsx src/stores/adminCapabilityProjection.test.ts src/pages/AdminPage.access.test.tsx src/pages/RechargePage.test.tsx`，188/188。
- `npm --prefix server test -- merchant-access-boundaries.test.ts support-merchant-conversations.test.ts governance-v1.test.ts merchant.test.ts recharge-user-api.test.ts recharge-concurrency.test.ts recharge-events-credit.test.ts admin-managed-capabilities.test.ts routesPolicy.test.ts`，147/147。
- `npm run build`、`NODE_OPTIONS=--max-old-space-size=6144 npm --prefix server run build`。
- `npm run test:architecture && npm run check:architecture && npm run check:migrations`、`git diff --cached --check`。
- 运维说明更新后 `node --test scripts/restore-check.test.mjs scripts/release-rehearsal.test.mjs` 5/5，退出 0。

全量 CI 以推送后结果为准。未操作实际渠道、staging、生产或恢复数据。后续 #481 仍须单独同步并验证 SafeImage。
