# MoNexus：1Panel + OpenResty + Docker VPS 部署手册

本手册记录 MoNexus 在一台公网 Linux VPS 上的实际部署路径。它适用于由 1Panel
管理 OpenResty/Nginx 的主机，也适用于 ARM64 VPS。此路径不需要 GitHub Pages、
Render、Neon、R2、Cloudflare Tunnel，也不要再额外运行 Caddy。

示例域名为 monexus.oai-o.com，请替换为自己的子域名。

第 10 节及第 11 节证书段落保留历史现场记录。2026-10-20 的文档整理只核对仓库
内容，没有连接 VPS、查询 Cloudflare 或重新采样公网；其中的命中率、站点数量和
证书状态不代表当前线上状态。执行相关操作前应在自己的目标环境重新核对。

## 目标架构

~~~text
浏览器
  -> Cloudflare DNS / CDN
  -> 1Panel OpenResty（VPS 公网 80 / 443）
  -> MoNexus web（Docker，127.0.0.1:18089）
     -> /api     -> server（Docker 私有网络 3000）
     -> /uploads -> MinIO（Docker 私有网络 9000）
  -> Postgres + Redis + MinIO（Docker named volumes）
~~~

仅 OpenResty 对外开放 80/443。Postgres、Redis、MinIO、Express 和 18089 都不应
直接暴露到互联网。禁止存在绕过 OpenResty 与 bundled Nginx 直达 Express 的第二条
路径，否则固定 `TRUST_PROXY=2` 不再安全。`WEB_PORT=18089` 必须只绑定 `127.0.0.1`。

## 0. 可信客户端 IP（必须先于限流与注册防滥用）

生产链路是 Cloudflare → 1Panel OpenResty → bundled Nginx → Express。Cloudflare
**不计入** Express hop，因为它不与 Express 建立 socket。OpenResty 必须先把
Cloudflare 官方 CIDR 上的 `CF-Connecting-IP` 还原为 `$remote_addr`，再**覆盖**
（而不是追加）转发给 bundled Nginx 的 `X-Forwarded-For`。

