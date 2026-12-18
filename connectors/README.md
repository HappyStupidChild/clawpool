# BullMQ 与 Temporal 连接器

两种入口都调用 [ClawPool 受限任务接口](../docs/api.md)，由控制端指定节点与智能体。BullMQ 适合已有 Redis 的任务队列，Temporal 可以把提交、等待、查询放进可恢复的工作流。任选一种即可。连接器作为单独的 Node.js 进程运行，无需修改控制端数据库或 Mac 上的 Worker。

## 启动前

1. 在控制端配置 [受限集成](../docs/business.md) 并重启。推荐用 `INTEGRATIONS` 为每个入口设置专用令牌、智能体和候选设备列表。旧版单机入口仍可用 `INTEGRATION_TOKEN`、`INTEGRATION_PIN`、`INTEGRATION_AGENT`。确认候选节点已上线、允许接单且配置了对应智能体。演示模式不适用。
2. 在受信任的连接器主机安装 Node.js 24.2 或更高版本。进入项目的 `connectors` 目录。下面的所有终端均在此目录执行。
3. 安装本目录锁定的依赖并运行检查。首次运行需要访问 npm 仓库。

```sh
npm ci --ignore-scripts
npm test
docker compose config --quiet
umask 077
touch connector.env queue.env
chmod 600 connector.env queue.env
```

仅连接器 Worker 读取 `connector.env`，在安全编辑器中填入以下两项。远程控制端必须通过 HTTPS，HTTP 仅支持本机。令牌使用控制端配置的同一枚集成令牌，不要提供管理员或节点令牌。

```dotenv
POOL_URL=http://127.0.0.1:4310
INTEGRATION_TOKEN=替换成控制端的集成令牌
```

提交端和连接器 Worker 都读取 `queue.env`。使用本机 Compose 时可留空。若接入已有服务，可设置以下参数。

| 变量 | 默认值与用途 |
| --- | --- |
| REDIS_URL | `redis://127.0.0.1:6379/0`，远程使用 `rediss://用户名:密码@主机:端口/库编号`，账号密码按 URL 编码 |
| TEMPORAL_ADDRESS | `127.0.0.1:7233`，格式为 `主机:端口` |
| TEMPORAL_NAMESPACE | `default`，预先创建并授权 |
| TEMPORAL_TLS | 远程连接或使用 API 密钥时必须设为 `true` |
| TEMPORAL_API_KEY | 可选，使用 Temporal 服务颁发的密钥 |

控制端地址和身份只由连接器 Worker 决定。请严格限制 Redis 与 Temporal 的写入权限，能向该队列提交任务的人可以向指定智能体下达指令。任务正文会保存在 Redis 或 Temporal 工作流历史中。提交脚本只提取 `requestId` 和 `prompt`，不会发送任何配置令牌。请避免将秘密写入正文。生产环境请为不同信任域使用独立的 Redis 实例或 Temporal 命名空间。

## 使用 BullMQ

本机试用需要 Docker Compose。已有 Redis 时跳过第一行。连接器 Worker 持续运行，按 Ctrl+C 停止接单并等待在途任务结束。

```sh
docker compose up -d redis
npm run bull:worker
```

在另一个终端提交一个无敏感内容的示例。业务程序也可通过标准输入重定向 JSON 文件。

```sh
printf '%s\n' '{"requestId":"pilot-bull-01","prompt":"仅回复联调成功，不调用工具"}' | npm run --silent bull:submit
```

提交端输出 BullMQ 的 `jobId`。连接器最多同时处理 4 项，成功时输出 ClawPool 任务 ID 与状态。队列保留近期成功和失败记录，每类最多 1000 条，完成后按 24 小时的滞后清理策略回收。传输发生短暂故障时，队列最多尝试 3 次，带指数退避。详情见 [BullMQ 连接说明](https://docs.bullmq.io/guide/connections)。

## 使用 Temporal

已有 Temporal 服务时跳过第一行。默认本地开发服务在内存里保存历史，容器重启后历史丢失。生产部署使用独立持久化服务。

```sh
docker compose up -d temporal
npm run temporal:worker
```

在另一个终端提交任务。

```sh
printf '%s\n' '{"requestId":"pilot-temporal-01","prompt":"仅回复联调成功，不调用工具"}' | npm run --silent temporal:submit
```

在 [本机 Temporal 控制台](http://127.0.0.1:8233) 按返回的 `workflowId` 查找流程。提交与状态查询分别作为 Activity 执行，单次执行最多 20 秒，含重试至多 90 秒，每次 Activity 调用最多尝试 4 次。轮询间隔使用持久化计时器，等待期间不占用 Activity 执行槽。成功后工作流返回 ClawPool 任务 ID 和状态。参考 [Temporal 开发服务器说明](https://docs.temporal.io/cli/server)。

## 去重、排错与停止

- 提交端返回的是队列或工作流标识，实际执行情况在 ClawPool 查看。只有使用同一集成身份的入口共享请求号空间。同一逻辑操作使用相同的 `requestId` 与完全相同的正文。请求号由 1 到 64 个英文字母、数字、短横线或下划线组成，首位为字母或数字，正文上限为 16000 个 UTF-16 码元。
- 使用请求号与正文摘要生成稳定的外部队列 ID。队列保留期间重复提交可复用已有记录。ClawPool 以请求号为幂等键，保留原任务期间重放仅获取原任务 ID。同一请求号用于新正文时，连接器处理该请求会收到 HTTP 409。不要通过更换请求号绕过核查。
- 每隔 5 秒检查任务。每次提交成功后等待约 10 分钟。网络重试可能延长总时间。收到 `failed`、`review` 或 `cancelled` 时停止尝试。超时、停止连接器、终止外部工作流都不会取消已经创建的 ClawPool 任务。请先到控制台确认真实执行结果，避免重复操作。
- 401 表示控制端集成未启用或令牌错误。一直排队时检查指定节点、智能体名称以及是否暂停接单。结果正文只在 ClawPool 查阅，连接器不会将结果正文写入 Redis 或 Temporal 历史。
- `npm test` 使用内存数据库、真实 ClawPool HTTP 路由和 Temporal SDK 工作流打包，队列提交使用测试替身。测试不会启动容器、连接真实智能体或调用模型。实际联调需运行上面的无敏感数据示例。
- 本目录的 Compose 仅供本机开发，端口只绑定回环地址，服务未配置访问控制。只在可信主机运行。停止连接器后运行 `docker compose down` 可停止开发容器。Redis 数据卷仍保留，重启后可能继续消费未完成的任务。
