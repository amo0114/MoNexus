## 1. 交付
- [x] 1.1 建立交付、身份与口碑的失败用例，修正三端说明、弹窗及 FAQ
- [x] 1.2 标题下共享售卖方行，区分店铺和商品评价并保留实际合作资格
- [x] 1.3 在既有跟踪根分组，验证身份冲突回退和排序

## 2. 验证
- [x] 2.1 运行 openspec validate clarify-pdp-seller-guidance --strict
- [x] 2.2 运行 npm test -- src/components/catalog src/pages/ProductDetailPage 及 npm run build
- [x] 2.3 在隔离 Chromium 和 WebKit 检查售后、焦点、长文本与断点并运行 git diff --check
