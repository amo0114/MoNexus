# Handoff: chore-deps-nodemailer-10

- 契约见 [chore-deps-nodemailer-10.contract.md](chore-deps-nodemailer-10.contract.md)。Owner 于 2026-12-01 的本任务交接授予本地实施、验证与提交权限。
- 审查待独立会话执行。写入负责人为 GPT Codex，更新日期 2026-12-01。
- 分支 `chore/deps-nodemailer-10`，工作树 `/root/projects/worktrees/monexus-deps-nodemailer`。
- 基线 `origin/develop@1d3d64c5c109844d609ed9c3bbd9b83fd8901491`，已验证代码提交 `d796d8b28c16d54e11c5aad9c8a77b1446d5f719`。最终 HEAD 为本交接的文档提交，可用 `git log -1 --format=%H -- docs/handoffs/chore-deps-nodemailer-10.md` 定位。
- 隔离资源为 `monexus-deps-nodemailer-tests`、数据库 `monexus_test_deps_nodemailer`、Postgres `127.0.0.1:43273`。SMTP 测试由系统分配 loopback 空闲端口，专属数据库容器已停止。

## 已完成

- Nodemailer `8.0.7 → 10.6.2`。官网 npm tarball 为 `https://registry.npmjs.org/nodemailer/-/nodemailer-10.6.2.tgz`，实际字节的 SHA-512 与锁文件一致。检查 tarball 内 package.json 及锁文件，无 preinstall/install/postinstall 或 hasInstallScript，保留官方 prepare 声明，产物内自带声明文件。去除 @types/nodemailer 8，后端构建通过。
- 服务端 Vite `8.0.10 → 8.4.0`、tsx `4.21.0 → 4.23.15`、esbuild `0.27.7 → 0.28.2`，Vitest 保持 `4.1.5`。npm 10 原位更新 Vite 的 peer 树时触发 Arborist 的 edgesOut 异常，改用只在服务端显式固定 Vite 的 devDependency，正常 npm ci 和定向测试通过。根目录锁文件保持原样。
- Dependabot #77 的受影响范围是 esbuild `>=0.27.3 <0.28.1`，新锁版本 0.28.2 已超出范围。GitHub Advisory API 按新锁版本核对，Nodemailer、Vite、esbuild 的精确版本均返回零条未撤回的已审阅公告。变更尚未推送，GitHub 告警状态待合入后刷新。
- Nodemailer 10 的 SMTP transport 继续把自备 socket 交给 SMTPConnection。隐式 TLS 显式升级该 socket，STARTTLS 和握手使用连接时限，应用的 30 秒总 deadline 仍主动销毁持有的 socket。真实本地 SMTP 测试覆盖无 STARTTLS 时拒绝发送认证、正常试发与激活、慢滴总限时中断。新增回归验证 MAIL 后 421 关闭客户端连接、阻止草稿激活，下一次试发建立独立连接后允许激活。现有生产 SMTP 实现通过上述检查。

## 验证记录

使用 Node 22.23.1 / npm 10.9.8，后端测试显式使用专属 TEST_DATABASE_URL、REDIS_ENABLED=false、API_RATE_LIMIT_MAX=3000。构建和测试执行时的实现文件与上述代码提交一致。

| 命令 | 退出码与结果 |
| --- | --- |
| `git fetch origin`、`git worktree add --no-track -b chore/deps-nodemailer-10 /root/projects/worktrees/monexus-deps-nodemailer origin/develop` | 均为 0 |
| `npm --prefix server pkg delete 'devDependencies.@types/nodemailer'`、`npm --prefix server install --save-exact --package-lock-only --ignore-scripts --no-audit --no-fund nodemailer@10.6.2` | 均为 0 |
| `npm --prefix server update --package-lock-only --ignore-scripts --no-audit --no-fund vite tsx`、`npm --prefix server update vite --package-lock-only --ignore-scripts --no-audit --no-fund` | 均为 1，Arborist edgesOut |
| `npm --prefix server update tsx --package-lock-only --ignore-scripts --no-audit --no-fund`、`npm --prefix server install --save-dev --save-exact --package-lock-only --ignore-scripts --no-audit --no-fund vite@8.4.0` | 均为 0，最终锁通过干净安装 |
| `npm ci --no-audit --no-fund`、`npm --prefix server ci --no-audit --no-fund` | 均为 0 |
| `npm --prefix server run db:generate`、`DATABASE_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy` | 均为 0，137 条迁移 |
| `npm --prefix server test -- src/__tests__/mailer.test.ts src/__tests__/mail-templates.test.ts src/__tests__/admin-mail-settings.test.ts src/__tests__/admin-mail-operations.test.ts src/__tests__/password-reset-mail-consistency.test.ts src/__tests__/registration-auth-flow.test.ts src/__tests__/p7b-lifecycle-races.test.ts src/__tests__/faka-bridge-provision-email.test.ts src/__tests__/faka-bridge-provision-email-proof.test.ts` | 0，9 文件 84 项 |
| `NODE_OPTIONS=--max-old-space-size=4096 npm --prefix server run build` | 0 |
| `npm run test:architecture`、`npm run check:architecture`、`npm run check:migrations` | 均为 0，架构测试 22 项，迁移安全测试 2 项 |
| `git diff --check`、`git diff --cached --check` | 均为 0 |
| `docker stop monexus-deps-nodemailer-tests` | 0，容器状态 exited |

## 待完成

独立审查后由 Owner 决定推送及创建带 `run-e2e` 的 PR。全量后端、E2E、带受信证书的 SMTP 正向 TLS 联调及生产发送未执行，本轮 SMTP 验证限本机模拟中继。
