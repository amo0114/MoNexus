# MoNexus HTTP 履约 v1 参考服务

使用 Python 3 标准库与本地 SQLite。每个部署配置自己的 `providerId` 和对外规范化 `baseUrl`。当反向代理剥掉路径前缀时，显式传 `--mount-prefix ''`（或剩余的路径前缀），`--aud` 始终为 Host 实际使用的对外 base URL。生产端在受信任的反向代理终止 HTTPS 443，SQLite 放持久卷，服务出站不需要网络。

将 `MONEXUS_HTTP_KEYS_JSON` 由密钥管理器注入为 `keyId → 64 位小写 hex 密钥` 的 JSON 对象。轮换后可保留旧 keyId 和旧密钥以服务原修订上的在途任务；相同实例使用同一个 SQLite 业务去重空间。以同一操作键重试时，SKU、答案内容与交付字段顺序必须相同。SQLite 会升级旧表。缺少合同摘要的旧交付可通过 query 收敛，其 execute 重试返回 409。

```sh
python3 provider.py --database ./provider.sqlite --provider-id http_demo \
  --aud https://ops.example.com/a --port 8090
python3 provider.py --database ./provider.sqlite --count-effects
```

`--fault` 或 `--fault-file`（每次读取本地文件的一行模式名）可模拟 `processing`（首个执行返回已受理，随后查询可见成功）、`defer`（延迟执行供取消）、`unknown`、`failed_without_effect`、`commit_then_disconnect`、错误签名、错投、重复签名头、截断、重定向和常见错误状态。探测为无业务副作用的能力检查。示例的开通效果仅为 SQLite 中的记录，同一事务持久化结果、效果计数和 nonce。真实供应商应为自己的外部效果提供等价的幂等与撤销保证。

供应商契约见 [openapi.json](openapi.json)。签名片段支持两个方向，接收端在验签后还需校验信封、路由、aud、关联键与防重放。黄金向量中的密钥是固定测试值，包含 UTF-8 中文、emoji、不同空白及签名正确但 aud 错投的报文。向量的 `raw` 解码后直接取 UTF-8 字节。

```sh
python3 -m unittest test_vectors.py
node --test signature.test.mjs
go test signature.go signature_test.go
```
