# 监控与模型网关

这两个 Compose 项目可以独立使用。所有命令均在仓库根目录执行，使用 Node.js 24.2+ 和支持环境变量来源 secrets 的 Docker Compose。部署前请核对镜像版本、架构和企业允许的上游模型。脚本只创建缺失的配置文件，不会改动 ClawPool 或 OpenClaw 配置。

## Prometheus 与 Grafana

前提是同一台 Docker 主机上已按 [调度器部署说明](../ops/README.md) 运行 `ops/compose.yaml`。Prometheus 通过 Docker 内网访问 `pool:4310/metrics`。若调整过 Compose 项目名，将实际网络名写入 `observability/monitor.env` 的 `POOL_NETWORK`。直接运行原生调度器时可参考 [独立采集配置](../ops/prometheus.yml)。

1. 若 `ops/server.env` 中已配置独立的 `METRICS_TOKEN`，复用该令牌并生成 Grafana 初始密码。

   ```sh
   node --env-file=ops/server.env observability/setup.mjs monitor
   ```

   如尚未配置，以上命令会为监控端生成新令牌。将 `observability/monitor.env` 中的 **METRICS_TOKEN 一行** 加入 `ops/server.env`。确认没有重复定义，暂停节点并等待当前任务结束，然后按原部署方式重新创建调度器容器，使环境变量生效。请勿复用管理令牌。

2. 启动监控。两个凭据将分别挂载到对应的容器中，Prometheus 使用 Bearer 认证。避免直接输出完整 Compose 配置。

   ```sh
   docker compose --env-file observability/monitor.env -f observability/compose.yaml config --quiet
   docker compose --env-file observability/monitor.env -f observability/compose.yaml up -d
   docker compose --env-file observability/monitor.env -f observability/compose.yaml ps
   ```

