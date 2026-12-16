# Handoff: mobile-storefront-resume-and-covers

- 契约：`docs/handoffs/mobile-storefront-resume-and-covers.contract.md`，2026-12-15 Owner 同意两项放入一个 PR。
- 写入负责人：本轮实现会话（2026-12-15、单写者）。基线 `origin/develop@98da111de35233d62b5417a067f0564570925e57`；分支 `fix/mobile-storefront-resume-and-covers`。
- RED：`07885cb1a739d0152a2a05770ce403d5e9c9ce07`。构建/验证代码：`1f64855cdc09562569319b41f6f7599968d51c38`；本交接提交仅增加文档。
- 审查：未自批。作为草稿送审；合并前请由非实施者按 `docs/agent-workflow.md` 第 5 节独立复核固定 SHA。
- 隔离：Node 22.24.0 / npm 10.9.11，独立 Vite :5198；Chromium 158 与 Linux WebKit 26.4；静态构建、全部 API 拦截或 loopback 夹具。不需要生产、后台、数据库、支付配置或真实账户。

## 实现

- 只改手机首页续逛：保留现有身份、筛选、排序及商家实时验证。根据返回的实时列表定位原商品 ID 和相对视口位置，不只复用旧 scrollY。追加失败时首屏「重试定位」复用原游标；游标失效时仍保留原目标，由刷新后的分页查找。商品不可达时最多自动追加 8 页，退到可浏览位置，提示暂找不到，保留条件。
- 32 个当前官方预设的 60 张浅/深色图加入静态 640×480 WebP 候选。严格匹配现有 canonical 白名单，额外图片只来自本地派生目录。手机浏览器按画框尺寸和 DPR 选择候选，候选坏了退当前主题原图。上传/URL/历史预设、平板桌面、详情都用既有图；不改 API、代理、也不把 60 张一起下载。
- 资源更新：在原有 Pillow 资产工具链运行 `python scripts/export-store-preset-thumbnails.py`，只读校验 `--check`。原图字节未改。

## 证据

| 检查 | 结果 |
| --- | --- |
| RED：`SafeImage.test.tsx` | 原版缺候选与缩略失败回退两例失败，另外 7 项通过；同预设断言修后通过 |
| RED：移动续逛三情形 | Chromium 与 WebKit 分别在「未显示首屏重试」和「原商品未进入视口」失败；WebKit 确认在夹具加载扩展完成后才判 RED |
| `npm test -- --maxWorkers=3` | 293 文件，2503/2503 通过，退出 0 |
| `npm run build`、lint、`git diff --check` | 均退出 0，lint 0 错误 / 63 警告 |
| 架构、迁移与派生图 `--check` | 均退出 0，60/60 |
| Playwright 移动套件（独立端口与浏览器路径） | Chromium 全套 31/31；新增三种续逛情况双内核合计 6/6 |
| 实际构建扩大续逛夹具：双内核分别打开第 3 页商品 | 12/12：暖缓存离线、首批重连、缺页、游标失效、原商品移到第 2 页、原商品删除并到界；没有生产访问 |
| 实际构建封面请求（双内核） | 390px / DPR 3 请求 640px；暗色候选、坏候选回原图、商家原图、详情原图及 1280px 桌面四列原图均核对 |
| 本地 Chromium 限速冷启动 A/B（390×844 / DPR 3，1.6 Mbps / 150 ms，各三次） | 真实预设素材、模拟商品接口；首四图 196142 → 96106 字节（−51.0%），四图解码就绪中位数 8.709 → 7.818 s。不是生产或整页节省比例 |

未验证物理 iPhone / Android、生产 CDN 以及商家图片缩略率。不改支付回跳、不合并、不部署。下一步：保留一个草稿 PR，核对 CI OK，再由独立审查者/Owner 决定。

## 2026-12-16 接管与两轮自查

主线程单写，worktree pr481-review-fix。审查范围 98da111d..ba0646ed，见 docs/reviews/2026-12-16-pr481.md。原 HEAD 的 16 项 CI 通过。以下为本轮新增验证，与上次交接的原始测试记录分开。

- 第一轮复现游标过期后再次断网丢失目标、暖缓存误认下架商品、空列表缺少提示。另补齐缩略图漏登记检查。第二轮双内核发现连续过期仍反复请求，WebKit 还会多下载原图。修复提交 2b46598c。仅对手机暖缓存中的返回目标调用已有摘要接口，离线保留快照。恢复期间一次自动刷新再遇过期须手动重试。缩略候选失败后重新挂载原图。
- 修复前首轮新增 Chromium 断言 3 项失败，第二轮双内核 4 项失败、2 项通过。定向修复后分别 8/8、6/6。最终扩展至 22 项时 20 项通过，两个 WebKit 用例在打开详情前被拉回列表顶部，退出 1。7def081d 仅调整测试，在筛选弹窗归还焦点后再滚动，保留全部返回定位断言。原两项用 WebKit 各重复三次均通过，退出 0。
- Node 22.23.1 / npm 10.9.8。本地 Vite preview 127.0.0.1:5198，合成接口、实际预设资源。系统缺少 WebKit 运行库，改用临时目录的 WPE WebKit 26.4 和运行库，未改项目依赖。

