## 1. 实施
- [ ] 后端迁移、分页、版本/隐私、Redis 原子准入、持久消费与清理。
- [ ] 移动与桌面个人中心入口、跨设备列表、单删/清空、会话切换与失败处理。
- [ ] OpenAPI、部署配置样例与运维指南。

## 2. 验证
- [ ] `openspec validate add-account-browsing-history --strict`。
- [ ] `npm --prefix server run db:generate`、`npm --prefix server run build`、隔离数据库 migrate deploy 与后端集成测试。
- [ ] 隔离 Redis/PG 验证重启、pending 重投、过载和删除竞态；小规模负载样本，非生产容量。
- [ ] `npm test`、`npm run build`、`npm run test:architecture`、`npm run check:architecture`、`npm run check:migrations`；一条新跨端 E2E 并以 Chrom(ium)/WebKit 验证。
- [ ] 草稿 PR 和 CI；合并前由 Owner 指定非实现者独立评审。
