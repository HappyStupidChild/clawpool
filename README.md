# ClawPool

在多台 Mac mini 之间调度 OpenClaw 任务。每台 Mac 运行一个 Worker，声明可用的 Agent、能力标签和并发数。多台 Mac 可以提供同一个 Agent，同一台也可以同时处理多个任务。

**0.1 试点版** · 中文控制台 · Node.js 24.2+ · SQLite · 无需安装 npm 依赖

## 两分钟体验

```sh
node --version
node demo.mjs
```

在 macOS 上也可以双击「启动演示.command」。打开 [本机控制台](http://127.0.0.1:4311)，在「新建任务」选择 `main`，标签填 `report`，输入一条测试指令。只有 `mini-02` 声明了这个标签。几秒后点「详情」确认节点与结果。暂停该节点再次提交，任务将排队，恢复后自动领取。

演示模式只监听回环地址，模拟 3 个节点、9 个并发名额，数据仅存在内存。所有模拟节点采样同一台机器的负载。没有登录校验，请勿转发演示端口或输入敏感信息。按 Ctrl+C 停止。若端口已占用，可执行 `PORT=4321 node demo.mjs` 并打开新地址。

## 接入本机已配置的 OpenClaw

先选一个没有外发、支付和删除权限的测试 Agent。实际运行可能产生模型费用。不要把生产环境的管理令牌交给智能体。以下命令均在仓库根目录执行。

**第一个终端**。生成一次性初始配置并启动控制端。已有配置时跳过第一行。

```sh
node ops/init.mjs http://127.0.0.1:4310 mini-01
node --env-file=ops/server.env server.mjs
```

**第二个终端**。确认本机支持 `--message-file` 和 `--session-key`。将 `ops/mini-01.env` 的 `AGENTS=main` 改成实际允许的 Agent ID。使用桌面鼠标键盘时将 `SLOTS` 设为 1。

```sh
openclaw agents list
openclaw agent --help
node --env-file=ops/mini-01.env worker.mjs
```

打开 [管理端](http://127.0.0.1:4310)，使用 `ops/server.env` 中的 `ADMIN_TOKEN` 登录。确认节点上线后提交「仅回复联调成功，不使用工具」。检查任务详情中返回的文本。真实工作区、模型和凭据由原有 OpenClaw 管理。

**多机部署**。从一开始就用私有 HTTPS 地址生成配置，例如 `node ops/init.mjs https://pool.example.com mini-01 mini-02`。替换示例域名，每台 Mac 只拿到自己的节点配置。已有同机配置可更新节点文件中的 `POOL_URL` 并按部署说明扩容，无需重新初始化。不要复制整台控制端的工作目录。

## 运行方式

```mermaid
flowchart TB
  U[管理员] --> C[ClawPool 控制台与 HTTP API]
  P[可选的 Paperclip 工单] -->|受限令牌| C
  C --> D[(本机 SQLite)]
  A[Mac A · 2 并发] -->|心跳 / 领取 / 回传| C
  B[Mac B · 3 并发] -->|心跳 / 领取 / 回传| C
  A --> G[本机 OpenClaw · main / research]
  B --> H[本机 OpenClaw · main / writer]
  M[Prometheus] -->|可选| C
```

- **匹配**。节点必须在线、有空闲名额、未暂停且提供指定 Agent。可进一步要求一个标签或固定一台机器。未匹配的任务保留在队列中。优先级 9 最高，同级先到先调度。
- **负载**。新任务前 4.5 秒优先交给负载较低的候选节点，分数由已占用并发比例 60%、CPU 20%、内存 20% 组成。之后允许其他符合条件的节点领取，避免轮询延迟阻塞任务。并发上限由 Worker 与控制端共同检查。
- **失联**。节点约每 4 秒提交心跳，20 秒无心跳视为离线。领取任务时发放 45 秒租约，只有报告该任务的节点可续约，最长到任务超时后 30 秒。租约过期进入「待核查」，旧结果无法覆盖新尝试。请核查外部系统后再手动重试。
- **重试**。默认只执行一次。可为可重复的任务设置最多 3 次自动尝试，针对明确上报的失败。人工重试追加一次机会，执行次数累计。上次操作可能已经发生，系统无法保证外部动作只发生一次。取消仅限排队任务，暂停节点会让在途任务继续完成。
- **数据**。默认在 `data/clawpool.db` 持久化任务、输出和事件。界面显示最近 200 个任务和 200 条日志，可用任务 ID 查询更早的结果。单个输出最多 64000 字符。没有附件传输或跨机工作区同步。
- **边界**。这是单控制端、单管理员信任域的试点实现。所有节点必须受信任，节点自报的 Agent 和标签用于匹配，无法隔离部门权限。敏感部门应分开部署控制端、系统账号及网关。管理员可派发任意指令，请严格限制工具、模型和工作目录权限。数据库含任务原文和输出，需保护磁盘与备份并制定留存策略。

## 使用与扩展

| 需要 | 说明 |
| --- | --- |
| 多台 Mac、Docker Compose、Caddy HTTPS、启动服务及备份 | [部署手册](ops/README.md) |
| 并发数、Agent 白名单、浏览器及会话 | [Worker 手册](docs/worker.md) |
| 调度 API、业务系统和 Paperclip 接入 | [集成手册](docs/api.md) |
| 监控 | [Prometheus 示例](ops/prometheus.yml)，可作为 Grafana 数据源 |

调度和队列使用 Node 内置 SQLite 事务。独立运行不需要 Redis、BullMQ、Temporal 或 Paperclip。已有 LiteLLM 可作为各 OpenClaw 上游模型网关，模型预算在网关侧执行。此版本不含企业单点登录、部门权限审批、多控制端高可用、模型计费、自动安装技能或 Mac 设备管控。接入更多机器之前，先在两台目标 Mac 上实测。

## 开发和验收

```sh
node --test
```

测试使用本机回环端口、模拟 OpenClaw 子进程和模拟 Paperclip API，不访问模型。临时测试文件在项目内 `.local/tmp/`，测试结束清理。建议先验证同机派发，再验证两台 Mac 的各自 Agent、暂停恢复、断网核查和重复请求。记录每批任务的完成率、排队时间和内存压力，逐步增加 `SLOTS`，同机并发还会受到 OpenClaw 自身配置和上游限流影响。

参考 [OpenClaw 多智能体路由](https://docs.openclaw.ai/concepts/multi-agent)、[命令队列](https://docs.openclaw.ai/concepts/queue) 与 [安全边界](https://docs.openclaw.ai/gateway/security)。
