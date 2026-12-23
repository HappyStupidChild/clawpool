# 常驻值班助手评估

## 结论与落地顺序

**首选独立 OpenClaw 实例加 ClawPool 本地监测。** 现有 Mac 已部署 OpenClaw，项目已有探测、CLI 适配、故障隔离、结果核查和分批升级。另起独立配置、工作目录和运行身份，能复用这些能力，避免值班助手与生产智能体共享业务会话、模型密钥或授权。不要把值班角色加进普通接单列表。需要深入分析 Prometheus 告警时再评估 HolmesGPT。

1. 常规执行由 ClawPool 本机体检、Worker 心跳、自愈策略和通知链路负责。通过故障持续时间与重复次数判断是否升级告警。值班助手停机、模型不可达或额度耗尽时，仍要能发现和记录故障。
2. 值班助手按事件和交班时间工作，只处理白名单生成的结构化摘要。没有新事时不必持续调用模型。助手只负责关联异常、解释可能原因、建议下一步与提醒交接，无法授予权限或执行运维。
3. 单独的监测主机观察调度器入口和最近一次成功体检。整机断电时，本机 Docker、调度器和值班助手都可能停止。不要仅根据探针超时启动备用调度器。须先隔离旧主，避免重复派单。

## 八个候选的对照

统一核对后台触发、重启或失败行为、权限边界、现有环境复用、额外服务和运维专长。以下链接均指向审阅过的具体源码版本。只对 OpenClaw 进行了本机隔离 CLI 配置验证。其他候选依据源码和公开文档评估，未进行统一吞吐量、功耗、价格或可用率测试。

