# Handoff: chore-deps-frontend-test-security

- [任务契约](chore-deps-frontend-test-security.contract.md)记录 Owner 于 2026-12-02 授予的本地实施、验证与提交权限。写入负责人为 Codex，更新日期 2026-12-02。独立审查待执行。
- 分支 `chore/deps-frontend-test-security`，工作树 `/root/.t3/worktrees/MoNexus-new/t3-62dd3455-6a69a01d0aba0d52`。
- 基线 `origin/develop@4c9a177591758eb898253b9af2c5b90bc6a03ce4`，依赖与契约提交 `479b62b82976f7a97544717f0a1067847dab3d51`。验证使用此提交的依赖文件。

## 已完成

- 根目录 Vitest 和它直接锁定的七个 `@vitest/*` 包均从 `4.1.10` 升至 `4.1.12`，保留 Vitest 的 caret 声明。根目录及 Vitest、mocker 和 React 插件使用同一份 Vite `6.4.6`。
- npm 10 的 Vitest 原位更新在 Arborist 的 peer 集解析中报 `Cannot read properties of null (reading 'edgesOut')`。从 npm 官方版本元数据定向更新 Vitest 锁记录，保留现有 Vite 解析及 npm 锁文件的字段格式。将结果复制到隔离的临时目录后，npm 10 的普通 lock-only 安装生成逐字节相同的锁文件。
- `npm update ws` 将 ws 更新至 `8.23.1`，满足 `jsdom@26.1.0` 的 `^8.18.0`。ws 仍由 jsdom 间接引入。
- 对三个官方 tarball 计算 SHA-512 并与锁文件的 `integrity` 比对。三个包的归档内均无 `preinstall`、`install`、`postinstall` 或根 `binding.gyp`，对应锁记录均无 `hasInstallScript`。[Vitest 4.1.12 tarball](https://registry.npmjs.org/vitest/-/vitest-4.1.12.tgz)、[mocker 4.1.12 tarball](https://registry.npmjs.org/@vitest/mocker/-/mocker-4.1.12.tgz)、[ws 8.23.1 tarball](https://registry.npmjs.org/ws/-/ws-8.23.1.tgz)。

## 验证记录

使用 Node `22.23.1` 和 npm `10.9.8`。依赖生成命令在提交前执行，归档检查、干净安装及测试均使用与依赖提交一致的文件。

| 命令 | 退出码与结果 |
| --- | --- |
| `node -v && npm -v` | 0，Node 22.23.1 / npm 10.9.8 |
| `npm install --save-dev --package-lock-only --ignore-scripts --no-audit --no-fund 'vitest@^4.1.12'` | 1，Arborist `edgesOut` |
| `npm install --save-dev --save-prefix='^' --package-lock-only --ignore-scripts --no-audit --no-fund vitest@4.1.12 vite@6.4.6` | 1，同一 Arborist 错误 |
| `npm update ws --package-lock-only --ignore-scripts --no-audit --no-fund` | 0，仅更新 ws 锁记录 |
| `npm install --package-lock-only --ignore-scripts --no-audit --no-fund` | 在移除旧 Vitest 记录的临时副本和只声明 Vite/Vitest 的临时目录中均为 1，Arborist `edgesOut`。在定向更新锁记录后的临时副本中为 0，`cmp package-lock.json original-lock.json` 为 0 |
| `python3 /tmp/monexus-frontend-tarballs.qaEMGI.py` | 0，三个官方归档的 SHA-512、包名、版本和安装脚本检查通过 |
| `npm ci --no-audit --no-fund` | 0，安装 443 个包。既有 `whatwg-encoding@3.1.1` 发出弃用提示 |
| `npm ls vite vitest @vitest/mocker ws` | 0，依次解析为 6.4.6、4.1.12、4.1.12、8.23.1 |
| `npm audit` | 0，2026-12-02 根目录报告 0 漏洞 |
| `npm run lint` | 0，0 个错误、63 个警告，低于配置上限 65 |
| `npm run build` | 0，TypeScript 和 Vite 构建完成，Vite 提示部分 chunk 在代码最小化后超过 500 kB |
| `npm test` | 0，253 个文件、2043 项测试全部通过。jsdom 输出 XHR `AggregateError` 和浏览器 API 未实现提示，Vitest 汇总无失败 |
| `npm run test:architecture && npm run check:architecture` | 均为 0，架构测试 22 项通过，Compose 变量名覆盖、架构边界和 OpenAPI 引用检查通过 |
| `git diff --check`、`git diff --cached --check`、`git diff --check 4c9a177591758eb898253b9af2c5b90bc6a03ce4..479b62b82976f7a97544717f0a1067847dab3d51` | 均为 0 |

## 待完成

独立审查待执行。后端测试、E2E 和 GitHub CI 未运行，本次改动仅涉及本地前端测试依赖。
