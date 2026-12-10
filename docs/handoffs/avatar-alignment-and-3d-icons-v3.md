# v3 图标重绘交接

- 任务范围见 [重绘契约](avatar-alignment-and-3d-icons-v3.contract.md)。2026-12-10 由 T3 设计子代理负责本地素材写入，复核交回上游。
- 分支 `feat/avatar-alignment-and-3d-icons-v3`，工作树 `/root/projects/MoNexus-new`。验证基于 `8a7e990f5b677a95a9dbc39aed079cb26b08f8b5` 加本次未提交改动。
- 导出 6 个 WebP，SHA-256 和字节数见 [分类来源清单](../assets/category-icons-v3.json) 和 [UI 来源清单](../assets/ui-icons-v3.json)。从 `b2677d00` 提取前端 v2 清单作为继承来源，44 个继承的 WebP 与 v2 逐字节相同。
- 三张 `1254 × 1254` 原图均有原生透明通道。六张 WebP 外圈和四角的 alpha 都为 0。实际查看了 `qa_v3_gpt26_icons.png` 和 `qa_v3_compare_nb_vs_gpt26.png`，亮暗底无可见色边、地面投影或被填实的间隙。趋势图采用第二版，去掉了额外闪光装饰。Nano Banana 大图备份在任务 scratch 的 `nb-v3-backup/`。

## 验证记录

| 命令 | 结果 |
| --- | --- |
| `python3 scripts/export-store-icons.py --kind category … --version v3 --model gpt-image-2.6 --force` | 退出 0，15 枚分类图标 |
| `python3 scripts/export-store-icons.py --kind ui … --version v3 --model gpt-image-2.6 --force` | 退出 0，10 枚 UI 图标 |
| `npm test -- src/data/categoryIcons.test.ts src/components/ui/UiSpotIcon.test.tsx` | 退出 0，2 个文件共 14 项通过 |
| `npm run build` | 退出 0，Vite 报告混用静态与动态导入和超 500 KB chunk |
| `git diff --check` | 退出 0 |

Node v22.23.1 / npm 10.9.8。前端测试和构建运行于 scratch 快照，v3 资产和前端清单已与工作树逐字节核对。本次未涉及浏览器旅程、后端或部署，未运行相应套件和 CI。

## 独立复核与收口

- 2026-12-10 上游已独立审阅 `qa_v3_gpt26_icons.png`、`qa_v3_compare_nb_vs_gpt26.png` 及全部 provenance diff，并在实际工作区（Node `v22.23.1` / npm `10.9.8`）复跑通过 4 个关联单测文件（27 项用例）、`npm run build`、架构/契约/迁移检查及 `npm run lint`（均退出 0）。
- 尚未 push 或创建 PR（待 Owner 授权）。