| 项目 | 与值班相关的机制 | 对 ClawPool 的适配判断 |
| --- | --- | --- |
| [OpenClaw](https://github.com/openclaw/openclaw/blob/012a4574c4f1eb233ebdcdf75fc0b4fcd9786c76/docs/automation/cron-jobs/how-it-works.md) | 本项目锁定版本的定时任务与运行历史保存在 SQLite，支持独立会话和[工具范围](https://github.com/openclaw/openclaw/blob/012a4574c4f1eb233ebdcdf75fc0b4fcd9786c76/docs/tools/multi-agent-sandbox-tools.md) | 作为值班助手首选。复用现成管理能力，必须与业务 Gateway 隔离，故障记录仍以平台为准 |
| [Go Bot](https://github.com/xyc999-ai/go-bot/blob/3021d3feb2a90213952dd6686c260721204d1ae7/internal/proactive/service.go) | 主动跟进与插件事件，待处理插件输入有内存上限 | 适合会话跟进。额外引入 Controller、Host、Redis 和事件桥接，默认部署涉及 Docker 管理接口 |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent/blob/c080d3496615cbee89c848b52b0157eb52354ed4/apps/docs/content/en/user-guide/features/cron.md) | 可设置漏跑补偿时间窗口，[单独的投递队列](https://github.com/NousResearch/hermes-agent/blob/c080d3496615cbee89c848b52b0157eb52354ed4/cron/delivery_queue.py)区分执行与送达 | 独立运行时的备选。引入第二套网关、身份、调度和投递管理，收益不足以支持目前切换 |
| [ZeroClaw](https://github.com/zeroclaw-labs/zeroclaw/blob/e2766f9b7d6a7f5f14a58b8b8ba196f2d64c2c5a/crates/zeroclaw-runtime/src/cron/scheduler.rs#L567-L596) | 启动时处理遗留锁，可通过配置追补过期任务或跳过 | 适合另建小型值班节点的备选。启动补跑机制不等于跨调度端互斥，需额外适配 |
| [nanobot](https://github.com/HKUDS/nanobot/blob/94034dd978ff7058797511d6b83880637ac661df/nanobot/cron/service.py) | 定时服务提供文件锁、检查并发限制和持久化时间恢复 | 可做单机提醒。设备权限、审批与故障核对仍需接入 ClawPool |
| [PicoClaw](https://github.com/sipeed/picoclaw/blob/bbf6893ca7afad27f1d00a0f5a45982a549c6ed6/pkg/heartbeat/service.go) | 周期心跳与[持久化计划](https://github.com/sipeed/picoclaw/blob/bbf6893ca7afad27f1d00a0f5a45982a549c6ed6/pkg/cron/service.go) | 可评估用于简单边缘提醒。独立健康探针不依赖模型，更适合入口可达性检查 |
| [NanoClaw](https://github.com/nanocoai/nanoclaw/blob/b0137b463349acad0c51bcc3d1013f0aa6fee645/docs/scheduled-tasks.md) | 群组独立任务会话，前置脚本连续失败有退避与暂停 | 值得借鉴失败预算。需另建会话与投递边界，脚本自动暂停不能代替故障升级 |
| [HolmesGPT](https://github.com/HolmesGPT/holmesgpt/blob/8b4a82dc1d4572c591f48543806b1a92c4632294/docs/walkthrough/investigating-prometheus-alerts.md) | 专用 SRE 工具，能关联 Alertmanager 告警和 [Prometheus 数据](https://github.com/HolmesGPT/holmesgpt/blob/8b4a82dc1d4572c591f48543806b1a92c4632294/docs/data-sources/builtin-toolsets/prometheus.md) | 集中监控规模扩大后优先试用。需单独约束指标查询和数据范围，不承担业务重试与主备接管 |

## 隔离配置的验证边界

本项目锁定的 OpenClaw 源码版本为 2026.12.16。本次使用本机 2026.12.18 CLI 的隔离 HOME 检查[独立示例](../observability/observer.example.json)，采用 agents.entries 和独立工作区。配置文件只用于隔离检查，不能覆盖现有 Mac 的生产配置。没有绑定外部通道、填写密钥或启动真实模型。

运行 `node qa/observer-policy.mjs` 复核。检查项包括配置校验、独立智能体枚举、始终使用沙箱、无宿主业务工作区挂载、提权关闭和工具范围。实测该版本仅设置沙箱允许列表时还列出 view_image，显式禁止后只列出 session_status。此结果只能证明 CLI 对策略的解析，尚不能证明所有运行时工具与网络都已隔离。正式启用前需在独立操作系统身份下核对网络、模型费用、数据留存和实际可调用工具。

## Go Bot 进一步核查

[GitHubDaily #1517](https://github.com/GitHubDaily/GitHubDaily/issues/1517) 介绍了 Go Bot 的主动跟进和个人记忆。评估使用 [xyc999-ai/go-bot 的 3021d3f](https://github.com/xyc999-ai/go-bot/tree/3021d3feb2a90213952dd6686c260721204d1ae7)。查阅了该提交的源代码、部署文件、许可证和测试源码，未运行 Go Bot 代码或向外发送设备数据。

| 核对项目 | 发现与落地建议 |
| --- | --- |
| [授权](https://github.com/xyc999-ai/go-bot/blob/3021d3feb2a90213952dd6686c260721204d1ae7/LICENSE) | 该仓库标注 MIT，版权归 Go Harness contributors。若以后分发其代码，保留相应版权与许可文本。本次没有把 Go Bot 代码或镜像编入 ClawPool |
| [运行构成](https://github.com/xyc999-ai/go-bot/blob/3021d3feb2a90213952dd6686c260721204d1ae7/docs/architecture.md) | Controller、账号 Host 与 Redis 各有独立状态。建议单独部署和分配服务账号，避免与调度器共用故障域 |
| [事件处理](https://github.com/xyc999-ai/go-bot/blob/3021d3feb2a90213952dd6686c260721204d1ae7/internal/proactive/service.go#L176-L199) | 当前待交付插件事件暂存在运行进程，达到 64 个时可拒绝新事件。不能把接收成功视为持久化或处理完成。以 ClawPool 事件库为准，重启后重新核对未关闭事件 |
| [插件接入](https://github.com/xyc999-ai/go-bot/blob/3021d3feb2a90213952dd6686c260721204d1ae7/docs/plugin-proactive-events.zh-CN.md) | 上游记录了 GitHub PR 和 Gmail 原生事件路径。对接业务告警仍需专用插件或桥接服务。不能假定存在通用告警 Webhook |
| [主动服务 API](https://github.com/xyc999-ai/go-bot/blob/3021d3feb2a90213952dd6686c260721204d1ae7/docs/api.md#L506-L522) | 默认关闭，需要可选模型与运行中的 Host。保存偏好和实际应用可能不同。应分别观测启用状态、最近成功时间与错误，不能依赖定时触发来保证秒级响应 |
| [默认 Compose](https://github.com/xyc999-ai/go-bot/blob/3021d3feb2a90213952dd6686c260721204d1ae7/compose.yaml) | Controller 挂载 Docker 套接字。参考 [Docker 守护进程权限说明](https://docs.docker.com/engine/security/#docker-daemon-attack-surface)，不建议让第三方助手控制生产 Docker 引擎。按需部署在独立虚拟机或独立主机，固定镜像版本与摘要 |

## 权限边界与验收

1. 先在调度端本地归并故障。归并依据包括事件类型、资源范围、首次发生时间和恢复时间。将持续故障与短时抖动分开。按确认、恢复、复发记录处理过程，保留管理员原有操作入口。
2. 异机监测统一入口及报告新鲜度。同一台 Mac 上的容器无法在宿主机关机后继续汇报。异机探针失败只代表从该处无法访问，单次失败不能触发接管、重派或重启。
3. 仅在批准后让助手读取脱敏摘要。建议字段为事件号、类别、严重程度、持续时间、最近一次检查、计数及操作建议。排除接入码、凭据、IP、坐标、任务内容、文件、会话、完整日志和原始终端输出。助手的结论附上事件号，作为建议展示。保留误报标记与人工接管。
4. 确定性修复沿用授权、次数上限、冷却时间与事后核验。跨机切换、重试对外写入、批量升级、改权限、恢复快照和删除数据仍由管理员确认。禁止把告警、模型回复或第三方消息解释为可执行命令。
5. 若后续接入 Go Bot，先用隔离样例验证重复通知、超过 64 条的突发、Host 重启、模型超时、通知丢失、跨账号隔离和敏感信息过滤。再以只读模式观察一个完整值班周期，统计漏报、误报、响应时间和摘要成本。任一异常都可断开助手，保持基础监测与报警正常。

本评估不代表已经启用 Go Bot、部署异机探针或完成 24 小时无人值守验收。

## 参考 dot 的值班体验

参考 [OpenAI 的 dot 使用指南](https://help.openai.com/en/articles/20001530-getting-started-with-your-dot) 和[企业权限说明](https://openai.com/business/dots/)。以下为交互与验收目标。本版提供选型报告和隔离配置样例，尚未启用对话运维。

- 在对话里交代目标、适用设备、频率和完成条件。关掉网页后继续跟踪。再次打开能看到上次进度、下一次检查、阻塞原因和需要管理员决定的事项。
- 管理员可查看、修改、暂停、恢复或结束长期任务。值班记录保留处理人、依据、影响范围、执行结果和复查情况。
- 对话中明确要求记住的偏好应可查看和删除，区分个人偏好与集群配置。删除偏好不改写审计历史。
- 权限按设备和能力勾选，可区分禁止、逐次确认和预授权。对话可以提出修改，管理员确认后重新验证身份、原权限版本和设备范围。撤权后未执行的计划也要重新核对。
- 支持人接管事件，接管期间暂停对应自动操作。外部内容和模型输出只提供事实或建议。不得据此自行扩大权限。