上线时从 [Cloudflare IP ranges](https://www.cloudflare.com/ips/) 取当前
IPv4/IPv6 CIDR，逐条生成 `set_real_ip_from`。不要把会随时间变化的 CIDR 手抄进
应用代码或仓库常量。

~~~nginx
real_ip_header CF-Connecting-IP;
set_real_ip_from <Cloudflare IPv4/IPv6 CIDR>;
real_ip_recursive on;

proxy_set_header X-Forwarded-For $remote_addr;
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header Host $host;
~~~

关键点：使用 `$remote_addr` 覆盖 XFF，不要用 `$proxy_add_x_forwarded_for` 把用户
可伪造的入站值追加进去。只有来自 Cloudflare 官方 CIDR 的连接才允许用
`CF-Connecting-IP` 改写 `$remote_addr`；源站被直接访问时 `$remote_addr` 保持直连
地址。bundled `nginx.conf` 继续追加一跳，Express 看到的链为：

~~~text
XFF: <canonical-client>, <openresty-to-web-hop>
socket: <bundled-nginx>
~~~

对应环境变量必须精确匹配。第一次生产窗口复制 **3000**，不要复制 1500：

~~~dotenv
DEPLOY_TOPOLOGY=cloudflare_openresty_nginx
TRUST_PROXY=2
API_RATE_LIMIT_MAX=3000
~~~

`TRUST_PROXY` 只接受规范十进制 `0|1|2`，`true`/`false` 会启动失败。`1500` 只出现在
证据表 C7：目标 backend SHA 上线后，session IP / 限流键 canary 通过，再观察至少
24 小时，作为**单独**变更把限额从 3000 降到 1500。条件允许时，主机 80/443 仅允许
Cloudflare CIDR；SSH 端口不受此规则影响。PLAN_ID `d91c84ec` 第一次生产窗口的检查表
与回滚见 [d91c84ec-ops-closure.md](./d91c84ec-ops-closure.md)；金丝雀证据在授权前保持
`PENDING`，本手册不构成部署或切 ALTCHA 的授权。

## 1. 主机前置检查

建议最低配置为 2 vCPU、4 GB RAM、40 GB SSD。GHCR 发布镜像包含 linux/amd64 和
linux/arm64；ARM 主机的 uname -m 通常显示 aarch64。

~~~bash
uname -m
docker --version
docker compose version
ss -ltnp '( sport = :80 or sport = :443 or sport = :18089 )'
~~~

Docker Compose 应为 v2.24.4 或更高版本。本项目的 VPS overlay 使用了 Compose 的
服务端口覆盖语法。

如果 80/443 已被 1Panel OpenResty 占用，这是预期状态。不要停止 OpenResty，不要
再安装会竞争端口的 Caddy。若 18089 已被占用，选择任意未占用高端口，并在环境变量
和 1Panel 上游配置中使用同一个值。

云厂商安全组和防火墙只需允许入站 TCP 80、443 与 SSH 管理端口。不要添加 18089、
3000、5432、6379、9000、9001 的公网放行规则。

## 2. Cloudflare DNS

在 Cloudflare 的域名 Zone 中添加独立记录，不要修改根域名或既有 app、api 记录：

~~~text
Type:   A
Name:   monexus
Target: <VPS 公网 IPv4>
Proxy:  DNS only（灰云）
~~~

先保持灰云，以便 1Panel 使用 HTTP-01 验证签发 Let's Encrypt 证书。HTTPS 验证成功
后再切为橙云；Cloudflare 的 SSL/TLS encryption mode 必须为 Full (strict)，绝不能
使用 Flexible。

## 3. 取得部署文件与验证发布镜像

~~~bash
mkdir -p /opt/monexus
git -c http.version=HTTP/1.1 clone --branch master \
  https://github.com/amo0114/MoNexus.git /opt/monexus
cd /opt/monexus
~~~

http.version=HTTP/1.1 是 GitHub HTTPS/HTTP2 TLS 握手偶发中断时的兼容写法；网络
稳定时普通 git clone 也可以。

每次合并至 master 都会触发 GitHub Actions 的 Publish Docker images。部署前应在
Actions 页面确认 build-server 与 build-web 都成功。使用不可变 SHA tag 前，验证
两个 manifest 均已发布：

~~~bash
docker buildx imagetools inspect \
  ghcr.io/amo0114/monexus-server:sha-<master-短提交号>
docker buildx imagetools inspect \
  ghcr.io/amo0114/monexus-web:sha-<master-短提交号>
~~~

两条输出都必须同时显示：

~~~text
Platform: linux/amd64
Platform: linux/arm64
~~~

如果 GHCR package 是私有的，使用只含 read:packages 权限的 GitHub PAT：

~~~bash
read -rsp 'GitHub PAT: ' GHCR_PAT; echo
printf '%s' "$GHCR_PAT" | docker login ghcr.io -u <GitHub 用户名> --password-stdin
unset GHCR_PAT
~~~

不要在 Actions 尚未完成时把环境变量切到不存在的 SHA tag，否则 docker pull 会报
not found。

## 4. 创建并配置 .env

~~~bash
cd /opt/monexus
cp .env.example .env
chmod 600 .env
~~~

使用编辑器修改 .env。每个密码和令牌都应不同，可分别使用 openssl rand -hex 32 或
openssl rand -hex 48 生成。不要把 .env、密钥或备份上传到 Git。

下面是 **PLAN_ID d91c84ec 第一次生产窗口（Phase A）** 可复制的核心配置。尖括号必须
替换；等号后留空表示明确关闭可选服务，不要保留模板内的假 URL。人机校验必须是
`turnstile` 且三件套取消注释。不要把 Phase B 的 `altcha` / `ALTCHA_HMAC_KEY` 贴进
这一块。限额必须是 `3000`；`1500` 只在后面的 C7 小块。

~~~dotenv
POSTGRES_USER=monexus
POSTGRES_PASSWORD=<随机数据库密码>
POSTGRES_DB=monexus

JWT_SECRET=<至少 32 字符的随机值>
FRONTEND_ORIGIN=https://monexus.oai-o.com
APP_BASE_URL=https://monexus.oai-o.com
COOKIE_SECURE=true
DEPLOY_TOPOLOGY=cloudflare_openresty_nginx
TRUST_PROXY=2
API_RATE_LIMIT_MAX=3000

# 仅回环绑定；80 由 1Panel OpenResty 使用。
WEB_PORT=18089

STORAGE_ENDPOINT=http://minio:9000
STORAGE_REGION=us-east-1
STORAGE_BUCKET=monexus-uploads
STORAGE_ACCESS_KEY=monexus-minio
STORAGE_SECRET_KEY=<随机 MinIO 密钥>
STORAGE_PUBLIC_URL_BASE=https://monexus.oai-o.com/uploads
STORAGE_FORCE_PATH_STYLE=true

REDIS_PASSWORD=<随机 Redis 密码>
REDIS_ENABLED=true
REDIS_REQUIRED=true
REDIS_URL=redis://redis:6379
REDIS_TLS=false
# 注册防滥用：独立于 JWT/MFA 的 ABUSE_HASH_KEY。Phase A 保持 Turnstile。
# Compose 默认 HUMAN_VERIFICATION_PROVIDER=altcha；私有 .env 必须覆盖为
# turnstile，否则缺 ALTCHA_HMAC_KEY 会启动失败。步骤见
# docs/operations/d91c84ec-ops-closure.md。
ABUSE_PROTECTION_MODE=enforce
ABUSE_HASH_KEY=<独立的32字节标准Base64随机值>
HUMAN_VERIFICATION_PROVIDER=turnstile
TURNSTILE_SITE_KEY=<生产Turnstile site key>
TURNSTILE_SECRET_KEY=<生产Turnstile secret key>
TURNSTILE_ALLOWED_HOSTNAMES=monexus.oai-o.com
METRICS_TOKEN=<至少 32 字符的随机值>

# 没有真实 SMTP/Sentry 时必须清空模板占位值。
SMTP_HOST=
SMTP_USER=
SMTP_PASS=
SMTP_FROM=
SENTRY_DSN=
VITE_SENTRY_DSN=

# 改成已发布并验证过的 tag。
MONEXUS_IMAGE_TAG=sha-<master-短提交号>
MONEXUS_PULL_POLICY=missing
~~~

C7 稳态限额（目标 backend SHA 已上线，证据表 C2–C6 通过，再观察 ≥24 小时之后，
**单独**改这一项；不要和首次 `.env` 一起粘贴）：

~~~dotenv
API_RATE_LIMIT_MAX=1500
~~~

Phase B ALTCHA 切流（需要**第二次书面授权**。只改私有 `.env` 并重建 server。不要
和 Phase A、OpenResty、`TRUST_PROXY` 或 C7 同一变更）：

~~~dotenv
HUMAN_VERIFICATION_PROVIDER=altcha
ALTCHA_HMAC_KEY=<独立的32字节标准Base64随机值>
# 切流成功后可注释 TURNSTILE_*；回滚时必须仍能恢复 turnstile 三件套。
~~~

运行时允许 SMTP 与 Sentry 为空：邮件会记录到 server 日志，Sentry 不上报。真正的
生产运营前应配置 SMTP 与备份目标；Sentry/GlitchTip 为推荐的可选观测集成。再执行
严格门禁：

~~~bash
npm run prod:env
~~~

严格门禁会要求 SMTP、安全与备份变量；如配置 Sentry/GlitchTip，其 DSN 必须是 HTTPS。
它不应以虚假占位值绕过。

注意不要在 Windows 编辑后直接上传 .env。CRLF 换行会令部分带行尾匹配的替换命令
不生效。若 sed 执行后看似没有修改，使用不依赖行尾的写法：

~~~bash
sed -i 's|^SENTRY_DSN=.*|SENTRY_DSN=|' .env
~~~

## 5. 启动 Compose 栈

包装脚本固定加载生产 Compose、VPS loopback overlay 与自托管 MinIO profile：

~~~bash
cd /opt/monexus
bash scripts/vps-compose.sh config >/dev/null && echo 'Compose 配置正常'
bash scripts/vps-compose.sh up
bash scripts/vps-compose.sh ps
~~~

首次启动会拉取镜像、创建 named volumes，并由 server 自动执行 Prisma migrate deploy。
不要手工重复执行迁移。

验证宿主机本地链路：

~~~bash
curl -fsS http://127.0.0.1:18089/api/health/live
curl -fsS http://127.0.0.1:18089/api/health/ready
~~~

成功时 ready 会包含 database 为 ok，web 的端口显示应类似：

~~~text
127.0.0.1:18089->80/tcp
~~~

这表示应用未对公网直接开放。

## 6. 用 1Panel 配置 OpenResty 反向代理

不要在 Compose 中加入 Caddy。OpenResty 已是这台主机的公共入口，应由 1Panel 统一
管理所有网站。

不同 1Panel 版本的菜单略有差异，按以下语义操作：

1. 进入 网站，选择 创建网站。
2. 类型选择 反向代理；若没有此类型，先创建 monexus.oai-o.com 空白网站，再到该
   网站的反向代理标签页新增规则。
3. 域名填写 monexus.oai-o.com。
4. 上游地址填写 http://127.0.0.1:18089。
5. 保存；若有 WebSocket 选项可启用。
6. 在 HTTPS 页面申请 Let's Encrypt 证书，使用 HTTP 验证。
7. 证书签发成功后开启强制 HTTPS。

不要把上游写成公网 IP、域名或 http://web:80。OpenResty 位于宿主机，稳定可访问的
上游是 127.0.0.1:18089。

验证公网链路：

~~~bash
curl -fsS https://monexus.oai-o.com/api/health/live
curl -fsS https://monexus.oai-o.com/api/health/ready
~~~

成功后将 Cloudflare 改橙云并启用 Full (strict)，再重复 HTTPS 健康检查。如果
Cloudflare 有全局 Cache Everything 规则，必须为 /api/* 增加绕过缓存规则。

## 7. 创建首个管理员，不使用 seed

公网环境不要运行 npm run db:seed。seed 会创建公开已知的演示账号、弱密码和示例
商品，只适合隔离的本地演示数据库。

以下一次性命令提示输入自选邮箱与至少 12 位密码，不将密码写入 shell 历史，也不
显示密码。若邮箱已存在，它会重置该用户密码并提升为管理员，因此只能对确认无误的
自有邮箱执行。

~~~bash
cd /opt/monexus
read -rp '管理员邮箱: ' INITIAL_ADMIN_EMAIL
read -rsp '管理员密码（至少 12 位）: ' INITIAL_ADMIN_PASSWORD; echo
export INITIAL_ADMIN_EMAIL INITIAL_ADMIN_PASSWORD

docker exec -i \
  -e INITIAL_ADMIN_EMAIL \
  -e INITIAL_ADMIN_PASSWORD \
  monexus-server-prod node --input-type=module <<'NODE'
import { PrismaClient } from '@prisma/client'
import bcrypt from 'bcryptjs'

const prisma = new PrismaClient()
const email = process.env.INITIAL_ADMIN_EMAIL?.trim().toLowerCase()
const password = process.env.INITIAL_ADMIN_PASSWORD

if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  throw new Error('请输入有效的管理员邮箱')
}
if (!password || password.length < 12) {
  throw new Error('管理员密码至少 12 位')
}

try {
  const passwordHash = await bcrypt.hash(password, 12)
  const user = await prisma.user.upsert({
    where: { email },
    create: {
      email,
      password: passwordHash,
      role: 'admin',
      status: '正常',
      emailVerified: new Date(),
    },
    update: {
      password: passwordHash,
      role: 'admin',
      status: '正常',
      emailVerified: new Date(),
    },
  })
  await prisma.pointAccount.upsert({
    where: { userId: user.id },
    update: {},
    create: { userId: user.id, balance: 0 },
  })
  console.log('管理员已就绪：' + email)
} finally {
  await prisma.$disconnect()
}
NODE

unset INITIAL_ADMIN_EMAIL INITIAL_ADMIN_PASSWORD
~~~

随后通过普通登录表单使用自选账号登录。生产构建不应显示开发环境快捷登录；该入口
只对应本地 seed 数据，并不能创建账户。

## 8. 更新、回滚和备份

### 更新

1. 合并 PR 到 master。
2. 等待 Publish Docker images 的 server 与 web 构建都成功。
3. 在 VPS 更新部署文件，并验证新 SHA manifest 的双架构平台。
4. 修改 .env 中的 MONEXUS_IMAGE_TAG。
5. 启动并检查健康状态。

~~~bash
cd /opt/monexus
git -c http.version=HTTP/1.1 pull --ff-only origin master

docker buildx imagetools inspect ghcr.io/amo0114/monexus-server:sha-<新短提交号>
docker buildx imagetools inspect ghcr.io/amo0114/monexus-web:sha-<新短提交号>

bash scripts/vps-compose.sh up
bash scripts/vps-compose.sh ps
curl -fsS https://monexus.oai-o.com/api/health/ready
~~~

### 回滚

把 .env 的 MONEXUS_IMAGE_TAG 改回最后一个已验证的 SHA tag，再运行：

~~~bash
bash scripts/vps-compose.sh up
~~~

不要为代码回滚删除 pgdata-prod 或 miniodata-prod volumes。代码回滚不等于数据库
schema 回滚；新迁移已应用时，要先评估其向后兼容性。

### 单机 Redis

生产 Compose 内的 Redis 是经过批准的单机服务，不运行 Sentinel 或副本。它仅位于
Docker 私有网络，Compose 不发布 `6379`；发布版本会启用 AOF 和每秒 fsync。主机故障
会同时影响 MoNexus 和 Redis，因此这不是高可用设计：公开注册及用户邮件会按
fail-closed 语义暂停，待主机恢复后再继续。不要为了故障临时把
`ABUSE_PROTECTION_MODE` 改为 `off`。

部署后确认 AOF 已启用，命令不会打印 Redis 密码：

~~~bash
cd /opt/monexus
bash scripts/vps-compose.sh exec redis sh -c \
  'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli INFO persistence | grep "^aof_enabled:1$"'
~~~

### 备份

Docker volume 只代表持久化，不代表备份。使用仓库脚本创建 age 加密的 PostgreSQL
备份，并同时快照 MinIO 上传对象；私钥（age identity）不能留在此 VPS，只保存公开
recipient。把加密产物复制到另一台主机时，配置 `rclone crypt` 远端。

~~~bash
sudo apt-get update && sudo apt-get install -y age rclone
sudo install -d -m 700 /etc/monexus /var/backups/monexus
sudoedit /etc/monexus/backup.env

# /etc/monexus/backup.env 至少包含：
# BACKUP_SOURCE=docker-compose
# BACKUP_COMPOSE_ENV_FILE=/opt/monexus/.env
# BACKUP_COMPOSE_PROJECT_NAME=monexus-prod
# BACKUP_AGE_RECIPIENT=age1<仅公钥>
# BACKUP_OBJECT_MODE=compose-minio
# RCLONE_REMOTE=offsite-crypt:monexus   # 可选但生产建议配置

cd /opt/monexus
set -a; . /etc/monexus/backup.env; set +a
bash scripts/backup.sh
~~~

对每一份备份，在可信恢复机上打开未设置 `RESTORE_TARGET_URL` 的独立终端，运行
`BACKUP=<...sql.gz.age> BACKUP_AGE_IDENTITY_FILE=<离线私钥路径> npm run backup:restore-check`，
由脚本在临时断网的 PostgreSQL 16 容器中校验数据及关联。另行按 [运行手册第 4 节](runbook.md#4-backup-restore-rehearsal) 完成经批准的 staging 恢复演练，并通过 `npm run backup:restore-objects-check` 将对应 MinIO 对象快照恢复到独立
`monexus-restore` Compose 项目并验证图片 URL。全部检查成功后才视为有效备份。

## 9. 本次部署踩坑与诊断

| 现象 | 原因 | 处理方式 |
| --- | --- | --- |
| GH006 Protected branch update failed | master 受保护，禁止直接 push。 | 从分支创建 PR，等待必需检查后合并。 |
| ARM 主机提示 linux/amd64 与 linux/arm64 不匹配 | 镜像没有 ARM manifest，或本机仍使用旧 latest。 | 发布 linux/amd64 与 linux/arm64，使用 imagetools 验证 SHA。 |
| Server 找不到 linux-musl-arm64-openssl-3.0.x，ready 为 503 | Prisma binaryTargets 缺少 Alpine ARM64 Query Engine。 | 在 Prisma schema 增加该 target 后重发 server 镜像。 |
| Server 不断重启并报 SENTRY_DSN Invalid url | .env.example 的 Sentry 假 URL 被原样使用。 | 未配置 Sentry 时设 SENTRY_DSN=，不要保留占位 URL。 |
| failed to bind 127.0.0.1:80 | WEB_PORT 还是 80，与 OpenResty 冲突。 | 设 WEB_PORT=18089，仅让 OpenResty 反代它。 |
| Caddy 无法启动或证书冲突 | OpenResty 已占用 80/443。 | 不部署 Caddy，直接在 1Panel 创建独立反向代理站点。 |
| SHA image not found | 发布工作流未结束、失败，或 tag 写错。 | 等 Actions 全绿，再用 imagetools inspect 验证。 |
| 开发环境快捷登录报邮箱或密码错误 | 它只填 seed 演示值，安全部署没有 seed。 | 创建自有管理员，生产构建隐藏快捷入口。 |
| git 报 gnutls_handshake failed | GitHub HTTPS/HTTP2 在部分网络不稳定。 | 对单次命令使用 git -c http.version=HTTP/1.1 并重试。 |
| Cloudflare 橙云后 HTTPS 循环或 52x | 证书未签发，或 SSL 模式不正确。 | 先灰云签证书；成功后橙云加 Full (strict)，不要 Flexible。 |

## 10. 静态资源边缘缓存修复（历史现场记录）

原记录未注明缓存采样日期，以下保留当时的问题、处理与结果。容器名、站点路径、
代理参数数量均来自当时环境；本节不是可直接套用到任意 1Panel 版本的配置模板。

### 问题

浏览器与 Cloudflare 对静态资源持续回源验证，`cf-cache-status` 表现为 `REVALIDATED`
且无 `age`，边缘命中率接近零。源站（bundled Nginx → MinIO）本身正常：直连
`127.0.0.1:18089` 读同一张商品图 TTFB 仅约 2.8ms，并正确返回
`Cache-Control: public, max-age=31536000, immutable`。

### 根因

1Panel 创建反向代理站点时，在 `www/sites/<站点>/proxy/root.conf` 的
`location ^~ /` 中注入：

~~~nginx
add_header X-Cache $upstream_cache_status;
add_header Cache-Control no-cache;
~~~

当时生效配置的逐层采样结果是：

- **200 响应**：源站的一年缓存头与注入的 `no-cache` 并存，公网采样持续为
  `REVALIDATED`，未观测到 `HIT`；
- **404 响应**：未见这条注入头，公网采样出现 `HIT`，且 `age` 递增。

这些是该次响应与 CDN 配置下的观测，不能把任意 2xx/3xx 状态码、404 或浏览器的
缓存行为一概套入此结果。复查时应同时保留实际状态码和各层完整响应头。

### 补丁

**新增** `www/sites/monexus.oai-o.com/proxy/10-static.conf`，为 `/assets/`、
`/uploads/`、`/brand/` 建立同级 `location ^~` 兄弟节点。前缀长于 `root.conf` 的
`location ^~ /`，按最长前缀匹配优先；且 `add_header` 不跨同级 location 继承，
故不受 `no-cache` 影响。

该文件保留 `root.conf` 中适用的全部代理参数（`proxy_pass`、`proxy_http_version`、
7 个 `proxy_set_header`、`proxy_ssl_*`）与 HSTS，仅去掉 `X-Cache` 与
`Cache-Control no-cache`。

**不要修改 `root.conf`**：面板重新保存站点配置会覆盖它。新增文件不受面板管理——
此点作为**部署假设**记录，后续任一次面板保存站点配置后需复查 `10-static.conf`
是否仍存在、内容是否被改写。

**范围**：仅 monexus。原记录称同机其余 27 个站点存在相同注入，需各自评估静态资源结构后
单独处理，不要批量套用。

### 备份位置

同目录快照 `proxy.bak-<epoch>/`，含修改前的 `root.conf` 与 `00-real-ip.conf`。

### 当时的验收结果

| 资源 | 修复前 | 修复后 |
| --- | --- | --- |
| 主 JS / CSS | `no-cache` 并存 | 仅源站 `max-age=31536000, immutable` |
| 商品图 `/uploads/*.jpeg` | `no-cache` 并存 | 仅源站 `immutable` |
| SPA 入口 `/` | `no-cache` | **保留** `no-cache`（避免发版后加载旧 index） |
| 不存在的静态文件 | 404 | 404，无长缓存声明 |
| 公网连续采样 | `REVALIDATED` | **`HIT` ×15/15**，`age` 单调递增 |

当时未执行缓存清理：reload 后观察到上表结果。这不保证其他 Zone 或规则组合
无需 `purge`；该次操作选择不清理整个 Zone，以保留其他站点的缓存。

### 回滚

~~~bash
rm /opt/1panel/apps/openresty/openresty/www/sites/monexus.oai-o.com/proxy/10-static.conf
docker exec 1Panel-openresty-iMZ6 /usr/local/openresty/nginx/sbin/nginx -t
docker exec 1Panel-openresty-iMZ6 /usr/local/openresty/nginx/sbin/nginx -s reload
~~~

纯新增文件，删除即完全复原。回滚触发条件：`nginx -t` 或 reload 失败、真实静态资源
不可访问、SPA 入口丢失 `no-cache`、其他站点回归异常。公网暂时 `MISS` 或尚未出现
`HIT` **不构成**回滚理由，应继续观察。

### 诊断路径（供同类问题复用）

1. `analytics` 按 `clientRequestHTTPHost` 确认流量归属 Zone；
2. 分别采样成功响应和 404 的完整响应头，核对是否存在注入头差异；
3. 逐层对照响应头：直连 bundled Nginx（`127.0.0.1:<WEB_PORT>`）→ 经 OpenResty
   (`--resolve <host>:443:127.0.0.1`) → 公网，定位注入发生在哪一层；
4. 用 `nginx -T`（容器内执行）dump 生效配置，比对 `# configuration file` 分隔标记
   确定每段配置的真实来源文件。

注意 `nginx -T` 在配置有语法错误时**只输出错误、不输出配置**，务必保留 stderr。

## 11. 上线后检查清单

~~~bash
docker compose --project-name monexus-prod --env-file .env \
  -f docker-compose.prod.yml -f docker-compose.vps.yml \
  --profile selfhost-storage ps

curl -fsS https://monexus.oai-o.com/api/health/live
curl -fsS https://monexus.oai-o.com/api/health/ready
~~~

确认：

- web 仅显示为 127.0.0.1:<端口>->80/tcp；
- server、postgres、redis、minio 为 healthy 或符合预期；
- .env 权限为 600，且不在 Git 内；
- 已创建自有管理员，而非 seed 默认账号；
- PostgreSQL 与 MinIO 均有异机且可恢复的备份；
- Cloudflare 使用 Full (strict)（**前置条件见下**）。

### 源站证书状态（2026-10-16 记录）

2026-10-16 的原记录显示，源站 OpenResty 加载的证书 `CN=oai-o.com`
（SAN `*.oai-o.com`）有效期结束于 **2026-09-22**。

该次记录中的 Zone SSL 模式为 `full`（非 `full (strict)`），当时站点仍正常服务。
本轮没有复查证书或 Zone 配置。后续处理要求：

- **在证书续期并确认服务实际加载新证书前，不要切换 `full (strict)`**，
  否则会触发 526 Invalid SSL Certificate（证书无效）；
- 证书过期本身**不能**直接推断 ACME 续期任务失败——原因可能是该域名未在
  1Panel 纳管、DNS 验证未配置，或续期任务被关闭，需单独查 ACME 日志；
- 续期后须确认服务进程**实际加载**了新证书（而非仅磁盘文件更新），再评估切换。

排查命令：

~~~bash
docker exec 1Panel-openresty-iMZ6 sh -c \
  'echo | openssl s_client -connect 127.0.0.1:443 -servername monexus.oai-o.com 2>/dev/null \
   | openssl x509 -noout -subject -dates'
~~~

## 12. 响应头去重与超长 URL（SEC-09 / SEC-10）

应用侧已改为：Express 不再发 HSTS（`helmet({ strictTransportSecurity: false })`），
bundled Nginx 只在自己直接服务的位置发浏览器安全头，`/api` 只留 helmet 的一份。
以下两项在 Cloudflare / OpenResty 侧完成，仓库无法代管。

### HSTS 只保留一层

1. 逐层采样 `strict-transport-security`：直连 `127.0.0.1:<WEB_PORT>`（应无）→
   经 OpenResty（`--resolve monexus.oai-o.com:443:127.0.0.1`）→ 公网，确认现有
   `max-age=31536000` 来自 1Panel 站点 HTTPS 设置（含 `10-static.conf`）还是
   Cloudflare「SSL/TLS → Edge Certificates → HSTS」。
2. 只保留 Cloudflare 一处：开启 HSTS，`max-age=31536000`，**勾选 includeSubDomains**
   （前提：`*.monexus.oai-o.com` 全部可用 HTTPS，含 staging）；同时关掉 1Panel 站点的
   HSTS，并删除 `10-static.conf` 里的 HSTS 行。Cloudflare 的 No-Sniff 选项保持关闭，
   `nosniff` 由源站发送。
3. 验收：公网 `curl -sI` 的 `/`、`/api/health`、`/assets/<任一文件>`，每个安全头只出现
   一次，HSTS 含 `includeSubDomains`。

SPA 入口 `/` 的 `cache-control: no-cache` 目前出现两次：bundled Nginx 已发一份，
另一份来自 OpenResty `root.conf` 的注入（见第 10 节）。属无害重复，若要去掉，按第 10 节
做法用不受面板管理的文件覆盖 `/`，不要直接改 `root.conf`。

### 超长 URL 返回 414 而不是 520

源站链路本身正确：bundled Nginx 对超过 8 KB 的请求行返回 414，本地验证到 40 KB 仍为
414。公网 ≥ 15 KB 出现 520，说明问题在 Cloudflare 与 OpenResty 之间（OpenResty 的
`large_client_header_buffers`、1Panel WAF 或连接被重置）。

1. 按第 10 节诊断路径逐层发送 9 KB / 15 KB / 20 KB 的 URL，找到哪一层未返回 414。
2. 若是 OpenResty：让其 `large_client_header_buffers` 不小于 `4 16k`（与 Cloudflare 的
   16 KB URL 上限对齐），超长部分交给 bundled Nginx 返回 414。
3. 或在 Cloudflare 加 WAF 自定义规则：`len(http.request.uri) > 8000` 时直接拦截，
   不再回源。
4. 验收：公网 9 KB、15 KB、20 KB 的 URL 都返回 414（或规则配置的 4xx），不再出现 520；
   正常长度的游标分页查询不受影响。

## 13. 后台登录网络风控快照：密钥挂载与 Cloudflare/OpenResty 地理头透传

`AuthNetworkSnapshot` 默认处于安全关闭态（未挂载密钥文件时认证正常，后台“查看完整网络”返回暂无可用快照）。如需在生产机开启完整原始 IPv4/IPv6、IPv6 `/56`、完整 User-Agent 加密采集及可信边缘归属地/ASN，请按以下步骤一次性配置；配置完成后后续每次 `Compose Production Deploy` 都会由 `monexus-compose-deploy` 自动挂载，不会因发版丢失。

### 13.1 在 VPS 准备独立加密密钥与地理开关

> 先通过 `install-compose-production-deploy.sh` 将 `/usr/local/sbin/monexus-compose-deploy` 更新至包含 `docker-compose.auth-network.yml` 支持的版本。

```bash
# 1. 创建 root:root 0700 目录（非 root 宿主机账号无法穿越读取）
sudo install -d -m 0700 -o root -g root /opt/monexus-auth-network/secrets

# 2. 首次初始化时在生产机本机生成独立 32 字节密钥（切勿复用 JWT_SECRET/MFA_ENCRYPTION_KEY/ABUSE_HASH_KEY）
#    严格拒绝覆盖已有密钥文件，防止同版本号覆盖导致历史未过期快照无法解密。
#    目录必须为 root:root 0700、文件必须为 root:root 0444（与 /opt/monexus-monitoring/secrets 同模式），
#    以便容器内非 root 的 app 用户以只读方式读取该挂载文件。
if sudo test -e /opt/monexus-auth-network/secrets/monexus_auth_network_key_v1; then
  echo 'Refusing to overwrite existing monexus_auth_network_key_v1; rotate via JSON keyring instead.' >&2
  exit 1
fi
umask 077
sudo sh -c 'set -o noclobber; openssl rand -hex 32 > /opt/monexus-auth-network/secrets/monexus_auth_network_key_v1'
sudo chown root:root /opt/monexus-auth-network/secrets/monexus_auth_network_key_v1
sudo chmod 0444 /opt/monexus-auth-network/secrets/monexus_auth_network_key_v1

# 3. 可选：必须先完成下方 13.2 Cloudflare 覆盖规则与 13.3 OpenResty 防伪造配置并验证后，
#    再启用可信边缘地理/ASN 开关；未完成前切勿创建该文件。
printf 'true\n' | sudo tee /opt/monexus-auth-network/secrets/monexus_auth_network_trusted_edge_geo >/dev/null
sudo chown root:root /opt/monexus-auth-network/secrets/monexus_auth_network_trusted_edge_geo
sudo chmod 0444 /opt/monexus-auth-network/secrets/monexus_auth_network_trusted_edge_geo
```

**密钥轮换说明**：需要轮换密钥时，切勿直接用新随机串覆盖原始单密钥，而应将 `/opt/monexus-auth-network/secrets/monexus_auth_network_key_v1` 原子替换为 JSON keyring 格式（`{"activeKeyVersion":2,"keys":{"1":"<旧64位hex>","2":"<新64位hex>"}}`，保持 `root:root 0444`），并保留旧版本密钥至少 30 天直至对应历史快照全部过期清理。

### 13.2 Cloudflare 前置配置（强制覆盖可信地理与 ASN 请求头）

> 安全边界：Cloudflare 默认会透传客户端自带的非保留请求头（且 Managed Transform 不会自动注入 ASN）。**在完成本节全部配置并验证生效前，禁止启用 `monexus_auth_network_trusted_edge_geo`（或必须将 13.3 中 OpenResty 的 `$monexus_geo_asn` 映射保持为 `""`）**，否则客户端伪造的 `X-Visitor-ASN` 会经由 Cloudflare 透传并被后端错误标记为 `trusted_edge`。

在承载实际回源流量的 Cloudflare Zone（若使用 SaaS Custom Hostname，则在承接该自定义主机名的目标 Zone 上配置）完成以下检查与规则：

1. **Network 基础开关**：
   - `Pseudo IPv4` = **`Off`**（避免伪造/改写 IPv6 访客的 IPv4 地址）；
   - `IP Geolocation` = **`On`**；
   - `IPv6 Compatibility` = **`On`**。
2. **Managed Transforms（托管转换）**：
   - 开启 **`Add visitor location headers`**，使 Cloudflare 在边缘强制覆写 `cf-ipcountry`、`cf-region`、`cf-ipcity`。
3. **Request Header Modification Transform Rule（动态覆盖 ASN 头）**：
   - 匹配条件：`http.host eq "<your-public-hostname>"`（例如 `http.host eq "monexus.example.com"`）；
   - 动作：**`Set dynamic`**，请求头名称 **`X-Visitor-ASN`**（Cloudflare 保留 `x-cf-` 前缀不允许自定义写入），值表达式 **`to_string(ip.src.asnum)`**；
   - 该规则使用 `Set dynamic` 强制覆盖同名客户端来头，确保只有 Cloudflare 边缘计算出的真实来源 ASN 能到达源站 OpenResty。

### 13.3 1Panel OpenResty 可信地理头转发配置（防绕过 Cloudflare 伪造）

1. 在 OpenResty 的 `http {}` 层配置（如 1Panel OpenResty 主配置或 `conf.d/00-monexus-cf-geo.conf`）中，基于与 `set_real_ip_from` 相同的官方 [Cloudflare IP ranges](https://www.cloudflare.com/ips/) 定义 `$monexus_from_cf` 与映射（关键是使用 `$realip_remote_addr` 判断真实 TCP 对端是否属于 Cloudflare；若尚未配置 13.2 第 3 步的 `X-Visitor-ASN` 覆盖规则，必须将 `$monexus_geo_asn` 的 `1` 分支也设为 `""`）：

```nginx
geo $realip_remote_addr $monexus_from_cf {
  default 0;
  # 与 set_real_ip_from 保持一致，定期同步 https://www.cloudflare.com/ips-v4 与 ips-v6
  173.245.48.0/20 1;
  103.21.244.0/22 1;
  103.22.200.0/22 1;
  103.31.4.0/22 1;
  141.101.64.0/18 1;
  108.162.192.0/18 1;
  190.93.240.0/20 1;
  188.114.96.0/20 1;
  197.234.240.0/22 1;
  198.41.128.0/17 1;
  162.158.0.0/15 1;
  104.16.0.0/13 1;
  104.24.0.0/14 1;
  172.64.0.0/13 1;
  131.0.72.0/22 1;
  2400:cb00::/32 1;
  2606:4700::/32 1;
  2803:f800::/32 1;
  2405:b500::/32 1;
  2405:8100::/32 1;
  2a06:98c0::/29 1;
  2c0f:f248::/32 1;
}

map $monexus_from_cf $monexus_geo_country { 1 $http_cf_ipcountry;    default ""; }
map $monexus_from_cf $monexus_geo_region  { 1 $http_cf_region;       default ""; }
map $monexus_from_cf $monexus_geo_city    { 1 $http_cf_ipcity;       default ""; }
map $monexus_from_cf $monexus_geo_asn     { 1 $http_x_visitor_asn;   default ""; }
```

2. 在 MoNexus 站点的反代 `location`（转发至 `http://127.0.0.1:18089` 处）加入以下 5 行；直连绕过 Cloudflare 时全部设为空串（Nginx 自动剥离外部伪造头）：

```nginx
proxy_set_header X-Monexus-Geo-Country $monexus_geo_country;
proxy_set_header X-Monexus-Geo-Region  $monexus_geo_region;
proxy_set_header X-Monexus-Geo-City    $monexus_geo_city;
proxy_set_header X-Monexus-Geo-ASN     $monexus_geo_asn;
proxy_set_header X-Monexus-Geo-AS-Org  "";
```

3. 执行 `openresty -t`（或在 1Panel 重载 OpenResty）验证配置无误，并确认生产 `.env` 为 `DEPLOY_TOPOLOGY=cloudflare_openresty_nginx`、`TRUST_PROXY=2`，且 Cloudflare `Network → Pseudo IPv4` 为 `Off`。
