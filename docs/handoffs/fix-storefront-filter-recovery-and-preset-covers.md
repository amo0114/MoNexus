# 商城筛选状态恢复、合作权益时效与预设封面工具修复交接

- 分支：`fix/storefront-filter-recovery-and-preset-covers`（基于 `develop@273148feb314b0d3a6ee40abd3ec7f9b8be8a001`）
- 契约文档：[`fix-storefront-filter-recovery-and-preset-covers.contract.md`](./fix-storefront-filter-recovery-and-preset-covers.contract.md)
- 实施依据：GPT-6.3 Astra 审查与执行方案（结合 `oracle-sg` 生产只读排查基线）

## 1. 提交清单

| 顺序 | SHA | Conventional Commit | 覆盖项 |
|---|---|---|---|
| 1 | `0e3cb311` | `fix(storefront): recover failed pagination on empty filtered pages` | **P1-1**：空页追加失败可重试 `ErrorState`、畸形分页保护、切换筛选同帧旧游标竞态（`cursorQueryKeyRef`）与手动重载绕过水合守卫（`lastReloadKeyRef`） |
| 2 | `6c48f10e` | `fix(storefront): expire partner marks and revalidate seller scopes safely` | **P1-2a/b/c**：`usePartnerEntitlementActive` 分段定时 + `visibilitychange`/`pageshow` 唤醒、tooltip Portal/监听释放、卡片与详情同步响应、详情返回 `partner`/`merchant` 实时安全重校验、`partner` 页面级单次到期刷新与时钟偏差防循环 |
| 3 | `6587ea57` | `fix(storefront): clarify guest empty states and filter reset actions` | **P2-4**：游客筛选防枚举统一空态（登录查看 + 清除全部条件）、工具栏「重置」与「清除全部条件」语义分离、仅清理 URL `category` 参数 |
| 4 | `8c147f20` | `fix(covers): preserve preset styles and themed cover references` | **P2-1 / P2-2 / P2-3**：`export-product-presets.py` 三风格兼容与部分暗色继承 + 原子写入、`ProductDetailGallery` 明暗预设 URL 统一、`isTrustedPresetCoverUrl` 精确白名单免裁剪置顶 |
| 5 | `53b78dd4` | `fix(storefront,covers): address independent review findings (2 P1 + 5 P2)` | 第一轮复审闭环（P1-01/02、P2-01..05） |
| 6 | `17c5d0c7` | `fix(storefront,covers): close round-2 review races and lock exporter commit` | 第二轮复查闭环：`subscribeExpiry` 去除入口 TOCTOU 早返、深页滚动恢复在可重试 `appendError` 下保留目标并用可控 rAF 队列覆盖 ≥20 帧、导出器先读旧来源再建暂存目录 |
| 7 | `519560a8` | `fix(covers,storefront): lock presets directory fd directly and cover subscribeExpiry boundary` | 终审闭环：`export_lock` 改用 `os.open(asset_root, os.O_RDONLY)` 直接对目录 fd 执行 `fcntl.flock(LOCK_EX)`（彻底脱离 `TMPDIR` 且零锁文件残留）并补真实双进程不同 `TMPDIR` 并发测试；直接测试 `subscribeExpiry(1000, onExpire)` 在 `now === 1000` 触发一次且零定时器/监听 |

## 2. 实际验证记录（最新代码提交：`519560a8`，Node `v22.23.1` / npm `10.9.8` / Python `3.10.12` / Pillow `12.3.0`）

| 命令 | 退出码 | 结果摘要 |
|---|---:|---|
| `npm run check:runtime` | 0 | 运行时版本校验通过 |
| `npx vitest run src/hooks/usePartnerEntitlementActive.test.tsx --reporter=verbose`（验证于 `519560a8`） | 0 | **8/8 用例通过**（含 `subscribeExpiry(1000)` 边界直接测试） |
| `npx vitest run src/hooks/usePartnerEntitlementActive.test.tsx src/components/merchandising/MerchantPartnerMark.test.tsx src/components/store/StoreProductCard.test.tsx src/pages/StorePage --maxWorkers=2`（验证于 `17c5d0c7`） | 0 | **9/9 文件通过，95/95 用例通过** |
| `npm test -- --maxWorkers=4 --reporter=dot`（验证于 `8c147f20`） | 0 | **287 passed (287 files) / 2364 passed (2364 tests)**，90.69s |
| `npm run build` / `test:architecture` / `check:architecture` / `check:migrations` / `npm run lint`（验证于 `17c5d0c7`） | 0 | 全部通过，0 lint errors |
| `python3 -B -m unittest discover -s scripts -p 'test_export_product_presets.py' -v`（验证于 `519560a8`） | 0 | **14 tests OK**（含真实双进程不同 `TMPDIR` 并发导出测试） |
| `git diff --check develop...HEAD` & 边界守卫 | 0 | 确认未改动后端、静态素材、资产清单与 CI |

## 3. 未执行检查与原因

- **后端 REAL-PG 集成测试 / 浏览器 E2E / 远端 CI**：本轮完全不涉及后端与数据库迁移改动（`server/` 零变更），本地未配置可丢弃 `TEST_DATABASE_URL`，待后续按需推送创建 PR 后由 GitHub Actions `CI OK` 执行最终门禁。
- **A3 登录态生产浏览器验收**：遵守 `AGENTS.md` 第 4 节不触碰生产 `.env*` / Token / Cookie，已完成生产数据库精确基线核对（登录态预期 `all=13 / platform=2 / partner=0 / merchant=11`；`platform+inStock=2`、`platform+instant=0`），待 Owner 在已登录浏览器 Network 面板 30 秒核对。
- **独立复审**：本分支已完成本地提交与自测，尚未在最新固定 SHA 上执行独立复审，且未执行未经授权的 `git push` 或创建 PR。
