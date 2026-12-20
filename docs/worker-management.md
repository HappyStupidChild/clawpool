# 每台 Mac 上的 OpenClaw 管理权限

Worker 以运行 OpenClaw 的普通用户身份启动。节点接入后默认只允许设备探测和已授权的业务任务。远程运维写操作需要本机单独开启。执行机主动领取运维指令，不开放控制端口，不接受远程 shell 脚本、自定义程序路径或任意配置键。

## 验证设备清单和可用状态

在执行机上用已配置 OpenClaw 的账号验证 CLI 能力。请勿把包含模型授权信息的原始输出发到群聊或工单。

```sh
node --version
openclaw --version
openclaw health --json --timeout 5000
openclaw agents list --json
openclaw models status --json
openclaw skills list --json
```

- 首次启动及其后约每 45 秒重新发现 OpenClaw 版本、Gateway 健康、模型、智能体和默认工作区技能。支持手动刷新。主机名、芯片、核心数、内存、系统和工作目录所在磁盘的剩余容量随心跳上报。主机名和智能体名称可能包含内部信息，请限制控制台访问权限。
- macOS 使用本机平台 UUID 的 SHA-256 摘要进行关联。Linux 使用 machine-id 摘要。原始值留在本地。指纹用于识别重复登记，不提供硬件级身份认证。每次启动另生成一个随机实例 ID，重启后可能要等待旧实例的 20 秒在线窗口结束。
- 控制台显示“在线”说明 Worker 有心跳。具备接单能力还要满足版本可识别、Gateway 健康、发现列表和本机 `AGENTS` 至少有一个共同 ID，且探测信息足够新。中央策略可以进一步缩小范围。未发现本机授权的智能体时仍可接收运维请求。
- 例如，机器发现 `main,research,editor`，本机配置 `AGENTS=research,qa`，此时可接单的只有 `research`。如果控制端只允许 `editor`，则没有智能体可接单。新建的智能体须先在本机 `AGENTS` 中预留 ID。
- 技能的“已启用”表示未被禁用，`eligible` 则表示 OpenClaw 检查依赖和适用条件后的可用状态。已启用的技能仍可能因缺少依赖而不可用。旧版本缺少该字段时显示未知。
- 发送停止 Gateway 请求后，Worker 会核对健康探测以及状态报告中的端口和服务。当端口仍被占用、服务仍报告运行、状态查询失败或有明确错误时，不会确认停止成功。请在 Mac 上确认实际状态。
- 模型和技能清单来自 CLI 报告。模型可用额度、账号有效期、技能依赖及实际业务成功率需要单独联调。探测不会发送模型请求。请确认使用本机 Gateway 配置，避免通过远程 Gateway 配置误将另一台机器的状态记在本机。

## 同一台 Mac 上的多个智能体

