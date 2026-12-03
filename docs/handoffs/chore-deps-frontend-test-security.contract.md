# 前端测试依赖安全更新契约

Owner 于 2026-12-02 通过本任务委派授权本地规划、实施、隔离验证和本地提交。基线为 `origin/develop@4c9a177591758eb898253b9af2c5b90bc6a03ce4`，工作分支为 `chore/deps-frontend-test-security`。

## 目标

- 将根目录 Vitest 从 `4.1.10` 升至 `4.1.12`，使 `@vitest/mocker` 同步解析到 `4.1.12`，覆盖 Dependabot #47、#48、#68 对应的 GHSA-82fw-gwwq-j7x9 和 GHSA-qxg6-89mg-rqv8。
- 保持根目录 Vite 解析为 `6.4.6`，保留与 Vitest 的兼容依赖树。
- 将 `jsdom@26.1.0` 的间接依赖 `ws` 从 `8.21.3` 升至 `8.23.1`，覆盖 GHSA-37g9-w4hg-h9qr，满足 jsdom 的 `^8.18.0` 范围。
- 下载上述 Vitest、mocker 和 ws 版本的官方 npm tarball，验证字节的 SHA-512 与根锁文件一致，检查包内 `preinstall`、`install` 和 `postinstall`。

## 范围与授权

- 可修改根目录 `package.json`、`package-lock.json` 以及本契约和对应 [交接文件](chore-deps-frontend-test-security.md)。后端依赖与源码、CI 工作流、Docker 和部署配置均在范围外。
- 在分配的工作树内操作。授权限于本地提交。推送、创建或修改 PR、合并、操作 `master`、读取 `.env*` 凭据均不在授权范围内。

## 验收

- 使用 Node 22 和 npm 10。`npm ci --no-audit --no-fund` 成功，`npm ls vite vitest @vitest/mocker ws` 验证上述精确解析版本和有效依赖树，根目录 `npm audit` 报告 0 漏洞。
- `npm run lint`、`npm run build`、`npm test`、`npm run test:architecture`、`npm run check:architecture` 和 `git diff --check` 通过，记录退出码及测试计数。
- 使用 Conventional Commits 提交允许范围内的文件，记录提交 SHA 和工作树路径，提交后工作树干净。
