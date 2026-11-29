# Tasks

## 1. Milestone 1 · 后端和参考服务

- [x] 1.1 建档并通过固定版本 OpenSpec 严格校验。
- [x] 1.2 实现线缆、原始字节传输、双向签名及状态映射；交付 Python/SQLite、OpenAPI 和多语言向量。
- [x] 1.3 增量迁移与数据约束；验证完整和 core 迁移历史以及前缀预检。
- [x] 1.4 实现唯一通用工作引擎、冻结修订、接单后查询、定向裁决、状态订阅和运营队列。
- [x] 1.5 接入商品外发字段、购买与续费修订校验、公开可售与 Redis 命中复核。
- [x] 1.6 实现后台实例管理、商品选择器、人工交付和全站 OpenAPI 契约。
- [x] 1.7 用隔离 PG16/Redis 7 执行 `npm --prefix server test` 的新增与受影响集成测试，覆盖 Python 互通、双进程、Redis 故障、迁移、资金、拒绝、未知与重放。执行 `npm --prefix server run build`、`npm run check:architecture`、`npm run test:architecture`、`npm run check:migrations`、`git diff --check`、`npm --prefix server run package:fulfillment` 和独立 core 验收，在交接记录命令、SHA 与退出码。

## 2. Milestone 2 · 独立审查通过后

- [ ] 2.1 增加后台供应商管理和商品绑定 UI。
- [ ] 2.2 购买和续费弹窗披露供应商及所选外发字段，人工核对页按冻结模板支持补录。
- [ ] 2.3 执行 `npm run build`、`npm test`、`npm run check:architecture` 及关键浏览器旅程 `npm run e2e`。
