# React Router 7 安全升级契约

- Owner 于 2026-12-01 在本任务交接中授权本地实施、隔离验证与提交。
- 在独立工作树从 `origin/develop` 升级根目录 react-router-dom，锁定 react-router 与 react-router-dom 7.18.7。保留 React 18、Vite 6 和现有 Node/npm，按 v6→v7 指南审核路由、导航与重要回跳。
- 允许修改根目录 npm 清单与锁文件、必要的路由适配及回归测试、本契约和交接。验收包含全量前端单测、lint、构建、移动 Chromium、架构和差异检查。可行时验证跨端核心旅程。
- 本轮限本地提交。禁止操作生产、master、CI 工作流及其他工作树，禁止推送或变更 PR。后续独立审查通过后，PR 由 Owner 授权并在创建时带 `run-e2e`。
