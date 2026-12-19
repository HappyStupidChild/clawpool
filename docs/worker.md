# 让一台 Mac mini 同时服务多个 Agent

每台 Mac 运行一个 ClawPool Worker。它主动连接调度器，汇报本机负载、领取任务并调用本机的 OpenClaw CLI。无需把 OpenClaw Gateway 端口开放给调度器。部署后先检查[自动发现、远程管理权限和备份](worker-management.md)。

## 接入第一台 Mac

从干净的执行机包开始时，建议使用[单行配置与接入预检](worker-quickstart.md)。以下步骤适用于手工维护配置的部署。

1. 在执行机安装 Node.js 24.2 或更高版本，用平时运行 OpenClaw 的 macOS 用户登录。
2. 检查下列命令，确认 Gateway 和目标 Agent 已配置。适配器按 OpenClaw 2026.12.14 的 CLI 参数实现，需要 `--session-key`、`--message-file -`、`--json` 和 `--timeout`。老版本缺少这些参数时请先评估升级。
3. 参考[部署说明](../ops/README.md)生成并安全传输本机自己的配置文件。不要把控制端的 `server.env` 复制到执行机。
4. 从项目根目录启动 Worker，在控制台确认节点在线。

```sh
node --version
openclaw --version
openclaw gateway status
openclaw agents list
openclaw agent --help
chmod 600 ops/mini-01.env
node --env-file=ops/mini-01.env worker.mjs
```

内网 CA 未加入系统信任列表时，请按[部署说明](../ops/README.md)设置 `NODE_EXTRA_CA_CERTS`，保留 TLS 验证。Worker 拒绝重定向。

首次联调可派发“仅回复联调成功”给一个限制了工具权限的专用 Agent。真实 Worker 会调用模型，可能产生费用。请核对结果中的节点、Agent 和返回文本。用 Ctrl+C 停止领取新任务并等待已领取任务上报结束。

## 按执行机调节并发

| 配置 | 用途 |
| --- | --- |
| `POOL_URL` | 控制端的 HTTPS 根网址。HTTP 仅允许本机回环地址 |
| `WORKER_ID` | 每台 Mac 唯一，例如 `mini-01`，与调度器注册名一致 |
| `WORKER_TOKEN` | 本机专用随机令牌，由部署脚本生成，勿与其他节点共享 |
| `AGENTS` | 本机允许调用的 OpenClaw Agent ID，逗号分隔，默认 `main` |
| `TAGS` | 本机能力标签，逗号分隔，例如 `web,finance`，默认空 |
| `SLOTS` | 整台机器的任务并发上限，范围 1 到 64，默认 2 |

以上标识符请用 1 至 64 个英文字母、数字、短横线或下划线，首位用英文字母或数字。请在每台机器上只启动一个使用该身份的 Worker。环境文件的修改需重启后生效。

例如，已在 OpenClaw 注册 `research`、`editor` 和 `reviewer` 三个 Agent 的机器，可设置以下三行，最多并行执行两个任务。这个上限覆盖所有 Agent，允许两个任务都交给相同的 Agent。

```ini
AGENTS=research,editor,reviewer
TAGS=web,report
SLOTS=2
```

- 可以在多台机器配置相同的 Agent ID。调度器可选择符合要求的空闲机器。各机的配置、账号、技能和工作区仍在本地，需要另行同步。
- 从小并发开始，结合内存压力、模型限流、排队时间与实际吞吐量逐步调整。共享前台桌面、鼠标和键盘的任务建议设 `SLOTS=1`。
- CPU 采用两次采样间的繁忙时间比例。macOS 内存占用估值扣除了可回收的文件缓存，可能与“活动监视器”不同。其他系统或 `vm_stat` 不可用时按 OS 空闲量估算。

## 执行和故障处理

每个任务使用独立会话键 `agent:<Agent ID>:clawpool:<任务 ID>`。正文由标准输入传给 [OpenClaw CLI](https://docs.openclaw.ai/cli/agent)，命令行禁用 shell，不附加 `--deliver`。Worker 上报文本结果和可用的模型用量，超过 64,000 个 UTF-16 代码单元的文本会带截断标记，CLI 原始 JSON 超过 4 MiB 时上报结果不确定。Worker 不会转发原始错误日志或自身令牌。请提前在本机配置 OpenClaw Gateway 及模型授权。

Worker 使用独立心跳续租，网络异常期间暂停新任务。连续失联约半分钟后请求终止本机 CLI。收到控制端明确的续租失败通知时，只有任务 ID 和租约都匹配的本地执行才会收到中止请求。任务超时、断线或进程退出时，Gateway 端操作仍可能继续。

### 结果不明与回传重试

- 未能启动、启动前检查不通过或正常退出且明确报告执行失败时，按失败策略处理。启动后超时、异常退出、返回内容过大、损坏或缺少可识别结果时，Worker 将结果标为不确定。默认转入待核查。只有任务明确允许重复执行、还有可用次数并通过授权核对时，调度器才会自动重新排队。
- 临时网络故障只重传原结果。首轮通常在结果产生后 45 秒内最多发起 16 次上传，单次请求最长 4 秒。收到明确拒绝后会停止首轮重试。正常关闭会唤醒等待中的上传，做最后一次回传。
- 正式 Worker 默认先写入[加密回传队列](delivery.md)，重启后仍能补传。每个身份上限 256 条，写入满 24 小时后下次访问会清理过期项。选择 `WORKER_OUTBOX=0` 后未确认结果只保存在进程内。进程过早退出或网络长期不可达时，请从[设备任务追踪](tracking.md)核查原机和业务系统。对于会产生业务副作用的任务，请保持一次执行并关闭重派。

会话彼此分开，但仍可能使用同一工作目录、浏览器或系统账号。标签用于匹配能力，不提供访问隔离。**可以向调度器提交任务的人也可能通过 Agent 的工具访问执行机。** 为节点分配专用低权限用户，限制 Agent 工具和网络访问，不同信任域使用独立 Gateway 和系统账户。文件系统权限需保护本机环境文件，避免同一账号下未受限的工具读取令牌。涉及外部写入的工作请在目标系统中配置幂等校验与审批。参考 [OpenClaw 安全指南](https://docs.openclaw.ai/gateway/security)。

## 快速排查

| 现象 | 检查顺序 |
| --- | --- |
| 心跳 HTTP 401 或 403 | 核对节点 ID、对应令牌以及控制端是否已重载配置 |
| 心跳连接异常 | 检查内网域名、证书链、控制端端口和反向代理 |
| 节点在线但无任务 | 检查 Gateway 健康、发现列表与本机 AGENTS、控制端策略的交集、暂停状态和可用并发 |
| 无法启动 OpenClaw | 在同一个 macOS 账号下检查 `command -v openclaw` 和服务的 PATH |
| CLI 执行异常 | 检查 `openclaw gateway status`、模型授权、CLI 支持的参数及本机 Gateway 日志 |
| HTTP 409 | 核实任务是否已经过期、已被处理或节点存在重复实例 |
