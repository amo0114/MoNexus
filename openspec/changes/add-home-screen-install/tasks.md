## 1. 实现

- [x] 1.1 核对现有推送、导航、安全区、启动与缓存契约。
- [x] 1.2 补充静态 metadata、安装图标、竖屏启动图和再生成方法。
- [x] 1.3 实现可关闭的 Safari 提示和条件式 Android 按钮，隔离于交易页面。

## 2. 验证

- [x] 2.1 运行 `npm test -- src/components/layout/HomeScreenHint.test.tsx src/lib/homeScreenAssets.test.ts src/lib/bootLoader.test.ts src/lib/ThemeProvider.test.tsx`，验证 UI 条件、关闭期限及静态契约。
- [x] 2.2 运行 `npm run build`、`npm run lint` 和 `openspec validate add-home-screen-install --strict`。
- [x] 2.3 用 Chromium、WebKit 检查生产构建的声明、图片与底栏避让。
- [ ] 2.4 发布前由持有设备的验收者在 iPhone Safari 确认名称、图标、冷启和状态栏；Android 验证浏览器原生安装。
