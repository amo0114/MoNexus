# 商城读链路与缓存回源：告警草案（未挂载）

候选规则保存在 `examples/commerce-readiness.rules.yml`，不在 Compose 的规则加载路径，不增加通知对象，不认为是生产 SLA。

- 商城读取：按既有低基数模板将商品列表、详情、本人已有原单分开，持续 5 分钟超 10% 服务端错误且最近十分钟至少 30 个请求才告警。403/404 属于业务结果而不是服务端错误，不能用无流量解释为正常。
- 缓存回源：只关注 `redis_error`，持续且至少 30 次/10 分钟；不把主动停用缓存或超大缓存值算成相同故障。不是每次普通缓存 miss；需要与 PG 测得的池等待/延迟结合再判故障。
- 合成读探针与统计信号相互补足：独立 smoke 的进程状态可以为没有流量的 isolate 给出失败信号。本次不增加探针 exporter 或推送，规则对无样本不报上面两个告警。若以后接告警管道，要单独评估指标失联和通知缺人。

用与部署相同主版本的 `promtool test rules docs/operations/examples/commerce-readiness.rules.test.yml` 做假样本（参考 [Prometheus 规则测试](https://prometheus.io/docs/prometheus/latest/configuration/unit_testing_rules/)）。再用隔离业务冒烟核对路径模板是否确实可观测。正式接入前：采集真实正常和促销峰值；验证 watch 值班人和分级；演练 HTTP 5xx、低流量、恢复、规则实例失联及收敛；预估 PG 池等待预算，审批阈值后才挂载。最近浏览积压使用已有后台任务规则，不重复。
