# Handoff: maturity-audit-followthrough

## Scope and owner decisions

- Base develop@fd7e8a35ec4ab798d6cc819043b953eb71b52ddf；对照 master@b072b84c197e3677bbb9d2e6fc187fcbccda4e8e 源码树相同。#481/#484 各自留在原草稿，不引入、不改动；#482 已在基线，最近浏览保持原部署默认关闭。
- Owner 指示把其余可实施的整改收在一份 PR。禁止合并、部署、生产访问、真实付款、拆除线上门禁及自行为身份切换/资金/备份签发新的业务政策。
- 实现单一写手；独立代码审查待安排，不代签。完整范围、刻意不做内容、23 项证据映射在 design 与 audit-matrix。
- 回滚看迁移是否已发生，故障原因无法判定时保留审批、既有版本证据及业务状态，不能自动回滚数据。新表只保存本人短期导航意图；不改账本，已有订单继续可查询。生产发布 workflow、Compose 与开关值未改。

## Additional owner-approved decisions (implementation in progress)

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
- 仓库 CI 将执行正式的 Docker 隔离恢复、真实 Redis+PostgreSQL 和全量门禁，以 PR 检查页为准。没有跑生产冒烟、真实支付 App、真实用户样本、线上告警或私有对象备份恢复。