| 命令 | 结果与退出码 | 验证版本 |
| --- | --- | --- |
| `npm test -- src/pages/StorePage src/components/ui/SafeImage.test.tsx src/components/store/StoreProductCard` | 91/91，0 | 2b46598c 同代码树 |
| `npm run build` | 0，Vite 提示部分包体积大 | 2b46598c 同代码树 |
| `node_modules/.bin/eslint src/pages/StorePage.tsx src/components/ui/SafeImage.tsx src/components/ui/SafeImage.test.tsx` | 0 | 2b46598c 同代码树 |
| `python3 scripts/export-store-preset-thumbnails.py --check` | 60/60，0。临时副本删一项可被拒绝 | 2b46598c 同代码树 |
| `git diff --check ba0646ed..HEAD` | 0 | 7def081d |
| `node_modules/.bin/playwright test -c /tmp/mnx-wpe481/config.cjs -g 'mobile restores the deep storefront anchor\|official mobile storefront cover'` | Chromium 11/11、WebKit 11/11，retries=0，退出 0 | 7def081d |

复跑须用本地临时 Playwright 配置指向 e2e/mobile-chrome.spec.ts、上述 Vite preview 和两个浏览器，各 390×844 触摸视口。未重复全部项目测试，未测真机或生产 CDN。只读对照发现与 #485 的 SafeImage 存在内容冲突，未进行合并或组合验证。修复与自查同一人，结论 INCONCLUSIVE，P1 待独立审查者复核。推送后由 GitHub 对最新 HEAD 执行 CI。

## 第三轮 CI 复核

01099f32 的架构检查失败在本地稳定复现，`npm run check:architecture` 退出 1。页面直接导入客户端触发 FE-02，属于第二轮修复引入的真实问题。ef249d96aae3a0ff4d7a6dea119daa897ab890e7 将单个缓存商品的摘要查询移入商城现有 src/api/storeFeed.ts，接口、参数与取消逻辑不变，未调整规则或 CI。针对该提交同一代码树，以下命令均退出 0。

- `npm run test:architecture && npm run check:architecture && npm run check:migrations`，22 项架构规则、边界与 OpenAPI、迁移安全检查通过。
- `node_modules/.bin/eslint src/api/storeFeed.ts src/pages/StorePage.tsx` 及 `git diff --check`。
- `npm test -- src/pages/StorePage src/components/ui/SafeImage.test.tsx src/components/store/StoreProductCard`，91/91。
- `npm run build && node_modules/.bin/playwright test -c /tmp/mnx-wpe481/config.cjs -g 'anchor after cached-'`，新构建结果在 Chromium、WebKit 分别验证下架和离线，共 4/4。第三轮未重复无关场景，未改服务端。
- 最新 CI 待推送后核对，独立复审仍待完成。三轮审修已用完，遗留 P0/P1 由 Owner 决定后续处理。

## 集成 #484 和 #485 后的 develop

本轮 Owner 已批准依次合入 develop、确认后删除三个远端分支，不涉及 master 或部署。#484 合并为 39e08465ac2764074ac0f23f10f75297a292b3d3，#485 合并为 d145e19cceb3592375609488815525f59547adaf，两项 PR 检查各 21 项通过。#485 在 76480f50 的集成回归中前端 188、后端 147 项通过；e3d94dc2 追加交接与隔离恢复说明，独立复核确认原单、管理员权益和运维说明相关问题已修复。

#481 单写工作树 pr481-review-fix 从 fb468864 同步 d145e19c，合并代码提交 3da7fa25ed63820e9ead729c7dfa52334a60fd90。SafeImage 保留商家上传预览和官方预设的独立选择逻辑。两类候选同时出现时，精确白名单内的官方预设优先，失败时回到本主题原图。上传封面按手机断点选择预览，失败后回到上传原图。两条路径的原图失败后均回到占位。

下列命令在 3da7fa25 同代码树退出 0，Node 22.23.1，npm 10.9.8。

- `npm test -- src/pages/StorePage src/components/ui/SafeImage.test.tsx src/components/store/StoreProductCard src/components/ui/ProductMediaFrame src/components/merchant/ProductImageUploader.test.tsx`，100/100。
- `npm run test:architecture && npm run check:architecture && npm run check:migrations && python3 scripts/export-store-preset-thumbnails.py --check && node_modules/.bin/eslint src/components/ui/SafeImage.tsx src/components/ui/SafeImage.test.tsx`，架构测试 22 项、API 边界、迁移、60/60 预设图片和定向 lint 通过。
- `npm run build`，`git diff --check origin/develop..HEAD`。
- `node_modules/.bin/playwright test -c /tmp/mnx-wpe481/integration.cjs -g 'mobile restores the deep storefront anchor|official mobile storefront cover|cover at [0-9]+px'`，34/34，无自动重试。临时配置在上文 Vite preview 与双内核环境额外纳入 e2e/store-cover-width.spec.ts，覆盖 390、767、768、820、1280 像素下的商家预览、详情、失败回退，另测双列官方预设请求顺序与深页续逛。全部 API 使用合成数据。

未测真机或生产 CDN。相对 develop 无服务端改动，未重复本地后端测试。远端 CI 结果以本次推送后最新 HEAD 为准。
