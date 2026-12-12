# 任务契约：商城筛选状态恢复、合作权益时效与预设封面工具修复

- 分支：`fix/storefront-filter-recovery-and-preset-covers`（基于 `develop@273148feb314b0d3a6ee40abd3ec7f9b8be8a001`）
- 方案来源：GPT-6.3 Astra 只读审查与执行方案（结合 `oracle-sg` 生产只读排查基线）

## 1. 背景与生产排查定性摘要

- 生产环境（`sha-0e21abe`，与 `develop@273148fe` 文件树一致）已运行新版前后端；`/api/products?pageSize=1&sellerScope=__probe__` 返回 `400 VALIDATION_ERROR`，确认 `sellerScope` 校验与透传生效。
- 生产数据库只读聚合统计确认：
  - 在售有效商品 13 件：平台自营 2 件（均 `members_only`，游客可见 0）、平台合作伙伴 0 件（`MerchantEntitlement` 整表 0 行）、其他商家 11 件（游客可见 1）。
  - 线上「平台自营 / 平台合作伙伴」筛选不出数据属生产可见性与合作权益配置所致，主查询 SQL 无需修改。
- 本任务聚焦独立发现的 2 项 P1 + 4 项 P2 代码缺陷修复与测试补齐。

## 2. 本轮范围

### 明确包含
1. **P1-1（`StorePage.tsx`）**：空页追加翻页失败（`items: []` + `hasMore: true` + `nextCursor` + 后续 5xx/网络异常）展示可重试 `ErrorState`（`store-empty-append-error`），不误报业务空态或登录引导；修复切换筛选时同帧预取携带旧游标的竞态及 `reloadKey` 绕过水合缓存保护；防御 `hasMore=true && nextCursor=null` 畸形分页。
2. **P1-2（`usePartnerEntitlementActive.ts`、`MerchantPartnerMark.tsx`、`StoreProductCard.tsx`、详情页商家组件、`StorePage.tsx`）**：
   - 分段定时（上限 `2_147_483_647ms`）+ `visibilitychange` / `pageshow` 唤醒，合作权益到期自动隐藏徽标、清理 tooltip Portal 与全局监听，卡片 `data-seller-tier` 同步切换。
   - `partner` / `merchant` 详情返回时不展示旧缓存商品，保留筛选与滚动恢复意图，丢弃旧游标实时重校验，失败时展示明确错误与重试入口。
   - 停留在 `partner` 范围时按最早到期时间触发单次页面级刷新，并对时钟偏差重复返回过期项做 fail-closed 防循环保护。
3. **P2-4（`StorePage.tsx`）**：游客带筛选条件为空时统一呈现防枚举空态（「登录查看」+「清除全部条件」）；工具栏「重置」仅重置工具栏条件并补齐无障碍标签，「清除全部条件」同步清空工具栏、搜索词、分类并仅移除 URL `category` 参数。
4. **P2-1（`scripts/export-product-presets.py` + `scripts/test_export_product_presets.py`）**：兼容 `3d-fresh` / `tech-blueprint` / `tech-dark` 三风格清单，保留 `14+14+4` 顺序与原始元数据，修复部分 `--dark-source` 继承逻辑，增加临时目录原子写入与全面路径/ID/风格校验。
5. **P2-2（`ProductDetailGallery.tsx`）**：深色主题统一解析主图、缩略图、桌面模糊背景、移动端视频缩略图与播放器 fallback 封面，不修改原始持久化图片数组。
6. **P2-3（`productPresets.ts`、`ProductImageUploader.tsx`）**：通过精确白名单 `isTrustedPresetCoverUrl()` 支持可信预设直接置顶为封面（保留规范静态 URL、不触发 `confirm`/1:1 裁剪/重传、不改 `imageKeys`），普通上传图与伪造路径保持 1:1 裁剪流程，并在裁剪/上传期间禁用置顶与删除。

### 明确排除
- 不修改后端 `sellerScope` SQL、Prisma schema、迁移或种子数据。
- 不调整合作权益授予规则、商品归属或游客公开审核机制。
- 不动态隐藏卖家范围按钮、不将 `sellerScope` 同步至页面 URL。
- 不修改已发布静态 WebP 资源、`src/data/productPresets.json`、CI、Docker 或依赖版本。
- 不在未经 Owner 明确授权下执行 push、创建/合并 PR 或部署。

## 3. 验收标准

- 所有 P1/P2 行为均具备对应 Vitest / Python `unittest` 自动化回归测试覆盖。
- `npm test`、`npm run build`、`npm run test:architecture`、`npm run check:architecture`、`npm run check:migrations`、`npm run lint`、Python `unittest` 与 `git diff --check` 全部退出码 `0`。
- `git diff --exit-code develop...HEAD -- server public/assets docs/assets src/data/productPresets.json .github/workflows` 退出码 `0`。
