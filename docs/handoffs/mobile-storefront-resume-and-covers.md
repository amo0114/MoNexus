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