3. 打开 [本机 Grafana](http://127.0.0.1:3000)，以 `admin` 和 `GRAFANA_PASSWORD` 首次登录。打开 [节点与队列](http://127.0.0.1:3000/d/clawpool-fleet)。每 15 秒采样，保留 15 天。若首个面板显示失败，请核对 Docker 网络、调度器服务名和指标令牌。在 Explore 中查询 `up{job="clawpool"}` 应为 1。

Grafana 密码文件仅控制初始化，后续改密请通过 Grafana 管理界面操作。升级现有监控部署时请使用上面的 Compose 命令重新创建监控容器，以挂载新增规则文件。不要把 Grafana、Prometheus、`/metrics` 或调度器内部端口直接映射到公网。

### 值班视图与告警

[Prometheus 配置](prometheus.yml)每 15 秒采集和评估一次[告警规则](clawpool.rules.yml)。Grafana 首页的 41 张面板展示 37 条规则的告警状态、设备与队列、定时派单、Worker 版本与心跳、审批、快照、结果回传、用量完整度和部门月预算。在 Grafana 的 Explore 选择 ClawPool 数据源，输入 `ALERTS{alertname=~"ClawPool.*"}` 查看详情。`pending` 表示条件尚未持续到触发时长，`firing` 表示已触发。Grafana 读不到数据时，请先排查采集状态，不能仅凭触发数为零判定系统正常。

**默认只提供本机看板和 Prometheus 告警状态。** 外部通知需要企业的 Alertmanager 和已获准的值班通知渠道。按 [Prometheus 的 Alertmanager 配置](https://prometheus.io/docs/prometheus/latest/configuration/configuration/#alertmanager_config)向 `prometheus.yml` 增加 `alerting.alertmanagers`，设置可达的目标、企业认证和 TLS。按 `alertname`、`instance`、`kind` 分组，配置 `critical` 和 `warning` 的接收人。上线前在测试环境演练触发、送达和恢复。监控主机自身停机须由独立的外部监测发现。

| 告警名省略 `ClawPool` 前缀 | 默认触发条件 | 值班处理 |
| --- | --- | --- |
| `ScrapeFailed`、`MetricsMissing` | 目标失联 1 分钟，或采集成功但最长排队时间、定时派单关键指标、重派次数、回传积压、补传次数、用量、部门预算、Worker 版本或心跳的分类指标缺失 2 分钟 | 检查控制端健康、Docker 网络、指标凭据和版本。不要将凭据写入查询参数 |
| `AllOffline`、`PartialOffline` | 已登记设备全部离线 1 分钟，或有设备在线且曾上报过心跳的设备离线 5 分钟 | 比对维护计划、Worker 心跳和 VPN。空集群不会触发全离线 |
| `AwaitingHeartbeat` | 有设备在线时，另有设备持续 15 分钟等待首次心跳 | 检查新接入设备的 Worker 是否已启动，核对控制端地址和网络。全部离线时由 `AllOffline` 统一提示 |
| `WorkerHeartbeatRejected` | 连续 30 秒有设备满足下方的持续被拒条件 | 在「节点管理 → 接入诊断」筛选「近期拒绝」，核对具体原因、时间与本机进程。设备在线时也可能有另一实例被拒 |
| `WorkerVersion` | 连续 15 分钟存在版本与控制端不一致或未报版本的 Worker | 在验收报告中核实版本和升级计划，更新后等待新心跳。期间可能发生多台设备交替不一致 |
| `NoCapacity`、`QueueDelay` | 有排队任务且无余量 2 分钟，或最长等待超过 5 分钟并持续 1 分钟 | 从任务详情检查目标范围、岗位、技能、桌面锁和限额。避免重复提交 |
| `ScheduleDelay` | 启用中计划的最长处理延迟超过 60 秒，且该条件持续 1 分钟 | 检查控制端时间同步、调度日志和到期积压，先查是否已创建任务 |
| `ScheduleReview` | 有计划待复核，持续 1 分钟 | 在「定时派单」筛选待复核计划。核对授权、最近任务和实际执行结果，由创建人决定是否恢复 |
| `ScheduleSkipped` | 近 24 小时到期的计划出现跳过记录 | 检查是否错过 10 分钟派单窗口，或上次任务尚未结束。核对剩余次数和实际业务需求 |
| `ScheduleExpired` | 近 24 小时到期的定时任务出现排队过期记录 | 检查设备与智能体可用性、指定范围和排队压力。核对过期记录与下一次派单时间，避免重复操作 |
| `Review` | 任务、运维或流程存在待核查记录 1 分钟 | 先查实际执行结果，再按权限结案。状态不明时不要重派、重启或自动审批 |
| `UncertainReplay` | 近 24 小时至少发生 1 次结果不明后自动重派，在下一次规则评估时告警 | 从任务详情打开「执行轨迹」，逐次核对实际业务记录，确认是否重复执行。后续成功仍需核查此前尝试 |
| `DeliveryFault` | 执行机报告回传故障，在下一次规则评估时触发紧急告警 | 进入集群概览的「查看回传」，检查设备日志、存储和权限。保留原文件，避免丢失待回传记录 |
| `DeliveryBlocked` | 有执行机因恢复回传暂停接单，持续 2 分钟。已报告回传故障的设备另行告警 | 检查执行机与调度器的连接，等待补传完成并核对是否恢复接单 |
| `DeliveryBacklog` | 最早待回传结果等待超过 5 分钟，且该条件持续 1 分钟 | 对照设备上次心跳与最早待传时间，检查网络及设备时钟，避免重复派单 |
| `LateReports` | 近 24 小时控制端至少收到 1 次补传，在下一次规则评估时告警 | 从「补传结果」进入对应执行轨迹，核对业务记录及是否已重派。仅管理员可主动读取原文，每次读取单独审计 |
| `UsageMissingRate` | 最近 24 小时的回传中有缺少单价的记录，持续 5 分钟 | 核对任务领取时的模型单价和缓存费率。新价格只影响之后领取的任务 |
| `UsageIncomplete` | 最近 24 小时有回传缺少完整用量，持续 5 分钟 | 核对执行端上报的用量字段、模型网关和供应商用量记录 |
| `UsageUnreported` | 最近 24 小时结束的执行仍有未回传记录，持续 5 分钟 | 核对心跳、执行轨迹和补传队列。不要为消除告警重复执行任务 |
| `UsageInvalid` | 最近 24 小时有计价溢出或记录状态异常，下一次规则评估时告警 | 检查费率单位、异常用量和账本记录。将受影响记录单独核对 |
| `BudgetWarning` | 连续 5 分钟有部门达到当月预算预警线但尚未达到上限 | 在控制台查看部门预算，核对剩余额度和后续任务安排 |
| `BudgetExceeded` | 有部门达到或超过当月预算上限，在下一次规则评估时触发 | 核对用量和部门预算，联系负责人决定是否调整。调度器继续派单 |
| `BudgetIncomplete` | 连续 10 分钟有部门缺少核算预算所需的数据 | 在月报和执行轨迹中核对缺少的单价、用量或回传，检查补传队列 |
| `AppApproval`、`OperationApproval` | 应用等待超过 5 分钟，或发现待审批的运维请求 | 分别在应用接入和运维审批中核对调用方、目标和有效期 |
| `TLSCertificateRenewal` | 原生 HTTPS 证书仍有效，剩余时间大于 7 天且不超过 30 天 | 安排续签及更新窗口 |
| `TLSCertificateUrgent` | 证书仍有效，剩余时间不超过 7 天 | 立即续签，确认入口已加载新证书 |
| `TLSCertificateExpired`、`TLSCertificateNotYetValid` | 控制端时间达到或晚于到期时刻，或早于生效时刻 | 核对控制端时间和证书有效期，必要时更换证书 |
| `SnapshotFailed`、`SnapshotOverdue` | 最近一次快照失败，或启用后缺失、超过两个配置周期、时间戳超前且持续 5 分钟 | 核实磁盘、目录权限、时间同步和最近可恢复备份。失败期间抑制重复的过期告警 |
| `BlueprintDrift`、`BlueprintUnavailable` | 关联目标的配置或技能偏差持续 5 分钟，或无法应用持续 10 分钟 | 在「岗位方案」对比偏差，核对智能体、技能、设备和有效权限后再决定是否修复 |
| `SnapshotDisabled` | 内置定时快照关闭 30 分钟 | 确认是否采用受控外部备份和恢复演练。仅在确有替代方案时按环境调整规则 |

- `clawpool_uncertain_replays_24h` 是全库滚动计数，按控制端将结果不明的执行重新排队的时间统计。失联、超时或 Worker 报告结果不明后自动重派均计入。一次任务重派两次即计 2 次。明确失败后的重试、人工重试和仅转入待核查的记录不计入。
- 统计包含已注销设备的执行轨迹。任务后续成功或设备下线均不清除旧记录，最后一条记录移出 24 小时窗口后告警解除。旧版本未记录的尝试无法补计。看板无指标时先检查采集和版本，数值归零也不能证明所有业务结果已核实。
- `clawpool_blueprint_agents` 只提供集群计数。`state="assigned"` 为关联总数，`drift` 为策略或技能有偏差的数量，`unavailable` 为目前无法应用的数量。后两者会重叠。仅暂停本身不会计为偏差或不可应用。详见[岗位方案](../docs/blueprints.md)。
- 指标接口使用 [Prometheus 文本格式 0.0.4](https://prometheus.io/docs/instrumenting/exposition_formats/)，可用 `promtool check metrics` 检查临时测试数据。请勿把授权头或真实企业指标复制到外部工具。
- 采集只含聚合数、固定分类与既有节点 ID。不要用姓名、邮箱或密钥作为节点 ID。令牌只授予指标采集程序。Prometheus 的历史样本在保留期内仍可能含已注销设备 ID。
- `clawpool_worker_versions` 按已登记设备分类，四项互斥。`current` 表示最近上报版本与当前控制端相同，`mismatch` 表示版本不同，`unknown` 表示收到心跳但缺少有效版本，`unseen` 表示尚未收到首次心跳。离线时保留最近的版本信息，灾备恢复后重新等待心跳。指标中不含版本号。Worker 版本一致仍需核对 OpenClaw、模型和试单结果。
- 已登记数量含静态配置和已完成注册的动态设备。未领取的接入码不计入。首个心跳到达前按离线统计。注销或移除配置后，该节点不再产生新样本。CPU、内存图仅展示在线时段，全离线时图中没有新点，节点数与可用槽位仍为零。
- 可用槽位计入节点及岗位并发上限，排除离线、暂停、维护、未就绪设备。具体任务还受技能、授权、绑定和桌面锁限制。有空位也可能排队。
- 任务状态统计覆盖完整数据库。失败数是仍处于该状态的历史记录数。最长等待从**本次**进入队列算起，审批、重试前的等待另计。待核查流程可能包含同一条待核查任务，不能把这两个数相加。采样间隔内完成的短请求可能不进入指标，审计以控制台为准。
- 快照成功时间来自调度器事件，灾备恢复后必须重新产生成功记录。告警只核查内置任务记录，不能发现备份文件后续被删除或异地副本失效，仍需独立校验和定期恢复演练。

### 核对原生 HTTPS 证书

在 Grafana 的 Explore 查询 `clawpool_tls_certificate_remaining_seconds{job="clawpool"} / 86400`，按 `instance` 和 `kind` 查看各入口剩余天数。负数表示已过期。每次采集以控制端时钟为准，按秒判断，避免天数取整导致误判。同一实例的同一个入口每次评估最多触发一条证书告警。30 天提醒为 `warning`，其余三种为 `critical`。

- `kind` 仅有 `worker`（执行机）、`app`（第三方应用）、`mobile`（手机管理）。多个入口共用一张证书时分别报告，指标中没有监听地址、文件名、指纹或密钥。
- `clawpool_tls_certificate_not_before_timestamp_seconds` 和 `clawpool_tls_certificate_not_after_timestamp_seconds` 分别为当前加载的叶证书生效和到期时间，单位为 Unix 秒。`clawpool_tls_certificate_valid` 从生效时刻起为 1，到期时刻起为 0，尚未生效时也为 0。客户端对主机名、信任链和设备时间的检查仍须单独完成。
- 未启用的入口、演示环境和外部代理终止的 TLS 没有对应样本。请在代理侧独立监测证书。控制端启动时会拒绝有效期外的证书。若启动失败，请结合 `ScrapeFailed` 和启动日志排查。
- 更换磁盘上的证书后，按部署流程重启控制端，再检查新到期时间和告警恢复情况，并从对应客户端完成[证书核验](../docs/access.md#证书核验)。仅替换文件不会改变正在服务的证书。

### 排查 Worker 心跳被拒

Grafana 的「执行机心跳 · 近 30 分钟被拒设备」按已登记设备计数。每台设备只看最近一组通过认证后被拒的心跳。监控指标 `clawpool_worker_heartbeats` 仅上报以下三种 `state`，不附带设备 ID、进程标识、版本号、指纹、拒绝原因或错误原文。

| `state` | 计入条件 |
| --- | --- |
| `recent` | 距上一次拒绝不足 30 分钟，包括此后已恢复和仍待核对的设备 |
| `repeating` | 同一实例因同一原因连续被拒，首尾相隔至少 60 秒，相邻拒绝间隔不超过 30 秒，最近一次拒绝距今不足 30 秒，仍未恢复 |
| `recovered` | 该次被拒的实例随后成功上报心跳。设备当前是否在线和是否可接单需另行核实 |

后两类都计入 `recent`。Worker 升级后在旧实例最后一次心跳的 20 秒保护期内短暂重试，通常只会留下近期记录。若 `repeating` 持续高于零 30 秒，Prometheus 按调度器发出警告，期间可能有不同设备交替满足条件。告警解除也可能因为设备停止重试。请在「接入诊断」确认同一实例恢复，再做投产检查。

这些记录保存在控制端进程内，设备注销、最后一次拒绝满 30 分钟或控制端重启后清除。未通过认证、网络不通或证书错误均可能没有记录，应结合「未报到」、离线告警和执行机窗口排查。升级监控规则前先升级控制端，否则缺少新指标的旧版本会触发 `ClawPoolMetricsMissing`。

### 核对部门月预算

Grafana 的「部门预算 · 覆盖与数据完整度」和「部门预算 · 本月预警与上限」展示当前部门数。每月按上海时间（`Asia/Shanghai`）从 1 日零点重新统计。指标 `clawpool_budget_departments` 仅包含四种固定的 `state`，不向监控系统发送月份、部门名称、额度、金额或 Token 用量。

| `state` | 部门数的含义 |
| --- | --- |
| `configured` | 本月已设置美元或 Token 额度的部门 |
| `warning` | 已知用量达到预警线，所有已配额度都尚未达到上限 |
| `exceeded` | 已知用量达到或超过至少一项上限，等于上限也算 |
| `incomplete` | 已配置的至少一项额度缺少完整的核算数据。只设置 Token 额度时，缺少价格本身不会计入 |

预警和达到上限互斥。同一部门出现数据缺口时，已知部分也可能触发预警或达到上限，因此不能将三项相加。告警按控制端聚合，持续时间内可能由不同部门先后满足条件。若本月没有配置预算，四项均为零。缺少指标时请先检查控制端版本和采集状态。

预算摘要最多缓存 30 秒，打开当月预算面板或保存配置可刷新摘要。Prometheus 在下一次采集时更新读数。**预算告警仅作提醒，派单和模型调用照常进行。** 请进入控制台核对部门和[月报](../docs/accounting.md)，再决定是否调整。LiteLLM 虚拟密钥的预算按网关自身规则独立执行。

### 核对用量完整度

Grafana 的「用量回传」和「用量待核对」面板按执行次数统计最近 24 小时的记录。同一任务被领取两次会有两次执行。指标 `clawpool_usage_24h` 仅按固定的 `state` 分类，不向监控系统发送金额、单价、模型、部门或任务标识。

| 分类 | 如何解读 |
| --- | --- |
| `priced` | 领取时的计价信息足以估算本次费用。单价为零且明细完整也属于此类 |
| `legacy` | 旧记录没有领取时的账本快照，无法按当时的配置核价。升级后可能暂时可见，默认不单独告警 |
| `missing_rate` | 已收到回传，缺少所需的计价信息 |
| `incomplete_usage` | 已收到回传，用量明细不足以计价 |
| `overflow`、`other` | 计价结果溢出，或账本记录存在无法识别的状态 |
| `unreported` | 执行已结束，控制端尚未收到对应执行次数的回传。执行中的任务不计入 |

已回传的记录按控制端收到结果的时间统计，未回传按执行结束时间统计。收到补传后，对应次数会从未回传中移除，按补传到达时间归入已回传分类。若后续尝试成功，较早的未回传记录仍需核查。缺失和异常记录不能作为零费用处理。

用量回传监控采用滚动时间窗口，月报采用指定时区的自然月。旧记录移出窗口或收到迟到的回传都会改变读数。请在[用量统计](../docs/accounting.md)核对月报和供应商账单，避免直接累加监控样本。

### 核对定时派单

先在「定时派单 · 计划与积压」查看启用数、待复核数和到期积压。**到点却没有生成任务**时，查看最长处理延迟及跳过记录。**已生成任务却迟迟未执行**时，查看排队、容量及过期记录。控制端每次采集只读数据库，采集本身不会派单或取消任务。

| 指标 | 如何解读 |
| --- | --- |
| `clawpool_schedules` | 按计划当前状态分类。`active` 已启用，`paused` 已暂停，`review` 待复核，`finished` 已结束，`archived` 已归档。计划结束后，最后一次任务仍可能在执行。灾备恢复将原有启用、暂停及待复核计划归档 |
| `clawpool_schedule_due` | 已到派单时刻、尚未处理的启用中计划数。它包含在 `active` 中，同一计划错过多个时点也只计一次 |
| `clawpool_schedule_oldest_seconds` | 从最早的未处理派单时刻算起的秒数。无积压时为 0。任务创建后的等待时间由 `clawpool_queue_oldest_seconds` 统计 |
| `clawpool_schedule_runs_24h` | 计划到期时刻落在最近 24 小时内的触发记录，按当前结果分类。跳过和排队过期单列，其他按关联任务状态统计。每条记录只属于一个分类 |

跳过的时点计入计划次数，`skipped` 表示未创建任务。夏令时跳过的当地时刻不会生成触发记录。`expired` 仅统计排队满 30 分钟仍未领取而被自动取消的任务，人工撤回或恢复时取消的任务归入 `cancelled`。任务已领取后跨过排队时限不会计为过期。任务结果不确定时，在触发记录中计入 `review`，与计划自身的待复核状态分开处理。`other` 表示缺少关联任务或无法识别任务状态，请核对数据库和版本。

滚动窗口以控制端时间为准，包含两个边界。计划归档后仍会保留窗口内的触发记录。早于窗口的记录即使刚处理也不计入，请结合计划详情核查停机期间的遗漏。缺少定时派单指标时，先检查控制端版本和计划模块是否已加载。指标只提供固定分类的全群汇总，不含创建人、计划名称、指令、跳过原因、计划或任务编号。

### 核对结果回传

先看「结果回传 · 执行机状态」。`clawpool_delivery_nodes` 只使用固定的 `state` 分类。`reported` 表示已上报，`unknown` 包含尚未发送心跳或未提供回传状态的执行机。`blocked` 统计因回传问题暂停接单的设备，其中 `fault` 表示已报告故障。两者有重叠，不能相加。回传告警按调度器汇总，需在控制台核对具体设备。

| 指标 | 如何解读 |
| --- | --- |
| `clawpool_delivery_pending` | 执行机最近一次上报的本地待回传结果条数之和。未知设备不计入，数值为零时也要核对 `unknown` |
| `clawpool_delivery_oldest_seconds` | 调度器时间减去最早的待传时间。没有已知待传结果或所有时间均超前时为零。设备时钟偏差会影响判断 |
| `clawpool_delivery_expired` | 执行机报告的累计过期清理次数之和。设备移除、回传身份变化或上报缺失时可能下降。请按当前读数查看，避免使用 `rate()` 或 `increase()` 推算清理速度 |
| `clawpool_late_reports_24h` | 控制端最近 24 小时接收的补传次数，按原执行序号去重。同一任务的不同尝试分别计数。包含已退役设备的历史记录，超出时间窗口后在「节点管理 → 补传结果」继续核对 |

控制端在设备离线后保留最近一次上报，设备重新上线或注销后更新汇总。设备在断网期间新积压的结果需等恢复心跳后才能观测。补传不会覆盖当前任务结果或自动结案。以上指标均为聚合值，未附带任务编号、回传原文、设备标识或执行凭据。

### 变更前验证

在源码目录运行内存数据库和本机回环测试。如有与部署版本一致的 `promtool`，可离线执行[规则单测](clawpool.rules.test.yml)，无需安装系统服务或访问真实节点。

```sh
node --test test/monitoring.test.mjs
promtool check rules observability/clawpool.rules.yml
promtool test rules observability/clawpool.rules.test.yml
```

容器已部署时，可在 Prometheus 容器内校验实际配置与挂载文件。

```sh
docker compose --env-file observability/monitor.env -f observability/compose.yaml exec -T prometheus promtool check config /etc/prometheus/prometheus.yml
```

使用现有 Prometheus 时，将 `clawpool.rules.yml` 放到其配置目录，在主配置的 `rule_files` 列表中增加该文件，沿用 `job_name: clawpool`。验证通过后按现有运维流程重载。规则阈值在文件中调整，控制台展示的快照过期标准固定为两个快照周期。参考 [告警规则](https://prometheus.io/docs/prometheus/latest/configuration/alerting_rules/)和[规则测试](https://prometheus.io/docs/prometheus/latest/configuration/unit_testing_rules/)。

## LiteLLM 与 PostgreSQL

这套网关只处理显式配置为 `litellm/pool-chat` 的调用。调度器和 Worker 不会自动修改节点的模型或凭据。提示和结果可能离开企业网络，启用前请核对公司数据规则。

### 首次部署时还没有上游模型密钥

可以先启动 [本机网关](gateway-local.yaml) 和 PostgreSQL，核对管理端及数据库是否正常。这个模板仅发布 `127.0.0.1:4000`，加载[空模型清单](litellm-local.yaml)，不向容器传入 `OPENAI_API_KEY`。请让该字段保持空白。该方式适合新建网关，已有模型或使用数据库维护路由的环境请保留原配置。

```sh
test -e observability/gateway.env || node observability/setup.mjs gateway
docker compose --env-file observability/gateway.env -f observability/gateway-local.yaml up -d --wait
curl --fail --silent --show-error --retry 12 --retry-connrefused --retry-delay 5 http://127.0.0.1:4000/health/readiness
```

首次启动需等待数据库迁移完成。确认返回的 `status` 为 `healthy`，`db` 为 `connected`，再到[本机管理端](http://127.0.0.1:4000/ui)核对模型列表为空。此时无法通过该网关推理，已配置的 OpenClaw 模型保持原样。

两个模板使用相同的 Compose 项目名和数据库卷。准备接入模型时，保留现有 `gateway.env` 和数据卷，跳过下方初始化命令，在本机填入获准的上游密钥后执行 `npm run docker:stack -- up gateway`。该命令重建网关容器并加载正式配置。请勿同时启动两个模板。

### 配置上游模型与节点

1. 初始化并在本机用安全编辑器填写 `observability/gateway.env` 的 `OPENAI_API_KEY`。示例 [litellm.yaml](litellm.yaml) 使用 OpenAI 的 `gpt-5-mini`，可按供应商权限更换实际模型，保留对外别名 `pool-chat`。跨供应商变更时还需同步 API 密钥、模型参数及客户端能力配置。

   ```sh
   node observability/setup.mjs gateway
   docker compose --env-file observability/gateway.env -f observability/gateway.yaml up -d
   curl --fail http://127.0.0.1:4000/health/liveliness
   ```

   PostgreSQL 仅在该 Compose 内网提供服务，持久化虚拟密钥和费用数据。加密备份数据卷及 `gateway.env`，保留原有 `LITELLM_SALT_KEY`。Docker 管理员可以读取容器环境。上游 API 密钥、数据库凭据和网关管理密钥仅供网关主机使用。

2. 在网关主机上为每台 Mac 或每个部门创建虚拟密钥。例子给 mini-01 设置每 30 天 25 美元的预算。命令只向本机网关发送创建请求，不调用上游模型。

   ```sh
   node observability/setup.mjs key mini-01 25
   ```

   仅将 `observability/keys/mini-01.env` 中的 `LITELLM_API_KEY` 安全分发给对应节点。若创建请求超时，先在管理端核查别名，再决定是否重新签发。删除本地文件不会吊销已发出的密钥。

3. 网关仅监听宿主机回环端口。跨机器使用已有企业 HTTPS 反向代理，转发到本机 `127.0.0.1:4000`，保留认证请求头和流式响应。仅向受信任的节点网络开放所需的推理路由，例如 `/v1/chat/completions` 和 `/v1/models`。管理和密钥接口仅在网关主机使用。

4. 在目标 Mac 上将密钥注入 **OpenClaw Gateway** 的服务环境，或用 `openclaw onboard --auth-choice litellm-api-key` 配置。手动配置时，把 [provider 示例](openclaw.example.json) 中的 `models.providers.litellm` 合并进现有配置，替换域名。同机可使用 `http://127.0.0.1:4000/v1`。先只对一个测试 Agent 指定 `litellm/pool-chat`，确认工具调用、上下文和费用记录后再决定是否采用示例的全局默认模型。仅把密钥写入 Worker 的环境文件不会修改已启动的 Gateway。

5. 在本机 [LiteLLM 管理端](http://127.0.0.1:4000/ui) 核查虚拟密钥和用量。测试真实推理会计费。LiteLLM 根据上游返回的用量与配置的定价估算费用，模型映射、折扣、异步入账和并发会造成差异。预算按键累计，其他直连请求不会计入。建议在供应商侧同时设置限额，并以最终账单对账。Grafana 的节点面板不展示供应商账单。

配置参考 [Compose secrets](https://docs.docker.com/reference/compose-file/secrets/)、[Grafana 自动配置](https://grafana.com/docs/grafana/latest/administration/provisioning/)、[Prometheus 采集](https://prometheus.io/docs/prometheus/latest/configuration/configuration/)、[OpenClaw 模型接入](https://docs.openclaw.ai/providers/litellm)、[虚拟密钥](https://docs.litellm.ai/docs/proxy/virtual_keys) 和 [费用追踪](https://docs.litellm.ai/docs/proxy/cost_tracking)。
