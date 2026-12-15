## Context

Owner 于 2026-12-15 批准继续移动端评审中的本项改造。基线 `0611a8ed4e093cc97e1c3fc266001af9d7787c0d`，仅授权独立分支 `feat/mobile-store-quick-filters` 的实现、测试、推送及 PR 至 develop，不合并、不部署、不接生产或真实交易。

## Goals / Non-Goals

仅在手机上调整已有筛选入口。沿用当前搜索、分类、封面、双列商品、排序、登录态、空态、列表恢复与服务端参数。 `src/pages/StorePage.tsx`、`src/components/store/` 内快捷筛选与排序展示、相关单测及本变更文档。禁止修改桌面视觉、商品卡、服务端、筛选语义和推广规则。

## Decisions

复用 StorePage 的 `isMobile`、`effectiveListOptions`、筛选状态与重置函数；移动端复用现有 Dialog 与排序菜单，不另建缓存，不做客户端商品过滤。已选数量只统计收起的非默认卖家范围、自动秒发；重置恢复整个工具栏默认值，不清搜索和分类。切换视口时只换表现层。按 `docs/handoffs/fix-storefront-filter-recovery-and-preset-covers.contract.md` 保留实时权益校验及访客隔离，`docs/handoffs/feat-mobile-store-gallery-polish-wave3b.contract.md` 中旧横滑形式仅在本次批准的手机快捷入口范围内替换。

## Risks / Trade-offs

核对触屏可达性、窄屏溢出、身份切换与返回路径。只重排既有页面入口，不改变写路径、状态机、锁、幂等、失败恢复、交易回滚或资源权限。出现回归时独立撤回本变更即可，不依赖数据库操作。
