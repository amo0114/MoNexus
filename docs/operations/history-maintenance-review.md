# 最近浏览：暂停、恢复和退役预演

现有状态配置不变，本说明不启用功能。脚本只检查手工提交的描述，不连接任何环境、不生成数据修改命令，也不能证明输入属实或代替审批。

```json
{
  "intent":"pause",
  "nodeModes":["read-only","read-only"],
  "oldNamespace":"test-history:v1",
  "oldQueueUnread":0,
  "oldQueuePending":1
}
```

保存到隔离 JSON 后运行 `node scripts/history-maintenance-plan.mjs ./history-fixture.json`。任何未满足的前置条件为非零退出码。节点只写模式，不放 DSN、账号、消息体或私密 URL；队列数在代表完全静默的一段窗口前后分别观察（同时记录 pending、未读、观察时间和节点混跑情况）。不要用 `XLEN` 单独等同未处理，因为已确认的清理可能滞后；诊断只允许汇总。

| 场景 | 安全边界 |
|---|---|
| 暂停采集 | 所有 API 和 worker 一致进入只读后，再观察 worker 排空旧队列。历史可读、可逐项删除、可清空，并按原政策到期。完全关闭不是排空/清理。 |
| 恢复旧 PG 快照 | 不把快照之前或之后的旧 Stream 与恢复后的低 generation 混用，不重放旧命名空间。先在隔离环境验证未使用的新命名空间、老事件不会重新出现、新事件可写。 |
| 计划重新收集 | 描述必须包含 `replacementNamespace`、`replacementObservedUnused`、`isolatedNoReplayVerified`、`isolatedNewEventVerified` 及完成旧队列处置审查 `unsettledOldQueueDispositionReviewed`；脚本通过仍需另外审批启用。旧队列封存，不作为恢复源。 |
| 长期停用/退役 | 尚需 Owner 确定数据留存、Redis AOF 重写/卷处置、Postgres 到期清理、加密备份保留/访问人/删除恢复点。在此之前不删除，不承诺即时物理抹除，也不以空队列推断备份已无数据。 |

审计证据记录谁进行了评审、使用的代码版本、节点模式、观察的计数、隔离复验结果及遗留工单；禁止记用户/商品标识、凭据或队列消息体。继续参阅 [现有运行手册](browsing-history.md)。
