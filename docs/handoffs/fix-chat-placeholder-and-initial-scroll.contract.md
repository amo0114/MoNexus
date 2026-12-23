# Task Contract: `fix-chat-placeholder-and-initial-scroll`

- **来源与批准**：Owner 真机验收指令（2026-12-23 20:16 / 20:17 / 20:36 CST，生产 `sha-2b78e8e` 实测反馈），授权作为独立小 PR 先行修复，经独立审查（Astra）至 `APPROVE` 后开 PR 回 `develop` 并停点等 Owner 批准合入。
- **目标**：
  1. 修复移动端售前底部输入框 placeholder 折成两行且第二行被垂直裁切的问题，使空草稿态在 `320–390px` 与大字号缩放下均保持单行（缩短文案并保留 `仅支持纯文本` 提示，配单行省略号兜底），输入多行文本时恢复正常折行与自动增高；同步核查全站售后/商家/管理端/申诉输入框。
  2. 修复点进客服聊天页时初始停留在顶部旧消息处的问题：进入会话同步（首帧绘制前）直接定位到最新消息底部且无先顶后底闪跳；历史/新消息、商品卡/图片/公告栏高度变化不把定位顶偏；软键盘开合保持最新消息可见；任意主动上滑（含 8/16/36px 小幅上滑及异步 `scroll` 尚未送达时的容器切换）立即让权绝不拉回底部；同步覆盖售后工单、商家售前/售后抽屉、管理端工单抽屉与申诉页，并确保最新消息处于外层真实可视区内且内层滚到底可向外层传递滚动。
- **允许修改路径**：
  - `src/hooks/useChatBottomAnchor.ts`、`src/hooks/useChatBottomAnchor.test.tsx`
  - `src/components/preSales/PreSalesChatPanel.tsx`、`src/components/preSales/PreSalesAndBuyerSync.test.tsx`
  - `src/pages/SupportTicketPage.tsx`、`src/pages/SupportTicketPage.test.tsx`
  - `src/components/merchant/MerchantPreSalesSheet.tsx`、`src/pages/MerchantSupportPage.tsx`、`src/components/admin/AdminSupportPanel.tsx`、`src/pages/BanAppealPage.tsx`
  - `e2e/paid-customer-service.spec.ts`
  - `docs/handoffs/fix-chat-placeholder-and-initial-scroll.contract.md`、`docs/handoffs/fix-chat-placeholder-and-initial-scroll.md`
- **禁止修改路径**：后端 `server/`、数据库迁移、CI/Docker 配置、全局 `formatTime`、已读回执与 IM 消息列表改造（属后续独立 PR）。
- **非目标**：不改变 `R3a` AI 告知 2D 门禁、`R3b` 幂等核对链、`R4` `/read` 2D 与粘性遮挡门禁、`P0-15` 账号隔离及全局消息时间格式。
- **验收条件**：
  1. 移动端 `320/360/375/390px` 及 `22px` 大字号下售前输入框空态单行、无半行垂直裁切、`text-overflow: ellipsis` 在 `textarea` 与 `::placeholder` 均生效；输入多行恢复折行增高，清空恢复单行定高。
  2. 售前聊天、售后工单及商家售前抽屉进入会话首帧即定位最新消息底部（零闪跳），末条消息真实位于外层视口/抽屉裁剪区与 `visualViewport` 内；内容增高与键盘开合保底；`8/16/36px` 主动上滑及未派发 `scroll` 时的容器切换均不拉回底部；抽屉内层滚底后向下滚轮/滑动可顺畅传递到外层到达回复框。
  3. 全量前端单测、构建、Lint（改动文件 0 warning）、架构/迁移检查及真实 Chromium 回归全绿，R3-02 粘性遮挡前提在浏览器中独立生效。
- **授权边界**：仅允许推送分支与创建目标为 `develop`（带 `run-e2e` 标签）的 PR 并核对 CI；合入 `develop`、发版、操作 `master` 与部署均须 Owner 另行明确批准。