已验证的一套角色和并发可保存为[岗位方案](https://github.com/HappyStupidChild/clawpool/blob/main/docs/blueprints.md)，供同一台或多台 Mac 的其他智能体使用。

每轮最多启动 8 次智能体技能探测，同时最多执行两次，共用约 10 秒。明确指定的运维目标优先。对于从未探测或上次探测距今至少 90 秒的智能体，优先检查近期启动过任务的成员，再检查本机允许接单的成员。后续轮次也给最久未探测的成员留出机会。近期使用记录仅保存在本机 Worker 内存中，超过 180 秒失效。

一台 Mac 上发现很多智能体时，全部轮询一遍可能超过技能有效期。例如实际每 48 秒探测 8 个，40 个成员需要 5 轮，慢速 CLI 会进一步减少每轮完成数。技能证据超过 180 秒会失效，无法保证所有成员同时有有效清单。建议先核对本机允许接单的智能体 ID，再在「智能体与技能」检查目标技能。机器探测达到 90 秒未更新、时钟回拨导致探测时间在未来，或 Gateway 明确报告失败时，暂停领取新任务直到重新核实。冲突的 Agent ID 不参与派单。明确失效的网关、角色或技能不会等其他慢探测完成后才停用。

明确指定技能的任务需要该 Agent 独立探测结果同时具备许可、`eligible: true` 和 `modelVisible: true`。信息不足时该技能不可用于派单，其他无该技能要求的普通任务仍可使用健康的智能体。控制端和 Worker 共同升级后，Worker 在启动前会再次核对目标和所需技能，核对失败会回报本次失败。已启动的任务不会因此自动停止。

控制台按节点展示每个智能体自己的模型、系统默认标志及技能。系统默认标志来自 `agents list` 的 `isDefault`，不会把列表第一项自动标记为默认。若同名智能体部署在不同 Mac 上，配置仍分别保存在各自的 OpenClaw 环境中。

可在该机手动交叉核对，下面以 `editor` 为例。

```sh
openclaw agents list --json
openclaw skills list --agent editor --json
openclaw skills check --agent editor --json
openclaw config get agents.entries.editor --json
```

- 节点技能表的开关表示全局启停。单个智能体的复选框表示自身技能范围，取决于 `blockedByAgentFilter`。智能体的实际可用性还取决于全局开关、依赖、其他策略和 CLI 的 `modelVisible`。某技能可以已获授权但目前不可用。
- 每个智能体通过独立的 `--agent` 参数检查。返回的 ID 或工作区不符、命令失败、缺少范围标记或未得到完整结果时，显示未知，不会套用另一个智能体的技能。每轮最多查询 8 个智能体，同时最多 2 个，合计最多约 10 秒。复用未超过 3 分钟的有效结果，发送清单时优先保留本次运维目标、近期使用和本机已授权成员。独立技能清单总预算为 1,100 KiB，每份最多 1,024 项。超预算的整份清单暂不显示，不会截断后用于权限变更。
- `agent.skills` 只调整本机 `AGENTS` 允许的已配置智能体。可修改的技能必须同时出现在目标工作区探测结果和本机 `WORKER_SKILLS` 清单中。其他项目只读，提交时必须保留原值。未核实清单时不能修改。
- 提交的是该智能体的**完整替换列表**，上限 256 项。空数组代表无技能，只有在所有已选技能均允许取消时才能清空。写入后会覆盖该智能体原先继承的默认范围。若要恢复继承，请由本机管理员审查后移除该智能体的 `skills` 配置项。参见 [OpenClaw 技能范围](https://docs.openclaw.ai/gateway/config-agents/workspace-and-bootstrap)。
- 写入前会备份主配置、重新探测目标并核对旧范围，使用 `--expect-current-json` 或 `--expect-current-absent` 条件写入。完成后回读 `agents.entries.<id>.skills`。如果存在配置冲突、CLI 不支持该操作或回读不一致，请核查本机再恢复派单。已有会话的工具及工作目录权限仍需通过沙箱或操作系统用户隔离，详见 [OpenClaw 技能与权限边界](https://docs.openclaw.ai/tools/skills#agent-allowlists)。

## 双击「配置执行机.command」

先在控制台暂停节点，等在途工作结束并确认本机回传队列无积压后退出 Worker。由设备管理员在已登记的执行机包中双击「配置执行机.command」，输入当前节点 ID。也可从包根目录执行 `node ops/worker-settings.mjs`。不需要控制台管理员令牌。工具只修改本机配置，不会启动 Worker。

| 选项 | 操作 |
| --- | --- |
| 1 启用或调整管理 | 分别填写模型、可开关的技能、允许解绑的智能体和升级版本清单。回车保留，输入 `-` 清空。核实权限后按提示确认 |
| 2 关闭管理 | 关闭管理写操作，清空模型、技能、解绑、升级和电源授权。保留只读发现和业务终端身份 |
| 3 更改控制端 | 只适用于同一调度器更换 HTTPS 入口。详见下方步骤 |
| 4 调整接单范围 | 修改本机允许的智能体、标签和并发上限。可为后续新建智能体预留 ID |
| 5 电源权限 | 开启受限管理后再单独授权。建议先验证只读 `status`，参考[电源管理](power.md) |
| 6 结果补传 | 默认 `1`，加密暂存待确认结果。选 `0` 仅保存在内存，未确认结果在进程退出后可能丢失。参考[结果补传](delivery.md) |

保存后重新启动本机 Worker，在控制台核对探测结果并恢复派单。工具拒绝符号链接、硬链接、多行或重复配置项、过宽的文件权限，以及保存过程中发生变动的文件。配置文件应位于本机 `ops/` 目录内，归当前用户持有，权限为 600。

### 从局域网切换至 VPN 或公网

1. 切换地址前确认队列已排空，原地址的待确认结果不会转发到新入口。向管理员通过独立渠道确认新入口确属同一调度器。更换为另一套系统时请重新登记，切勿沿用原令牌。
2. 选择 3，输入完整 HTTPS 地址。公有证书选择 1，旧的 `ops/root.crt` 不会参与本次公有证书验证。内部 CA 选择 2，务必事先核对 `ops/root.crt` 指纹。
3. 检查显示的新旧地址，再次手动输入主机名和非默认端口。例如网址为 `https://pool.example.com:9443`，则输入 `pool.example.com:9443`。
4. 工具只进行 TLS 握手，校验证书链和主机名，不发送 HTTP 请求或节点令牌。验证通过并按提示确认后，才会修改 `POOL_URL` 和双击启动使用的证书模式。TLS 只验证域名或 IP 对应的证书，不能证明新网站由企业运营。
5. 双击「接入或启动执行机.command」重新连接。新入口会在启动时收到节点令牌。通过 LaunchAgent 自启的机器需要同步重新生成并加载对应证书参数的启动项，公有证书需去掉旧内部 CA 参数。

## 手动设置与权限范围

如使用 MDM 管理，亦可直接更新每台机器的 `ops/<节点ID>.env`，保留原有身份、令牌和地址。只填写需要的能力。以下模型和版本均为示例，使用前须替换成已经审查的真实值。

```ini
WORKER_MANAGED=1
AGENTS=main,research,editor
WORKER_MODELS=provider/model-a,provider/model-b
WORKER_SKILLS=notes,search
WORKER_REMOVABLE=editor
WORKER_UPGRADES=2026.12.14
```

确认环境文件权限为 600，再启动 Worker。控制端确认清单、完成维护并验证业务后恢复派单。移除 `WORKER_MANAGED` 或设置为 0 并重启，即可关闭管理写操作。

| 运维操作 | 本机要求与效果 |
| --- | --- |
| 探测 | 只读模式允许刷新设备状态。受支持的诊断字段会发往控制端，原始 CLI 日志留在本机 |
| Gateway 启动、停止、重启 | 开启管理后可操作已安装的 Gateway 服务。会影响该 Gateway 下所有会话，包括其他客户端 |
| 设置默认模型、单个智能体模型 | 仅允许 `WORKER_MODELS` 中完整的 `provider/model`。指定智能体时选择已授权、已配置的 ID。单个智能体写入要求当前 CLI 支持 `agents.entries.<id>` |
| 添加智能体 | 仅在预先授权的 `AGENTS` 中选择不存在的 ID。工作目录由 Worker 在主配置同级创建，名称形如 `workspace-clawpool-editor`。不复制会话、模型授权和技能 |
| 解绑智能体 | 要求同时列入 `AGENTS` 和 `WORKER_REMOVABLE`，保留 main、default、系统默认、默认状态未知、存在路由绑定及最后一个智能体。仅用 `config unset` 移除明确存在的配置项，不删除目录、会话和数据库。若还有绑定或引用，请先在本机审查 |
| 启用、停用技能 | 仅允许探测到且列入 `WORKER_SKILLS` 的既有技能，调整 `skills.entries.<key>.enabled`。不下载技能或自动安装依赖 |
| 备份、恢复 | 仅限当前设备的本地 OpenClaw 主配置，下文说明范围 |
| 固定版本升级 | 目标必须在 `WORKER_UPGRADES` 内且高于当前已识别版本。执行 `openclaw update --tag <版本> --no-restart --yes --json`，完成后复核 CLI 版本。服务重启和业务验收需另行安排，包管理器自身也可能影响服务 |

上表中的配置写入与升级要求 OpenClaw 能解析当前主配置文件。全局变更可能影响本机所有智能体。首次执行前请在测试机逐项验证 CLI 兼容性。控制台任务成功表示指定管理步骤已执行，配置写入后可能仍需重启 Gateway，再次检查实际状态。

## 主配置备份和恢复

1. 开启本机管理后选择“备份主配置”。Worker 使用 `openclaw config file --json` 获取当前文件，仅接受本人持有、非符号链接、非硬链接、无其他用户写权限且不超过 4 MiB 的 JSON 或 JSON5 文件。更新配置和版本前也会备份。备份目录为当前 Worker 项目下的 `.local/config-backups/<节点ID>/`，目录权限须为 700。
2. 本地备份可能含有凭据，文件权限为 600，未额外加密。请启用磁盘加密并限制 Agent 的文件工具权限。控制端只看到最近 50 个备份 ID，旧文件由本机管理员按保留策略清理。不要将已运行过的 Worker 目录打包分发。
3. 恢复前暂停节点并排空业务，停止 Gateway，确认端口空闲。选择本机已有备份。Worker 要求 `gateway status --no-probe --json` 可确认端口空闲，核对路径、文件摘要，在同目录暂存并调用 `config validate`，确认当前配置未被其他进程改动后才替换主配置。恢复前已有配置会保留为另一份备份。
4. 启动 Gateway，刷新清单并执行低风险验证任务。若操作失败或回执丢失，请先在本机核实状态再重试。调度端会暂停失败节点，未知结果需人工核查。

备份不包含 `$include` 引用、智能体数据库、技能目录、独立凭据库、外部存储及应用版本。完整灾难恢复请另行执行 [OpenClaw 官方备份流程](https://docs.openclaw.ai/cli/backup)。运维请求按本机白名单执行，无法防止同一系统账户下已经具备文件写权限的恶意进程。请使用专用账号、工具沙箱和可信软件源。

参考 [OpenClaw 智能体](https://docs.openclaw.ai/cli/agents)、[配置写入](https://docs.openclaw.ai/cli/config)、[模型](https://docs.openclaw.ai/cli/models)、[技能](https://docs.openclaw.ai/cli/skills) 及[升级流程](https://docs.openclaw.ai/cli/update)。

## 离线兼容性记录

OpenClaw 2026.12.14 的隔离测试使用合成双智能体配置，禁用网络且未启动 Gateway。已核实 `config file --json` 返回 `path`，`config get agents.entries.editor --json` 可读取单个智能体，`agents list --json` 返回含模型和默认标记的数组，模型状态与技能列表也能按本文字段读取。手工编写多智能体配置时，该版本的校验器要求 `agents.ownership` 为 `explicit` 或保留单个旧版默认标记。建议使用官方 CLI 建立清单，再运行 `openclaw config validate --json`。另用两个隔离工作区和测试技能验证了按智能体列举技能、范围过滤、条件写入和空数组清空。仅使用临时合成配置，不覆盖真实模型、Gateway 启停或版本升级。
