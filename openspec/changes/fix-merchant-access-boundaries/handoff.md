# Handoff: fix-merchant-access-boundaries

- 任务契约：本 change proposal、design 与 specs。
- 授权：2026-12-16，Owner 接续 MoNexus 成熟度审查的优化请求；本次只做首个权限边界 PR，禁止合并、生产操作与资金变更。
- 独立审查：待固定 HEAD 后进行，实现者不自批。
- Base: develop@fd7e8a35ec4ab798d6cc819043b953eb71b52ddf。
- 写入负责人：该草稿 PR 的单一实现者，未交接。
- 当前：先按治理 §7、客服会话规格及旧前端合同定边界；未执行数据迁移或变更其它 PR。停用后是否能邀请/接受新增成员未获本次单独授权，保留现行行为。

本地阶段结果（本 change 的工作树）：

- RED：在干净基线把新合成账号测试加入临时 detached 工作树，隔离 PG 迁移成功后 5/5 按预期失败；未操作生产。
- GREEN：使用 Node 22.24.0 / npm 10.9.11。在一次性 PostgreSQL 16.16（timezone=UTC）迁移成功后，运行 merchant-access-boundaries.test.ts、support-merchant-conversations.test.ts、governance-v1.test.ts、merchant.test.ts，44/44。额外确认普通订单历史不为保持展示而读取经营汇总。
- 前端 Vitest 6 套（申请、状态、路由、移动导航、商家中心、邀请接受）81/81；Chromium Playwright 商家流程 320/390/1280 共 12/12。后者用合成账号/API 夹具，不外推为真机或线上结果。
- OpenSpec 2.1.0 strict、npm run test:architecture、npm run check:architecture、npm run check:migrations 和两端构建已在本地运行。以草稿 PR 的验证记录为准；不要签独立审查或代替 CI。
- 部署风险：无 schema、数据迁移、配置或依赖；前后端一起上线。需要回退时使用仓库既有整对镜像回滚流程。既有邀请 TTL、名额、收件方邮箱开关以及停用店铺可否继续扩招留在原策略，不作为本次改动。
