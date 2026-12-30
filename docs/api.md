# 应用 API、管理接口与 Paperclip 桥接

[首次分配与审批](apps.md) · [外部平台示例](platforms.md) · [MCP 与命令行](mcp.md) · [独立 HTTPS 入口](access.md) · [OpenAPI 3.0.3 文件](../integrations/openapi.json)

管理员可在 `worker.update` 的参数中显式选择 `requestFullAccess: true` 申请执行端核对授权。目标版本 rc.117 起同时指定 `applyDelegated: true` 可使用执行端预置的固定权限委托。仅传后者会被拒绝。能力字段 `machine.workerUpdate.delegated` 为真表示已委托。结果 `access.decision` 为 `applied` 表示已按委托应用，`covered` 表示既有范围已满足，`sent/pending/accepted/declined` 分别表示已发出、待本机确认、本机已确认、本机已拒绝。单台 `retryOf` 对应原操作号，使用独立请求号。单台 `repair: true` 仅适用于已上报同版修复能力的签名副本。未启用的参数省略。Worker 上报的 `machine.workerUpdate` 中，`repair` 指可同版修复，`verifiedOperation` 标识人工关闭后经新心跳核验的原操作号，`access` 提供申请号、状态和截止时间。授权实际范围以各功能最新清单为准。

[Worker 发布检测和升级接口](https://github.com/HappyStupidChild/clawpool/blob/main/docs/worker-updates.md#管理接口)只供管理员使用。

正式管理员通过 POST /api/device-config/read 读取最多 50 个节点的脱敏配置，POST /api/device-config/apply 仅接受按设备版本绑定的结构化变更，新密钥需要逐台封装。操作可通过运维批次与回执查询。[授权与使用指南](https://github.com/HappyStupidChild/clawpool/blob/main/docs/device-config.md)

管理员可在 `/api/oncall/plan` 提交 `kind: "staff.provision"`、`department` 和整数 `count`，再通过原有的 `confirm` 接口确认。返回的 `staffBatch` 对应员工档案的创建批次。见[权限与影响范围](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.117/docs/operations-agent.md#部门组建和模型差异)。

### 企业应用市场

正式管理员、运维员与员工从管理入口 POST `/api/marketplace/` 下的操作。读操作 `list` 获取目录、收藏和近期运行，`form` 按 `id` 读取当前表单和个人文件，`history` 按 `page` 分页，`detail` 按运行 `id` 查看。管理员另可用 `editor` 获取选项，`manage` 按应用 `id` 和可选 `version` 读取配置及版本，`preview` 提交 `id`、`revision`、`config` 得到发布确认值。详见[应用市场指南](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.117/docs/marketplace.md)。

写入传独立 `Idempotency-Key`，请求重试须复用相同请求号和内容。`star` 传 `id,star`。`launch` 传 `id,revision,version,answers,files,upload,confirmed`，答案按字段顺序传字符串数组，文件为个人文件版本号数组，上传为 `null` 或含 `name,data` 的对象，数据为标准 Base64，确认值为 `true`。`stop` 传运行 `id,revision`。管理员用 `history` 的 `approval` 筛选待审，`decide` 另传 `step,accept`。`draft` 保存预览入参，`publish` 追加 `confirmation`，新建使用空 ID 与修订号 0。`withdraw` 按应用 `id,revision` 下架，`restore` 另传历史 `version` 和 `confirmed` 发布为新版本。

### 数据分析中心

管理员和运维员通过管理入口 POST `/api/analytics/report`，使用 `report` 或 `details` 核对执行、费用与绩效。`export` 仅限管理员并写入审计。[参数与口径](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.117/docs/analytics.md)

### 消息中心

员工、运维员与管理员可在管理入口 POST `/api/messages/` 下的 `list`、`channel`、`remind`、`seen`、`later`、`wake`、`finish`、`settings` 和 `test`。写入需 `Idempotency-Key`。审批仍须在来源模块执行。[参数与权限](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.117/docs/messages.md)

### 自动化中心

管理员和运维员在管理入口 POST `/api/automation/` 下的 `list`、`preview`、`save`、`pause`、`archive`、`history`、`seen`。写入需 `Idempotency-Key`，保存规则需提交预览确认值。[接口及示例](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.117/docs/automation.md#管理接口)

### 员工工作台

正式员工通过管理入口调用 `/api/workbench/` 下的 `GET view`、`POST prepare`、`POST save`。保存常用任务需携带 `Idempotency-Key`。预填会重新核对当前授权，派单仍需单独提交。[员工工作台接口](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.117/docs/workbench.md#管理接口)

### 技能市场

仅正式管理员通过管理入口 POST `/api/skill-market/` 下的 `view`、`propose`、`release`、`withdraw`、`dispatch`。写入操作和工作区检查都必须带独立的 `Idempotency-Key`。分发以设备、智能体和检查记录为准，每台独立回执。[字段、确认和重试规则](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.117/docs/skill-market.md#管理接口)。

### 远程管理

[操作说明](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.117/docs/remote-center.md)。仅正式管理员使用管理入口 POST，拒绝 URL 查询参数。`/api/remote/view` 返回设备、当前授权范围、资源类型、操作记录和工作区文件名。`/api/remote/result` 按操作 `id` 取回本人仍有效的清单。

提交 `/api/remote/submit` 需 `Idempotency-Key`。读取传 `targets`（1 至 50 个包含 `node` 和 `identity` 的对象）、`topic`、`op` 为 `scan` 和 `query`。一般查询传空对象。工作区逐台传 `agent` 和 `file`，配置比较逐台传 `backup`。变更只提交一个目标，沿用查询，`source` 为读取操作 ID，`ref`、`op` 从有效行及该行的 `ops` 中选择，附 `confirmed` 为真。只有改名和编辑传 `value`。返回 `ids`、`batchId` 和 `status`。设备心跳承载投递与回执。提交成功后应查询状态和新清单确认结果。

管理员使用 `POST /api/nodes/:id/remote` 传 `remoteId` 绑定 RustDesk，空字符串表示解绑。使用 `POST /api/nodes/:id/connect` 传 `reason` 登记连接申请。两者均建议传入打开编辑器时的设备指纹 `expectedFingerprint` 和原绑定 `expectedId`。首次绑定时 `expectedId` 传空字符串。任一值不再匹配会返回 HTTP 409，请刷新设备后重新核对。保留旧客户端省略这些字段的用法，缺失的字段不会参与冲突检查。

### 工作流画布

使用 POST `/api/studio/check` 提交 `{name,nodes}`。通过时返回 `{"ok":true}`。沿用保存时的角色、名称、图结构、参数和绑定检查，不需要幂等键，不写版本、不派单、不调用外部接口。该检查不验证外部服务连通性、余额、运行时数据以及编辑并发冲突。

| 节点类型 | 可选字段 | 未指定时的行为 |
| --- | --- | --- |
| `agent`、`browser` | `priority` 为 0 至 9 的整数，`timeoutSec` 为 30 至 3600 的整数 | 优先级 0，超时 300 秒 |
| `model` | `system` 为最多 4000 字的固定指令 | 只发送用户消息 |
| `knowledge` | `topK` 为 1 至 5 的整数 | 最多 5 条 |
| `loop` | `limit` 为 1 至 10 的整数 | 每次最多 10 个非空行，超限时不启动任何子任务 |
| `join`、`loop` | `separator` 为最多 80 字的字符串，空串表示直接拼接 | 两个换行符。汇合按 `from` 数组顺序拼接，循环按输入行顺序拼接 |

定时节点的 `mode=delay` 在界面支持单位换算，接口仍以整秒数字符串传入 `value`。`mode=at` 使用毫秒时间戳字符串。审批由发起人处理，站内通知也发给发起人。HTTP 仅接受服务端配置的目标。

画布的 `agent` 和 `browser` 节点使用资源列表中的 `id` 作为 `target`，例如 `mini-02/main`，并原样传回同一条记录的 `guard`。`pin` 和 `agent` 分别表示设备和智能体 ID。名称只用于显示，禁止按名称合并。设备身份或授权变化时重新获取资源并确认目标。

`transform` 先展开 `template`，再按 `mode` 处理。`template` 原样传递展开结果，`trim` 去除首尾空白，`replace` 将 `value` 的全部字面匹配替换为 `replacement`（留空表示删除），`json` 按 `value` 中的点分路径提取，如 `items.0.title`。`condition` 支持 `contains`、`notContains`、`equals`、`startsWith`、`endsWith`、`missing`、`above`、`below`、`atLeast`、`atMost`。下游在 `from` 对应的输入线上使用 `when` 选择 `yes` 或 `no`。

`save` 提交的 `nodes[].from[]` 每一项表示一条输入连线。`id` 是直接上游节点 ID，条件节点的出口用 `when` 标识。可选的 `points` 按从起点到终点的顺序记录控制点，每条线最多 8 个。每个点只包含 `x` 和 `y`，均为 0 至 5000 的整数，包含两端。省略 `points` 或传空数组使用自动布线。坐标随版本保存，读取 `version` 后再次保存时应保留手动设置的控制点。坐标只影响显示，执行依赖由 `id` 和 `when` 决定。

例如，下游节点接收条件节点 `n2` 的「否」分支，连线经过两个控制点。

```json
{"from":[{"id":"n2","when":"no","points":[{"x":320,"y":260},{"x":640,"y":260}]}]}
```

改接来源时，调用方应同步更新目标模板中的直接引用。改接终点时，请同时核对原节点的模板。每个模板只能使用流程输入、`data` 和直接上游的节点变量。

正式管理员和运维员使用 POST `/api/studio/list` 获取本人的流程、运行、通知和可用资源。`version` 和 `detail` 分别按 `id` 读取指定版本与执行记录。写操作 `save`、`start`、`approve`、`retry`、`complete`、`stop`、`seen` 必须携带 `Idempotency-Key`。审批、重试和停止需提交运行记录的当前 `revision`。仅旧版已经审批且所有节点均完成或跳过的运行，可向 `/api/studio/complete` 提交 `{id,revision,confirmed:true}`。这会结束当前运行，可能触发上级流程或完成事件。调度端仅向管理员提供模型和接口选项。见[节点、参数及回执规则](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.117/docs/studio.md)。

### 员工档案

管理员和运维员通过 POST `/api/staff/list` 获取档案、版本和岗位，`work` 按 `identity` 与页码 `page` 查询成果。其余接口限管理员。`options` 提供设备和最近创建记录。`preview` 接受 `department` 与 `rows`，每行包括 `node`、`agent`、`name`、`duties`、`role`、`model`，可选项提交空字符串。

写入需提供 `Idempotency-Key`。`provision` 提交原预览请求 `spec`、返回的 `revision` 及 `confirmed: true`。`stop` 提交 `batch` 与确认标志。`save` 提交 `identity`、`revision`、`roles` 和去掉 `version` 的 `profile`。`rate` 提交 `identity`、`jobId`、`attempt`、`score`、`note` 和 `revision`，首次使用 `initial`。详见[员工档案](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.117/docs/staff.md)。

### 团队协作

管理员与运维员通过 POST `/api/teams/list` 查询团队、设备智能体、可编辑空间和可见项目，`detail` 按项目 `id` 读取轮次。`files` 接受项目空间 `space`、搜索词 `q` 和从 1 开始的 `page`。

写入需使用 `Idempotency-Key`。`save` 保存团队或归档，成员从 `roster` 选择，提交 `key`、`identity`、`role`、`supervisor`。`start` 提交团队 ID `team`、团队版本 `revision`、`name`、`goal`、`memory`、`mode`（`parallel` 或 `serial`）、`space` 和版本 ID 数组 `files`。`memory`、`delegate`、`return`、`rerun`、`accept`、`close` 均需项目 `id`、`flow` 和当前 `revision`。委派与退回还需已完成的 `source` 任务、接收人 `to` 和要求 `note`。验收还需 `note` 与是否发布到空间的布尔值 `publish`。详见[协作说明](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.117/docs/teams.md)。

### 业务模型中心

仅正式管理员可 POST 到 `/api/models/` 下的 `view`、`save`、`remove`、`test`、`discover`、`route` 和 `deploy`。禁止查询参数。按 `view` 返回的 `id`、`revision` 修改渠道，`devices` 每项只传 `id` 与 `identity`。保留已保存密钥时传 `keep: true` 且不要提交新值。路由首次保存用 `revision: "initial"`，`chain` 每项含 `channel` 和 `model`。

下发时提供 `Idempotency-Key`，先发 `nodes`、渠道 `id`、`revision`、`model` 和可选的 `agent`。下发默认主备则发 `nodes`、`route`、`routeRevision`。确认时原样保留参数，增加 `confirmed: true` 和返回的 `preview`，使用新的请求号。重试同一确认请求时复用确认时的请求号。使用[分发与撤销说明](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.117/docs/models.md)核对每台设备。

POST `/api/models/alignment` 读取值班范围内的通用首选模型差异。可传 `mode`（difference、all、change、same、blocked）、`q` 和 `page`。返回总计、缺少有效身份的设备数、每页最多 50 项和 `baseline`。使用本方案时，通过 `/api/models/deploy` 提交返回的 `id`、`revision`、`model`、`baseline` 与选择的 `nodes`、`agent`。仅可选择 change 行。确认时原样保留基准，范围、基准和目标变化后重新预览。对话摘要只显示 12 项，完整清单可翻页。详见[使用说明](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.117/docs/models.md#值班范围模型差异)。

POST `/api/models/limits` 返回当前月、可选对象、用量和已达上限的项目。POST `/api/models/limit` 提交 `type`（`user`、`department`、`agent`）、`subject`、`revision`（新建用 `initial`）、`runs`、`tokens`、`usd`。不限的维度传 `null`。解除时只传对象、版本和 `remove: true`。与部门预算提醒分开管理。

### 调度主备

仅在启用主备的调度端，正式管理员的 GET /api/state 返回 ha。包含当前主节点 owner、任期 epoch（十进制字符串）、持久化批次 revision、报到记录 members 及任期历史 history。POST /api/ha/handoff 提交三个字符串 epoch、target 和 confirm，后两项均填写在线备用节点名称。202 代表已提交切换申请。最终结果以新任期、健康检查和心跳为准。过期任期、错误确认、目标失联或未排空时拒绝。详见[操作说明](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.117/docs/availability.md)。

### 企业知识库

正式管理员、运维和员工使用 POST /api/library/ 下列路径。除预览和读取操作外，写入必须提供唯一的 Idempotency-Key，重试复用同一请求号和内容。详见[使用与部署](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.117/docs/knowledge-center.md)。

- `view` 返回可见知识库、当前库文档、接收人、模板和配额。传 `base`、`page` 与 `hidden` 翻页或打开回收站。`save` 提交 `title`、`kind`、`department`、`grants` 和 `bindings`，更新附 `id` 与 `revision`。只有管理员能设置共享库。
- `parse` 为本地文件或已允许网页生成预览，上传传 `name`、Base64 编码的 `data` 和可选 `lang`，网页传 `url`。`write` 提交 `name`、`body` 和可选来源 `source`。`import` 传已有知识资料编号 `file`。`folders` 按 `folder` 预览，`sync` 回传 `preview`、文件夹与文件编号数组 `items`。
- 文档写操作需附 `base` 与 `baseRevision`，修改原文件附 `doc` 与 `revision`。`read` 按 `base`、`doc` 和可选 `edition` 读原文。`trash`、`restore`、`purge` 管理回收站。`prune` 与 `revert` 使用 `edition` 清理或恢复历史版。`remove` 只删除空库。彻底删除文档或库时用 `confirm` 提交完整名称。
- `search` 按 `question` 检索，可指定 `base`。`ask` 需要指定单库、相同问题和返回的 `preview`，再提交接收人 `target` 或 `template` 与 `templateRevision`。`answer` 用 `base` 与返回的 `id` 读取本人的首步结果与引用片段。

### 文件管理

正式管理员、运维员和员工使用 POST /api/drive/ 下列路径，常规写操作传 Idempotency-Key。分块传输按传输编号和偏移量核对，策略保存按 revision 核对。具体限制见[文件管理](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.117/docs/drive.md)。

| 接口 | 参数 |
| --- | --- |
| list | space、parent、page、q、trash 均可选。默认个人根目录，每页 50 项。返回权限、目录、配额。整夹复制可同时传 parent 和 parentRevision，源文件夹已变化时返回 409 |
| history、read | history 传文件 id，read 传版本 version，返回 Base64。复制时可带 expected（id、revision、space、parent、name），核对文件与当前版本，已变化时返回 409 |
| mkdir、upload、import | space、parent、name，上传另传 data，复制资料传 document。互传时 mkdir 和 upload 另传 expected，按 type、name、revision（有值时）、path 顺序提交目标空间与父目录快照。目标变化时返回 409 |
| move、copy | id、revision、parent、name，复制另传目标 space |
| replace、revert、prune | id、revision。新版本传 data，恢复或永久删除传 version，永久删除还要 confirm=true |
| trash、restore、purge | id、revision。永久删除需 confirm=true |
| members、project | 管理员管理项目空间。传 name、grants（id、department、role），修改另传 id、revision |
| device | 正式管理员通过 op=devices 获取在线状态、目录权限和身份标记。list、read、put、mkdir、scan 传 node、identity、path 分段数组。可用 agent 指定工作区，或用 folder 指定 folders 中的不透明 ID，二者互斥。省略时操作设备专用目录。read 需 name、version，put 需 name、data。rc.114 起 folders 中带 volume=true 的项目为自动识别的磁盘位置，与自选目录分别最多 64 和 8 项。mode 为 off 时仅展示，不可发送 list、scan、读写或空间查询。磁盘变化后重新取 devices 并核对 identity 与 folder。rc.112 起 list 回执的 skipped 为本层已过滤数量。仅 scan=true 的设备支持 scan，query 为可选的名称关键词。返回 items（含父路径 path）、scanned、truncated。每次操作由 Worker 心跳领取一次性编号，POST /api/worker/drive 完成取件和回执。 |
| targets、send | targets 列出已授权接收者。send 传文件 id、revision、target、device 和 text，返回 room 及 jobs |

rc.115 起，`devices` 中 `controllerHost: true` 表示主机体检与唯一在线受管 Worker 匹配。只用于选择默认位置，不能用作授权。标记缺失时请按节点 ID 选择。`folders` 中 `home: true` 表示当前用户目录，`systemRoot: true` 表示启动磁盘根目录，只可浏览和读取。列表和扫描结果中的 `browseOnly: true` 目录允许进入，不参与整夹复制。

仅在设备返回 `hidden: true` 后，才可显式传入同名布尔值以包含普通点号文件和目录。对路径、扫描、创建及分块请求保持一致。省略时默认过滤。平台分块传输隐藏文件也须指定 `hidden: true`。隐藏开关不会放宽路径、文件类型或凭据保护。

#### 文件传输策略和分块协议

- `POST /api/drive/transfer-policy` 用空对象读取。管理员保存时提交 `revision` 及完整的 `values`，包含设备上限 `maxBytes`、平台上限 `storageBytes`、任务附件总量 `attachmentBytes`、并发文件数 `concurrency`、分方向限速 `uploadKiB` 和 `downloadKiB`（KiB/s，0 不限），以及 `extensions` 小写扩展名数组。可从 `availableExtensions` 选择。版本过期返回 409。
- 平台文件使用 `POST /api/drive/chunk`。管理员操作设备使用 `POST /api/drive/device`，先用 `devices` 确认目标支持 `chunks`。沿用设备身份、目录和路径参数。Worker 使用原 `/api/worker/drive` 领取和回复后续分块。单个请求体最多 7 MiB。旧版 `read`、`put` 和内联上传仍限 5 MiB。
- 先用 `op=space` 查询 `freeBytes`。同一次传输使用同一个随机 `transfer`（32 字节转 64 位小写十六进制）、文件名 `name`、原始字节数 `size` 和 `policyRevision`。读源传 `version`，写平台传 `space`、`parent`，可带 `expected` 或用 `replace` 指定待更新的 id、revision。
- 目标 `chunkOpen` 返回已确认的 `offset`。源 `chunkRead` 与目标 `chunkWrite` 按 4 MiB 对齐的字节偏移量传递 `data`（Base64）和原始块的 `sha256`（小写十六进制）。最后一块可以不足 4 MiB。源 `chunkHash` 可取整文件摘要。目标 `chunkCommit` 传整文件 `sha256`，核对回执再标记成功。放弃未完成的传输使用 `chunkAbort`。
- 连接中断后核对目标并用同一身份、路径和编号重新打开。409 先核对策略、来源版本、目录和权限。413 检查容量。429 降低并发或稍后继续。遇到不确定的提交结果不要另起编号盲目重传。

### 统一对话

正式账号使用 `POST /api/chat/{view,create,edit,star,send,convert,topics,topic}`，写入需要独立的 `Idempotency-Key`。账号与部门由登录身份决定。view 可接收 room、q、archive 和 before，返回 roster、stars、recent、rooms 和当前会话。create 接收 title 与 members，star 接收 target 和布尔值 star。edit 使用 room、revision、title、pinned、archived，按需提交 members 或 reset。send 使用 room、revision、text、targets 和可选的 files、model。convert 使用 room、revision、job、kind（task 或 flow）、targets 和 prompt。群聊同轮原子提交，重复请求复用原回执。会话变动后须重新读取 revision。

`topics` 根据 `room` 和 `page` 列出当前话题及每页 10 个历史话题。`topic` 需要 `room`、`revision` 和 `action`。新建 `new` 和改名 `rename` 填写 `title`，续接 `resume` 使用本会话列表中的话题 ID `topic`。不接受客户端提供 OpenClaw 会话键。

### 值班助手

正式管理员使用 POST /api/oncall/ 下列路径，发送 JSON。接口拒绝查询参数。读取不触发模型请求。[main 操作说明](https://github.com/HappyStupidChild/clawpool/blob/main/docs/operations-agent.md#模型接入)

| 路径 | 请求与行为 |
| --- | --- |
| view | 可传 thread（默认 main）、q（搜索标题或消息，最多 100 字）。返回策略、版本、设备身份摘要、可选操作、事件、计划、活动、本人偏好、会话列表 threads、current、personas 和当前会话最近 50 轮 messages |
| thread | 新建传 title、pinned、persona、prompt，修改另传 id、revision。删除传 id、revision、remove=true。总览不可删除 |
| model | 管理员传 action、revision（modelAccess.revision）、policyRevision（view.revision）。list、test、apply 另传 config，verify 核验当前配置，remove 停用，inherit 恢复环境变量。apply、remove、inherit 还需 confirmed=true。变更时关闭共享和自动研判 |
| settings | revision 与完整 policy。enabled、share、digest 为布尔值，interval 为 30、60、120、300 秒，threshold 为 1 至 10 次，grants 使用 rights 的键，scope 使用 devices 中的 id 与 identity |
| chat | text 最长 500 字。建议携带 thread 与 threadRevision（current.revision），非默认会话必填。单次自由提问传 askModel=true、revision（view.modelAccess.revision）及 policyRevision（view.revision）。策略或模型变更返回 409，需刷新并重新确认。返回 answer 和可能需要管理员确认的 plan。记忆和跟踪指令直接创建相应记录 |
| progress、stop | 在 chat 传 askModel=true、每次唯一的 generation 后，发送相同 generation 查询 active 和 preview 或请求终止。仅当前请求的管理员可见。终止成功时原 chat 返回 stopped=true |
| briefing、report | view.reports 返回本人的日历与最近 30 期。保存传 revision、enabled 和 calendar（zone、time、days）。读一期传 date、zone。暂停值班时不投递 |
| plan、confirm | 预览提交 kind、node 和必要的 value。批量以 nodes 数组代替 node，选 2 至 30 台。items 列出逐台影响，提交设备指令后返回 batchId、operations。view.pending 为本人的待处理指令。确认提交预览返回的 id 和 confirmed=true。相同提议成功后可在记录保留期内查回相同结果。过期或策略、设备变化后重新预览 |
| track、goal | 创建传 node、hours（1 至 720 的整数）。定时汇报另传 interval（分钟），条件跟踪改传 condition（online、ready、idle、delivered）。修改传 id、revision、state（active、paused、done）。仅定时计划支持修改 interval。条件计划查看 hits、observed、reason 与 outcome（met、expired、stopped），界面忽略其定时间隔和 next 值 |
| incident | id、revision、take（布尔值），接管或交还 |
| forget、clear | forget 使用本人偏好 id。clear 使用 thread、revision（current.revision）、confirm=true，清空本人指定会话与该会话待确认提议 |

chat 可附带 file 对象，name 为文件名，data 为标准 Base64，限制见[附件说明](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.117/docs/operations-agent.md#管理值班会话)。要求勾选模型分析且不会产生提议。单次模型问题还会携带会话表达偏好。

未勾选时省略 askModel 或传 false，明确本地指令始终优先。停巡或 share=false 时，单次分析不发送平台上下文，不采用模型的操作提议。巡检开启且 share=true 时才附带上下文。旧客户端缺少两个版本字段时，仅在巡检和共享均开启时保留原行为。digest 只用于自动研判。

model 的 config 含 kind（openclaw、openai、deepseek、ollama、compatible，旧 litellm 仍接受并在 view 中归为 compatible）、base、model、backup（可空）、timeout（5 到 60 秒）和 secret。原服务和地址下可传 keep=true 沿用后台保存的凭据并省略 secret。view.modelAccess 返回脱敏配置及本轮统计。view.modes 提供预置模式。plan 可传 kind=preset 与模式 ID value，返回确认预览。

### 控制台派单可靠性

从 rc.75 开始，`POST /api/jobs` 可带 `reliability` 对象。使用原账号的 `Idempotency-Key` 核对回执，示例请求如下。

```json
{
  "agent": "main",
  "prompt": "核对采购单并按获准流程创建订单",
  "reliability": {"kind": "order", "businessId": "ERP-2026-001"}
}
```

- `copy`、`analysis`、`query` 可省略业务编号。外部操作 `file`、`email`、`order`、`inventory`、`publish`、`approval`、`finance`、`other` 必须填写业务编号，禁止 `maxAttempts > 1` 和 `safeToReplay: true`。姓名、凭据等敏感值不应作为业务编号。已有编号换请求号重发返回 409。相同请求号且原始内容一致，返回原任务 ID。
- 以下管理接口仅接受管理员 POST JSON，禁止查询参数。 `/api/reliability/list` 可传 `view`（`attention`、`running`、`closed`、`all` 或 `checkpoints`）、`query`、`offset`，默认异常队列。每页最多 40 项。核查明细携带当前版本标记 `revision`。
- `/api/reliability/decide` 提交 `job`、`businessId`、`revision`、`note` 和 `action`。操作可选 `take` 接管、`release` 解除、`confirmed` 业务完成、`compensated` 已在外部补偿、`close` 终止及 `retry` 核实未执行后重试。只有文件重试额外要求 `fileVersion`，记录人工核对过的版本。不能替代外部的文件锁和版本检查。
- `/api/reliability/resume` 提交断点的 `workflow`、`job`、`revision` 和 `note`。处理说明 4 至 160 字。断点或证据变化返回 409，重新核查后再决定。
- SQLite 报空间不足后，`GET /healthz` 返回 503 和 `storage_full`。数据库恢复写入且复检通过后重新接受新派单。

### 设备保护与配置

rc.74 新增正式管理员接口 `GET /api/healing` 和 `POST /api/healing`。禁止查询参数。读取返回 `defaults`、`bounds`、`now` 和 `items`。每台设备包括策略、身份指纹、修订号、自动重启支持状态、最近诊断和一小时尝试次数。写入时提交以下结构，指纹、修订号取自刚读取的设备，首次配置的修订号为空字符串。一次 1 至 50 个不同目标，身份或修订冲突返回 409，整批不写入。

```json
{
  "targets": [{"node": "mini-01", "fingerprint": "<从读取结果复制>", "revision": ""}],
  "policy": {
    "enabled": true, "restart": false, "interval": 30, "failures": 3,
    "attempts": 2, "cooldown": 300, "cpu": 90, "memory": 92,
    "disk": 10, "retain": 50, "quarantine": true, "notify": true
  }
}
```

间隔和冷却以秒计，磁盘下限以 GB 计，CPU、内存及保留并发以百分比计。新版 Worker 可携带 `machine.recoveryGuard`。启用时心跳响应可含 `probeSeconds`，受控重启命令带 `healing: true`，执行前重新核对本机状态。

rc.73 新增管理员专用的配置核验接口。以下均使用 POST，禁止附带查询参数。

- `/api/device-config/overview` 接受 `{"nodes":["mini-01"]}`，每次 1 至 50 台，仅返回状态、计数、时间和原因。缺少报告、设备离线、正在应用与发现差异分别标记。
- `/api/device-config/read` 的每个条目增加 `diagnostics`，包括核验版本、目标值、设备保存值、运行证据来源、配置回执和最近变更。运行值缺失时不得推断已经生效。
- `/api/device-config/reconcile` 接受 `node`、运行参数名 `field`、核验版本 `revision` 和 `action`（`accept` 接受保存值，`except` 标记例外）。只更新控制端记录。设备身份、报告或目标已变化返回 409。
- 恢复可写字段时通过原有 `/api/device-config/apply` 重新确认，目标条目附上 `diagnosisRevision`。沿用设备授权、配置版本及批次防重检查。

| 接口 | 凭据 | 可访问位置 |
| --- | --- | --- |
| `/api/v1/…` 与 `/mcp` | 每个应用单独签发的 `cp_` 令牌 | 独立应用 HTTPS 入口或同机回环 |
| `/api/resource-policy`、`/api/services`、`/api/snapshots` 及其子路径 | 正式环境管理员 | 本机管理端或受管手机入口 |
| `GET /api/local-diagnostics` | 仅管理员，只读 | 本机管理端或受管手机入口 |
| `/api/apps`、`/api/jobs` 等管理接口 | 管理员或有相应权限的个人令牌 | 本机管理端或受管手机入口 |
| `/api/integration/jobs` | 单独配置的集成令牌 | 传统 Paperclip 等集成使用的服务端入口 |
| `/api/worker/hello` | 无，POST 空对象，仅返回入口类型和版本 | Worker 入口或同机回环 |
| `/api/enroll` 与其余 `/api/worker/…` | 一次性接入码或节点令牌 | Worker 入口或同机回环 |

令牌之间不能互换。第三方平台请使用应用接口。管理接口、Worker 和传统集成路径不会通过独立应用入口开放。本文时间戳均为 Unix 毫秒，路径中的 `{id}` 或 `:id` 需要替换为实际标识。示例内容不含可用令牌。

## 设备与服务状态

### 设备网络与位置

管理员 `GET /api/state` 在 `nodes[]` 返回 `site`、`siteRevision` 和可选的 `presence`。rc.70 起 `addresses` 最多一个设备地址，移除连接来源和代理转报。另有 `at`、`automatic`、`hidden`、`native`、`requested`、`panel`、`fix` 与可选 `region`。位置按采集时间在 24 小时后失效。

- 管理员 `POST /api/nodes/{id}/site` 提交 `{"site":"A 区 08 号机柜","revision":0}`，版本取 `siteRevision`。空字符串清除，最多 96 字。冲突返回 409。
- 管理员 `POST /api/nodes/{id}/locate` 提交 `{}`，仅限在线且开启原生定位的 Worker。请求进入心跳应答，90 秒后失效。每台每分钟最多一次。返回值只表示请求已提交。
- rc.71 起，同一 `locate` 接口也支持 `{"addressAt":采集时间戳}`，其中采集时间取 `presence.fix.at` 的毫秒整数。仅限 `addressLookup` 为真且匹配当前有效定位。Worker 使用本机记录的坐标请求 Apple 地图，状态见 `resolving` 和 `addressFailed`，结果为 `fix.address`。地址查询与刷新定位分别按每分钟一次限频，同一台设备同时只处理一个请求。
- 管理员 `POST /api/network-regions` 提交 `{"revision":0,"rules":["192.168.50.0/24 上海办公室"]}`，覆盖企业网段规则，版本取 `state.networkRegions.revision`。最多 128 条，使用私有 IPv4 网段，前缀最长 /30。
- Worker 心跳 `presence` 包含地址、开关、原生状态、面板状态、可选经纬度 `fix` 及 `locationAck`。调度端在应答中带 `locationRequest`，处理后 Worker 回传相同标识。心跳不能代替 macOS 授权。

管理端容器构建时可传入 `--build-arg CLAWPOOL_SOURCE_REVISION="$(git rev-parse HEAD)"`，请在干净的对应提交上构建。管理员读取 `GET /api/state` 时可见可选的 `controllerRevision`。管理概览和版本页显示该提交的前 9 位，便于区分同一候选版的不同源码构建。此字段是构建标注，不改变 Worker 发布版本和签名验证。

`GET /api/state` 中的 `nodes[].machine.transport` 只包含类别。取值为 `loopback`、`loopback-tls`、`private-tls`、`worker-lan`（已匹配当前私网 9443 入口）或 `https`。字段缺失表示待确认。若 `transportInferred` 为真，类别来自心跳请求信息，仅供排障。在线状态和凭据校验独立处理。

rc.72 起，管理员和运维员可通过 `machine.fixedUpgradeVersions` 查看设备最近心跳读取的固定版本清单，最多 128 项。缺失表示旧版未单独上报。该字段仅作展示。稳定版托管由 `machine.delegation.upgrades` 表示，核验到更高版本时可另有 `machine.managedStable`。清空固定清单不会关闭托管。

管理员和运维员还可读取 `machine.upgradeVersions`。缺失代表客户端未上报，空数组表示没有可用授权。提交升级命令时，每台目标设备必须已开启管理、授权所选版本且当前版本更低。候选版本来自固定清单，或设备单独委托后由 CLI 探测并在执行前复核的更高稳定版。下发前若授权或版本变化导致条件失效，系统取消对应操作。详见[升级指南](https://github.com/HappyStupidChild/clawpool/blob/main/docs/openclaw-upgrades.md)。

- [服务体检](https://github.com/HappyStupidChild/clawpool/blob/main/docs/managed-services.md)使用 `GET /api/services` 读取 `revision`、`required`、`locked`、`checks`、`containers`。保存时向同一路径 POST 当前 `revision` 和完整的 `required` 数组，初版为 0。清单过期或版本冲突时返回 409。此设置只改变体检统计范围。
- [调度端备份](https://github.com/HappyStupidChild/clawpool/blob/main/docs/managed-backups.md)使用 `GET /api/snapshots` 读取计划、清单和最近一次操作结果。`POST /api/snapshots/backup` 接受空对象，`POST /api/snapshots/verify` 接受由清单返回的 `{"id":"…"}`。HTTP 202 仅代表已受理，请轮询清单中的 `active` 和 `last`。接口不接收文件路径或密钥，不提供下载或恢复。清单支持 `?page=2`，每页最多 50 份。超出范围返回最后一页，`page` 与 `pages` 为实际页码和总页数。`count`、`autoCount` 和 `manualId` 覆盖全部页面。`manual` 为待替换的手动快照摘要，缺少时为 `null`。`verification` 按整个清单汇总通过、失败和待校验的数量 `passed`、`failed`、`pending`，另含最新通过副本的创建时间 `newest` 和首条失败记录的页码 `firstFailedPage`，无对应记录时为 `null`。
- `configured` 表示已配置存储和密钥，`enabled` 只代表自动计划开关。向 `POST /api/snapshots/schedule` 提交清单返回的完整 `schedule`，例如 `{"revision":0,"enabled":true,"mode":"daily","minutes":60,"at":"02:00","timeZone":"Asia/Shanghai"}`。支持 `daily` 和 `interval`，间隔范围 1 至 10080 分钟，时间为 24 小时制，时区为 UTC 或 IANA 地区名。HTTP 200 返回新的计划及修订号。修订冲突时返回 409，需重新读取。
- `POST /api/snapshots/delete` 仅接受当前快照的 `id`、文件修订标记 `revision` 和两个布尔值 `confirm`、`lastCopy`。用户确认后才可提交 `confirm: true`。最后一份须额外核对后提交 `lastCopy: true`，其他情况下须为 `false`。成功返回 HTTP 200 和 `{"id":"…","deleted":true}`。404 表示文件不存在，409 表示任务冲突、文件变化或确认条件不符。请刷新清单，避免自动重试。

`GET /api/local-diagnostics` 返回调度机最近一次体检的 `checkedAt`、`stale` 和 `checks`。每一项包含 `id`、`state` 和 `detail`。摘要缺失或报告格式不兼容时返回空列表，超过 180 秒标记过期。体检脚本与调度端版本可分别更新。体检会独立核对私网入口和本机运行版本。此接口不会触发命令执行。

管理员和运维员在正式环境的 `GET /api/state` 可读取 `controllerVersion`、`nodes[].workerVersion` 和 `workerReleaseVersion`。三个值分别为运行中的调度端、每台设备最近成功心跳和已验签的升级目标。目标为空时仍需获取签名包。管理员可在 `GET /api/worker-releases` 查看来源、最近检查时间和失败原因。`POST /api/worker-releases/check` 只接受空对象，异步刷新已发布版本，不修改执行机。

管理员可在 `GET /api/state` 的 `certificateMonitor` 查看 [Docker Worker 证书](https://github.com/HappyStupidChild/clawpool/blob/main/docs/docker-stack.md#证书管理与手动续签)报告。`mode` 为 `auto`、`paused`、`renewing` 或 `unknown`，`expectedRenewAt` 是估算值。模式未知时，`controlIssue` 可为 `unsupported`（受管模板或运行配置不匹配）、`unsafe`（地址、文件或挂载条件不满足）或 `unavailable`（控制状态不可读）。`events` 仅含时间与签发、续签或失败类型。`certificateAction` 表示最近的控制请求，`certificateCooldowns` 给出下一次允许暂停和立即续签的时间。接口不提供私钥、原始日志或 Caddy 管理地址。

从 rc.68 开始，报告格式兼容但采集器版本不同，管理员可在状态顶层看到 `collectorVersion`。报告无法读取时，`certificateReportIssue` 可为 `absent`（未找到）、`permissions`（权限异常）、`invalid`（内容异常）、`format`（格式不兼容）、`clock`（采集时间超前）或 `certificate`（证书摘要不完整）。`certificateMonitor` 为空时不要推断续签成败，不能用旧时间发起证书操作。

仅在 `certificateControlAvailable` 为真、报告有效且入口处于支持的模式时，管理员可以向 `POST /api/certificate-actions` 发送 `{"action":"renew","checkedAt":1797900000000}`。使用该报告的毫秒时间戳，操作可选 `pause`（暂停 1 小时）、`enable`（恢复自动）和 `renew`（立即续签并恢复自动）。HTTP 202 代表已排队。等待 `certificateAction.status` 变为 `succeeded`、`failed` 或 `expired` 并核对最新报告。409 表示状态变化、请求冲突或前提不满足，429 表示操作过于频繁。仅容器内本地代理可以通过回环领取和回传结果。

新版节点的 `machine.startup` 包含 `worker`、`gateway` 和 `remote`。前两项取值为 `ready`、`missing`、`disabled`、`stopped`、`mismatch` 或 `unknown`，远控客户端取值为 `running`、`installed`、`missing` 或 `unknown`。应同时核对节点心跳。离线设备只保留上次状态，客户端运行中不代表远控已获授权。

### 调度策略与存储配额

[管理中心的两页设置](https://github.com/HappyStupidChild/clawpool/blob/main/docs/operations.md#调整调度策略)由正式环境管理员维护。`GET /api/resource-policy` 返回 `dispatch` 和 `storage` 两个对象，各有独立的 `revision`、当前值 `values`、默认值 `defaults`、各字段上下限 `ranges`、最近操作人 `actor`、更新时间 `updatedAt`、采样时间 `now` 和影响估算 `impact`。初始修订号为 0，尚未保存时操作人和更新时间为空。

存储报告中的 `disk` 返回数据卷总量 total、可用 free 和估算可分配 allocatable，均为字节。数据库在内存或卷信息不可用时 disk 为 null。配置宿主体检时，host 返回系统盘 total、free 和 checkedAt。宿主数据过期或缺失时 host、allocatable 均为 null。主备模式还会返回工作库剩余容量 haRemaining，allocatable 取较小值。详见[配额说明](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.117/docs/operations.md#调整存储配额)。

先向 `POST /api/resource-policy/preview` 发送一个分类的完整设置。检查响应中的 `impact` 后，将同一请求体发给 `POST /api/resource-policy` 保存。两者均返回相应分类对象，预览时 `values` 仍为已保存值，`impact` 使用提交的新值。预览不写库、不占用执行位置。恢复默认设置也需要提交当前 `revision` 并将 `values` 设为该分类的 `defaults`。

```json
{
  "section":"dispatch",
  "revision":0,
  "values":{
    "cpu":90,"memory":85,"retain":50,"diskGB":20,
    "slotWeight":60,"cpuWeight":25,"memoryWeight":15,"preferenceMs":4500
  }
}
```

- `cpu` 和 `memory` 均为 1 至 100 的整数百分比，默认 92 和 88。任一达到阈值即视为资源紧张。允许自动降载的设备保留 `retain` 比例的并发，范围 1 至 99，默认 50，向下取整且至少为 1。`diskGB` 为 1 至 1024，默认 10，低于此值时提示磁盘空间不足。
- `slotWeight`、`cpuWeight`、`memoryWeight` 各为 0 至 100 的整数，合计必须为 100，默认依次为 60、20、20。使用当前并发占用率、CPU 和内存百分比计算加权负载分。`preferenceMs` 允许 0 至 20,000 毫秒，默认 4,500。填 0 关闭低负载及重派时优先换机的偏好。预检与派单保持一致，固定设备的限制仍会生效。
- `impact` 包含在线数 `online`、启用自动降载数 `auto`、预计并发改变数 `changed`、资源紧张数 `pressure`、磁盘告警数 `disk` 和最多 30 台样本 `rows`。`current` 为当前并发上限，`next` 为预计上限，`score` 为预计负载分。

```json
{"section":"storage","revision":0,"values":{"documentsMiB":1024,"artifactsMiB":512}}
```

- `documentsMiB` 为上传资料配额，`artifactsMiB` 为产出文件配额，两个字段均以整数 MiB 表示，默认 512，最小 1。读取 storage.ranges 对应字段的上下限。上限取原配额与当前可分配整数 MiB 中的较大值，体检缺失时仅可保留或下调。预览与保存均会重新核对，超出动态范围返回 409。按账号分别计量。下调不删除文件，也不影响已预留产出空间。后续上传超限返回 413，新增产出或手动重试无法预留空间时返回 422。
- 此分类的 `impact` 包括有占用的账号数 `accounts`、已用资料 `documents`、已用产出 `artifacts`、已预留空间 `reserved`、资料已满账号数 `documentFull`、不足以预留下一份产出的账号数 `artifactFull` 和使用比例最高的 30 个账号的 `rows`。所有用量均为字节，不返回文件内容或名称。
- 两类 POST 请求只接受上述字段，最大 1,024 字节。参数无效或保存值未改变返回 400，非管理员或演示环境返回 403，修订号冲突返回 409。收到冲突或未能确认写入结果时重新读取设置，不要直接重发。成功保存后修订号加一，并记入审计。

## 外部应用接口

从 rc.92 起新增[绑定业务表单](api-center.md)。对接新能力请先读绑定清单，检查 `form`。`required` 禁止纯文本新单，`optional` 允许两种模式。当 `stale` 为真时必须先复核版本，不能再提交旧表单。未配置表单的能力继续使用文本。

### 按应用 ID 绑定入口

RC51 起推荐为每个连接固定应用 ID。以下通用 HTTP 路径的 `/api/v1` 均可替换为 `/api/v1/apps/{appId}`，例如 `GET /api/v1/apps/sales-pilot/capabilities`、`POST /api/v1/apps/sales-pilot/jobs`。绑定远程 MCP 使用 `POST /api/v1/apps/sales-pilot/mcp`。令牌照常通过 Bearer 头提供。路径中的应用 ID 必须与令牌所属应用完全匹配，大小写不符返回 403，不创建任务。应用 ID 长 1 至 64 个字符，限英文字母、数字、下划线与短横线，以字母或数字开头。保留名称及类似凭据的字符串不能作为绑定 ID。

- 绑定清单额外返回顶层 `appId`，包括 MCP 的 `clawpool_capabilities`。请核对返回值与预期完全一致。其他任务、结果、回执、额度和去重语义不变。旧入口按原格式工作。
- `GET /api/v1/apps/{appId}/openapi.json` 按指定 ID 生成公开模板。所有操作的路径都带同一前缀，`servers` 仍指向应用根地址。模板不能证明应用已存在或授权有效。
- 管理员的 `GET /api/state` 中，`apps[].catalogReadAt` 是当前令牌和授权下首次生成绑定清单的 Unix 毫秒时间戳。没有记录或应用已失效时为 `null`。轮换、授权或限额变更会清空。`lastUsedAt` 表示应用最近调用时间，两者含义不同。外部客户端、运维员和员工不会收到管理标记。
- 自建代理需完整保留绑定路径。旧服务器、错误路径或代理不兼容时停止联调。用原应用查询原号，确认请求状况后再继续。请勿自动改用通用路径重试。

### 通用入口

所有路径都相对于调用方可访问的应用根地址，例如 `https://apps.example.com`。业务请求带 `Authorization: Bearer <应用令牌>`。发送 JSON 时使用 `Content-Type: application/json`，回执查询请求体最多 32 KiB，其余应用请求体最多 128 KiB。避免添加尾斜线、查询参数或自定义路径前缀。应用接口拒绝不受信的 `Origin`，优先在受管后端调用。

| 方法与路径 | 用途 | 正常响应 |
| --- | --- | --- |
| `GET /api/v1/openapi.json` | 公开 API 描述，无需令牌 | 200。`servers[0].url` 为生效的应用根地址，未配置时为 `/`。导入后手工核对地址 |
| `GET /api/v1/capabilities` | 查询本应用获准的能力、额度、到期时间和演示标记 | 200，返回能力清单 |
| `POST /api/v1/jobs` | 按能力 ID 异步提交任务 | 201，重复请求 200，均返回任务信息 |
| `POST /api/v1/receipts` | [用原请求号批量核对本应用回执](#按原请求号核对回执) | 200，按提交的查询顺序返回 `items` |
| `GET /api/v1/jobs/{id}` | 以任务 ID 查询本应用创建的任务 | 200，返回任务信息 |
| `POST /api/v1/jobs/{id}/cancel` | 撤回待审或排队任务，推荐发送 `{}`，也支持空请求体 | 200，已取消时再次调用仍为 200 |
| `POST /mcp` | 同一授权下的 MCP JSON-RPC 服务，工具及协议见 [MCP 手册](mcp.md) | 200 或通知的 202，协议错误按 JSON-RPC 处理 |

### 能力清单

从 rc.68 开始，清单可返回顶层布尔字段 `submissionsPaused`。为 `true` 时即使设备为 `ready` 且 `quota.blockers` 为空，也不能提交新任务。字段缺失时按未暂停处理，其他类型视为响应异常。MCP 能力清单采用同一规则。暂停后，同一应用、同一请求号、同一能力和原始正文仍能返回原任务。对原任务的读取、核对回执与撤回继续使用原接口。

```json
{
  "capabilities": [
    {"id":"brief","description":"根据用户提供的文本整理简报","availability":"ready","approval":true,"desktop":false,"timeoutSec":300}
  ],
  "limits":{"dailyLimit":100,"maxActive":5,"today":0,"active":0},
  "quota":{"checkedAt":1798761600000,"dailyResetAt":1798848000000,"dailyRemaining":100,"activeRemaining":5,"blockers":[]},
  "expiresAt":1802592000000,
  "demo":false
}
```

能力清单里的 `quota` 适用于整个应用。`checkedAt` 是控制端的检查时间，`dailyResetAt` 是下一个 UTC 零点，均为 Unix 毫秒。`dailyRemaining` 和 `activeRemaining` 分别是今日可再提交的次数与未完成任务的空位数。下调上限后余量最少为零。`blockers` 按顺序列出已用尽的 `daily`、`active`，例如 `["active"]` 表示未完成名额已满。跨日只重置每日计数。

新业务先核对 `submissionsPaused` 缺省或为 `false`、`quota.blockers` 为空，再检查具体能力的设备状态。旧版控制端没有 `quota` 时按 `limits` 计算两项余量。检查不预留额度，也不包含请求频率限制。旧业务仍可[核对回执](#按原请求号核对回执)。参见[各平台接入示例](platforms.md#读取能力与额度)。

`ready`、`busy`、`unavailable` 分别表示可接单、繁忙、当前无符合条件的执行目标。提交接口不保证立即有空位，当前繁忙或不可用时仍可能受理。`approval` 表示是否逐次审批，`desktop` 表示独占桌面。`timeoutSec` 针对执行阶段。应用接口不披露管理端配置的节点、目标智能体或原始执行错误，返回的业务文本需自行做敏感信息审查。

### 提交和查询

`POST /api/v1/jobs` 仅接受以下三个字符串字段。`capability` 必须与能力清单中的 ID 大小写一致。`requestId` 为业务方生成并持久保存的幂等请求号，格式为 `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`。`prompt` 须为有效 Unicode 文本，去除空白后非空，原文不超过 16000 个 UTF-16 码元，不能包含 NUL 或应用令牌。节点、智能体、工具权限、超时和重试策略不能由调用方指定。

```json
{"capability":"brief","requestId":"sales-001","prompt":"仅回复联调成功，不调用工具。"}
```

首次响应示例，`id` 由调度器生成，后续路径使用此值。

```json
{
  "id":"68d2450e-0af3-47b3-99ec-c1eea41df329",
  "capability":"brief",
  "requestId":"sales-001",
  "status":"pending",
  "createdAt":1800000000000,
  "updatedAt":1800000000000,
  "output":"",
  "reason":"等待管理员审批",
  "duplicate":false
}
```

- **幂等**。同一应用内复用同一请求号、能力与完全相同的正文时，返回原任务当前状态和 `duplicate:true`，不再占用任务名额。正文换行或空格改变也会产生冲突。令牌轮换保留幂等记录，新建应用单独计数。这里的请求号必须放在正文中，仅发送 `Idempotency-Key` 头无效。
- **查询**。建议每 3 秒或更长间隔查询一次，设置总等待时间。查询和取消返回相同的任务结构，省略 `duplicate`。按 `status` 做判断，`reason` 供人阅读。仅 `succeeded` 返回结果文本，其余状态 `output` 为空字符串。即使成功也应检查[结果完整性](#结果完整性)。
- **等待**。审批中的 `pending` 和已批准或免审的 `queued` 分别在提交后 1 小时、24 小时仍未推进时自动取消。两者从同一个 `createdAt` 计时。运行中 `running` 无法撤回。
- **结束**。`failed`、`cancelled` 和 `review` 都应停止轮询。`review` 表示结果不确定，须人工核查。核查结案会改为 `cancelled`，无法据此断定外部操作未发生。应用任务只尝试一次，不自动重派。需重新执行时先核实影响，由原应用发起新的业务请求。
- **额度**。`today` 统计自 UTC 零点以来创建的任务，包括失败和取消。`active` 统计全部 `pending`、`queued`、`running`，跨日继续计入。每个应用在单个调度进程内共享每 60 秒 600 次的已认证请求上限，含远程 MCP、查询和重复提交。任务配额与请求频率分别计算。

### 按原请求号核对回执

提交时已生成原业务请求号 `requestId`，但调用方没收到任务 ID，或需要同步多项业务的状态时，用应用令牌向 `POST /api/v1/receipts` 发送以下形式的 JSON。请求体必填 `requestIds`，可选布尔值 `includeOutputWarnings`，默认为 false。每次 1 至 50 个唯一的原请求号，区分大小写，每个沿用提交格式。请求号不能包含匹配 `cp_[A-Za-z0-9_-]{43}` 的令牌特征。新提交也执行这条限制。持有历史任务 ID 时仍可按任务 ID 查询。不要在 URL 或请求体放凭据。

```json
{"requestIds":["sales-001","sales-002"]}
```

```json
{
  "items": [
    {"requestId":"sales-001","found":true,"id":"565a650a-363f-4cb2-86e0-1fa37c4d7054","capability":"brief","status":"pending","createdAt":1780000000000,"updatedAt":1780000000000,"needsReview":false},
    {"requestId":"sales-002","found":false}
  ]
}
```

- 按输入顺序逐一返回。其他应用的同号任务不会出现在结果中。时间为 Unix 毫秒。没有指令、输出、设备名、令牌或审批人的信息。需要结果时，使用对应的 `id` 调用 `GET /api/v1/jobs/{id}`。
- `found:false` 只代表当前应用未查到该号。提交可能仍在传输。先核对应用与请求号，稍后再查，切勿据此触发自动重发。命中时也应核对原单据与能力，不能凭请求号证明正文一致。
- RC48 起可传 `{"requestIds":["sales-001","sales-002"],"includeOutputWarnings":true}`。命中且 `status="succeeded"` 时额外返回 `outputWarning`，值为 `""` 或[四类警告](#结果完整性)之一。空字符串仅表示未发现已知警告。非空、缺字段或格式异常时暂停处理并人工核对。其余状态及未命中项不含该字段。省略参数或传 false 保持原回执格式。旧版服务会拒绝新增参数，先升级控制端。
- `needsReview:true` 包括 `review` 和核查后人工关闭的 `cancelled`。先核对业务系统的实际结果。其他状态也不能单独证明业务写入是否发生。
- 查询不创建或重试任务，不消耗任务名额。外部查询仍计一次应用接口访问，遵循应用的限流、使用时间更新及过期清理。轮换令牌后，新令牌可以查同一应用的旧请求。已移除的能力仍保留历史回执。
- **管理入口**中，管理员可向 `POST /api/apps/{app}/receipts` 发送相同请求体，核对相同结构的回执。必须使用精确应用 ID，可查过期或撤销应用的历史。默认只读已保存的状态，不触发清理。管理员可用请求头 `X-ClawPool-App-Status: effective` [按到期时间核对](#应用工单)。应用不存在返回 404，角色权限不足返回 403。两个接口均不接受查询参数或多余字段。

### 应用 REST 错误

通常返回 `{"error":"错误说明"}`。以下为常见情况，接入层也可能提前拒绝不匹配的路径。

| HTTP | 处理方式 |
| --- | --- |
| 400、413、415 | 检查字段、字符、JSON 对象、请求体大小和内容类型 |
| 401 | 检查应用令牌格式、轮换、撤销和到期情况 |
| 403 | 核查能力授权或请求来源。不要绕开来源校验 |
| 404 | 核对路径和任务归属。其他应用的任务与不存在的任务都返回 404 |
| 405、406 | 检查 HTTP 方法和 MCP 的 `Accept` 请求头 |
| 409 | 请求号已用于不同内容，或当前任务状态不允许取消。先核对原请求和任务状态 |
| 423 | 应用暂停新单。仅核对已有请求，等待管理员恢复，不自动重投 |
| 429 | 降低频率，核对每日与未完成额度。不要并发重试 |
| 5xx 或传输中断 | 若已知任务 ID，优先查询。提交结果未知时用原业务请求号查回执，核对后再决定是否重试 |

## 管理员配置应用

### 管理业务表单

正式管理员 POST `/api/app-forms/view`，传 `appId` 和 `capability`。返回 `base`、`revision`、`tokenVersion`、`settingsVersion`、最近 20 次发布 `versions` 及当前能力的 OpenAPI 文档 `openapi`。表单过期待复核时 `openapi` 为空。

POST `/api/app-forms/publish` 需唯一 `Idempotency-Key`。传相同两个 ID、上述四个版本字段、`confirmed: true` 和完整的 `definition`。返回发布的 `version`、两个 ID 和 `duplicate`。同号同内容只确认原发布。表单格式、兼容性和回执语义见[API 管理](api-center.md)。

以下操作仅管理员可以执行。使用管理入口及管理员身份，禁止在第三方工作流中使用此凭据。审批前要读取任务详情核对完整内容，不能仅凭列表摘要批准。

| 方法与路径 | 请求或返回 |
| --- | --- |
| `GET /api/state` | 管理员可见 `appUrl`、`apps`、`appApprovals`、`appApprovalCount`。待审摘要按有效审批截止时间升序最多返回 100 条。`prompt` 最多包含前 81 个字符，审批前须读取单条原文 |
| `POST /api/apps` | 下例创建应用，201 返回 `{id,token,expiresAt}`，明文令牌仅返回一次 |
| `POST /api/apps/{app}/settings` | 修改[应用资料或新单开关](#应用资料与新单开关)，两种操作分开提交 |
| `POST /api/apps/{app}/grants/preview` | 预览替换完整能力清单和两项额度的影响 |
| `POST /api/apps/{app}/grants/apply` | 确认后同时更新授权、处理受影响的等待任务并记入审计 |
| `GET /api/apps/{app}/grants/history` | 按页或按变更编号查询记录 |
| `POST /api/apps/{app}/rotate` | 传 `{"days":30,"tokenVersion":1,"revision":0,"settingsVersion":0}`，200 返回新令牌及到期时间。旧令牌立即失效，可续发过期但未撤销的应用 |
| `POST /api/apps/{app}/revoke` | 传 `{"tokenVersion":1,"revision":0,"settingsVersion":0}`，返回 `{id,cancelled}`，`cancelled` 为撤销时取消的待审或排队任务数。已撤销应用不能轮换 |
| `POST /api/apps/orders` | [应用工单](#应用工单)，按应用、请求号、审批决定和执行结果查询 |
| `POST /api/apps/{app}/receipts` | [按原请求号核对回执](#按原请求号核对回执)，只查指定应用 |
| `GET /api/apps/approvals` | 查询全部有效待审任务，支持筛选与分页 |
| `GET /api/apps/{app}/jobs/{id}/review` | 单项核对、查询决定和当前状态 |
| `POST /api/apps/{app}/jobs/{id}/approve` | 批准并排队，状态为 `queued` |
| `POST /api/apps/{app}/jobs/{id}/reject` | 拒绝，状态为 `cancelled` |

轮换和撤销从管理员 `GET /api/state` 的同一应用读取 `tokenVersion`（正整数）、`revision` 和 `settingsVersion`（均为非负整数）。rc.68 控制台在打开确认窗口时固定这三项，任一版本不符、应用不存在或已撤销返回 409。即使轮换前后到期时刻相同，令牌版本也会变化。兼容旧版仅传前两项，或同时省略三个版本号的写法。省略的版本不检查冲突，升级后请刷新所有终端。

下面是 `POST /api/apps` 的示例请求。

```json
{
  "id":"sales-pilot",
  "name":"销售简报试用",
  "days":1,
  "dailyLimit":5,
  "maxActive":1,
  "capabilities":[
    {
      "id":"brief",
      "description":"根据用户提供的文本整理简报",
      "nodes":["mini-02"],
      "agent":"writer",
      "byRole":false,
      "approval":true,
      "desktop":false,
      "timeoutSec":300
    }
  ]
}
```

- 应用 `id` 全局唯一，应用内的能力 `id` 也须唯一，查重不区分大小写。ID 和目标 `agent` 采用请求号格式，避开保留名 `constructor` 和 `prototype`。`name` 最多 64 个 UTF-16 码元，`description` 最多 240，均须单行非空且无首尾空白。
- `days` 为 1 至 365，默认 30。`dailyLimit` 为 1 至 100000，默认 100。`maxActive` 为 1 至 1000，默认 5。每个应用允许 1 至 32 项能力。
- 每项至少提供 `id`、`description`、`nodes` 和 `agent`。`nodes` 为 1 至 256 台已登记且具有设备指纹的受管节点 ID，不可重复。`byRole` 默认 `false`，设为 `true` 时将 `agent` 作为角色匹配。可选 `tag` 限定设备标签，`skill` 要求智能体有已启用且可用的对应技能。`timeoutSec` 为 30 至 3600，默认 300。
- `approval` 默认 `true`。`desktop` 默认 `false`，若为 `true` 则必须保留逐次审批。调度条件不能取代对实际执行端的安全限制。
- `apps[]` 包含授权范围、可用性、时间及 `stats` 的使用量与费用估算，不返回明文令牌。`quota` 与同一时刻的能力清单口径一致。`tokenVersion` 仅供管理员识别令牌轮换，升级时已有应用从 1 起算。轮换会递增该值，即使新旧有效期相同也需重新核对。调整授权与额度使用下方接口，首次修改前 `revision` 为 0。过期或撤销会取消待审与排队任务，运行中任务需另行跟踪。

### 应用资料与新单开关

从 rc.68 开始，创建应用时可增加以下可选字段。平台和环境默认值是空字符串。应用名称、平台、环境及负责人仅供管理使用，不出现在外部能力清单。

| 字段 | 含义 |
| --- | --- |
| `platform` | 空字符串、`dify`、`n8n`、`openclaw`、`paperclip`、`coze`、`langchain`、`mcp`、`http`、`custom` 或 `other` |
| `environment` | 空字符串、`development`、`staging` 或 `production` |
| `ownerLabel` | 负责人或团队，单行，最多 64 个 UTF-16 码元，默认空字符串 |
| `submissionsPaused` | 布尔值，默认 `false`。只影响新任务，独立于额度、令牌和授权版本 |

管理员在 `POST /api/apps/{app}/settings` 请求中传入与路径大小写一致的 `confirmId` 和全部三个版本号，再选择以下一种操作。

- **资料**　同时传入 `name`、`platform`、`environment`、`ownerLabel`，不能改变应用 ID 或新单开关。
- **开关**　仅追加 `submissionsPaused`，暂停传 `true`，恢复传 `false`。例如 `{"confirmId":"sales-pilot","tokenVersion":1,"revision":0,"settingsVersion":0,"submissionsPaused":true}`。

成功返回 `{id,action,settingsVersion}`，其中 `action` 是 `profile`、`pause` 或 `resume`。设置版本从 0 开始递增。已撤销、开关已在目标状态、版本不符或恢复时令牌已过期返回 409，客户端应重新读取。令牌轮换不改变新单开关。授权变更预览也返回 `tokenVersion` 和 `settingsVersion`，暂停期间另返回 `submissionsPaused: true`。预览后若改动应用资料或开关，必须重新预览。

### 应用工单

管理员向管理入口 `POST /api/apps/orders` 提交不超过 32 KiB 的 JSON 对象，不能附加 URL 参数。仅查询已接收的外部应用请求，保留已撤销应用及已移除能力的历史。`{}` 列出最近提交的 20 条。查询不执行过期清理、不记应用调用次数、不发起审批。

```json
{"appId":"sales-pilot","period":"7d","mine":true,"filter":"attention","page":1}
```

| 可选字段 | 取值与含义 |
| --- | --- |
| `appId`、`capability`、`requestId`、`actor` | 分别为应用 ID、能力 ID、原请求号、处理人账号，区分大小写精确匹配 |
| `decisionId` | 完整审批 UUID，忽略大小写。原请求号、审批号均只在各自应用内唯一 |
| `mine` | 布尔值，默认 `false`。设为 `true` 只查本人做过决定的工单 |
| `action` | `approve`、`reject`、`none` 或空。`none` 表示没有人工决定记录，包含待审批、自动排队或旧任务 |
| `period` | 按提交时间取近 `24h`、`7d`、`30d`，起止时间均包含。空值查全部时间 |
| `page` | 1 至 1000000 的整数，默认 1。按提交时间倒序，同一时刻后入库优先 |
| `filter` | 空值查全部。`pending` 待审批，`active` 排队中或执行中，`done` 已完成，`cancelled` 已取消，`attention` 需关注 |

所有条件取交集。返回 `{now,page,pageSize,total,counts,items}`。`total` 是符合全部条件的数量。`counts` 含 `all,pending,active,attention,done,cancelled`，只忽略 `filter`。「需关注」包括失败、待核查、人工核查关闭的已取消任务，以及存在内容提醒的成功任务。可与「已完成」「已取消」重叠。各页反映查询时的状态。

每项为 `{id,appId,capability,requestId,status,createdAt,updatedAt,needsReview,outputWarning,decision}`，时间均为 Unix 毫秒。`decision` 是实际保存的 `{action,actor,at,decisionId}`，历史记录可能没有审批编号。无决定时为 `null`。不能从当前的取消或成功状态推断曾经拒绝或批准。`needsReview` 为待核查或人工核查关闭。`outputWarning` 为空字符串或 `empty`、`truncated`、`invalid`、`omitted`。列表不返回指令、结果正文、授权配置或核查说明。详情与审批操作仍分别校验访问权限。

**到期状态**　工单与审批详情自动按控制端时间处理。应用失效、待审批已满一小时，或自提交起已满 24 小时仍在队列时，相关等待项显示为 `cancelled`。不会改变已运行的任务，也不会伪造关闭时间，`updatedAt` 仍取最后一次写入。管理员请求 `POST /api/apps/{app}/receipts` 和 `GET /api/jobs/{id}` 时可携带 `X-ClawPool-App-Status: effective` 获得同一判定。旧客户端不带该请求头仍读取数据库保存的状态。新版控制台已默认携带该头，管理代理应保留它。外部应用仍使用各自的 `/api/v1` 或 MCP 接口。

### 应用审批中心

以下读写入口仅限管理员。应用令牌、执行机身份和普通个人账号不能审批。列表与单项读取不会修改队列、用量、访问时间或审计。外部调用方继续用 `GET /api/v1/jobs/{id}` 查询任务状态。

**查询待审批任务**　`GET /api/apps/approvals?appId=sales-pilot&urgent=1`，参数可省略。各条件取交集，每个键只能传一次。

| 参数 | 含义 |
| --- | --- |
| `appId`、`capability`、`requestId` | 分别按应用 ID、能力 ID、业务方原请求号精确匹配，区分大小写 |
| `urgent=1` | 只看 10 分钟内到期的有效请求，含恰好 10 分钟 |
| `desktop=1` | 只看需要独占桌面的请求 |
| `after` | 上页 `nextAfter` 的原值，同时保留原筛选参数 |

返回 `{now,total,urgent,desktop,items,nextAfter}`。三个计数均覆盖筛选后的全部匹配项，分类可重叠。每页至多 25 条，按有效审批截止时间升序，同一时刻按入队顺序。`nextAfter` 为 null 表示结束。分页期间允许任务离开队列，重新查询第一页获取新到达或新进入紧急范围的请求。影响待审顺序的令牌轮换会使旧游标返回 409，请从第一页重查。无效参数或跨筛选条件复用游标返回 400。

每项含 `id,appId,name,capability,requestId,createdAt,expiresAt,desktop,agent,byRole`。`name` 为来源应用的当前名称，对账请按 `appId` 和 `requestId` 关联。`expiresAt` 为提交后 1 小时与当前应用令牌到期时间的较早者。时间为 Unix 毫秒，刚到截止时即不再允许批准。

**核对与决定**　`GET /api/apps/{app}/jobs/{id}/review` 必须匹配该应用与任务，无查询参数。返回上述字段及 `now,status,prompt,rule,decision`。仅有效的 `pending` 请求提供完整指令和含 `availability` 的授权能力。其他状态返回 `prompt:""` 和 `rule:null`，此时 `expiresAt` 不代表历史实际审批时间。`decision` 为 null 表示当前无决定凭证，不能推断为批准或拒绝。

逐项核对后，向 `POST /api/apps/{app}/jobs/{id}/approve` 或 `…/reject` 提交 `{"decisionId":"b441b27e-f4ec-4fcd-bc4a-152f51ca6f57"}`。每次审批生成新的 UUID，事先在本地保留。成功返回 `{id,status,decision}`，其中 `decision` 包含 `decisionId,actor,action,at`，`action` 是 `approve` 或 `reject`。同一应用的编号不能复用。任务已处理、审批已过期或编号已使用返回 409。旧客户端可继续传 `{}`，成功返回 `{id,status}`，记录的 `decisionId` 为 null。

**网络中断**　只读查询同一任务的 `review`，比对编号和审批动作。即使随后任务完成、被撤回或应用停用，原决定仍然可查。恢复备份只包含备份时已有的记录，恢复后的任务状态需另行核实。更早版本的历史决定不会从当前任务状态推断。查询流程见[手机操作手册](apps.md#应用审批中心)。

### 应用授权变更

只有管理员可以通过本机或手机管理入口操作。外部调用平台不能修改自身权限。应用 ID 区分大小写。创建、预览和确认的请求体最大 768 KiB，创建与编辑共用能力校验规则。[手机操作步骤](apps.md#修改已有应用授权)

1. 读取 `GET /api/state` 中目标应用的 `revision`。预览和确认均提交**完整能力清单**。逐项使用创建接口的字段，去掉只读的 `availability`。遗漏原能力等同删除，至少保留一项能力。不能在这里更改应用 ID、名称、令牌或到期时间。
2. `POST /api/apps/{app}/grants/preview` 只接受如下四个字段，无查询参数。预览不修改队列、额度、最近调用时间或操作记录。

```json
{
  "revision": 0,
  "dailyLimit": 25,
  "maxActive": 3,
  "capabilities": [
    {
      "id": "brief",
      "description": "将公开材料整理为简报",
      "nodes": ["mini-02", "mini-03"],
      "agent": "brief",
      "byRole": true,
      "approval": true
    }
  ]
}
```

3. 返回 `{id,revision,tokenVersion,settingsVersion,confirmation,now,limits,proposed,changes,impact}`。暂停新单时还返回 `submissionsPaused: true`。如令牌或设置版本与编辑前不一致，请先重新读取资料。`limits` 包含当前 `dailyLimit,maxActive,today,active`，`proposed` 为两项新额度。`changes` 各项包含 `id,kind,fields,before,after`，`kind` 可取 `add,remove,update`，`fields` 为被修改的字段名。只改变能力或设备排列顺序不算修改。没有变更时 `confirmation` 为 `null`。
4. `impact.pending` 和 `impact.queued` 是变更或删除的能力下将被取消的待审批和排队请求数。超过等待时限的请求不计入，按超时处理。`impact.running` 是仍将继续执行的数量。修改说明或超时也会使该能力的等待任务取消。取消不会退回当日次数。调整额度本身不取消任务。
5. 明确确认后向 `POST /api/apps/{app}/grants/apply` 提交相同的四个字段，另加预览的 `confirmation`、完整的 `confirmId`（目标应用 ID）、`confirm:true` 和本次操作唯一的 `changeId`（UUID）。成功返回 `{id,revision,changeId,impact}`，版本加一。控制端重新核对操作人、版本、令牌是否轮换、授权方案、受影响任务的 ID 和状态。变更额度时还核对当前用量。冲突返回 409，需刷新并重新核对。未找到应用返回 404。
6. 提交结果不明时，先查 `GET /api/apps/{app}/grants/history?changeId=<UUID>`，不要自动重发。暂时没查到返回 200 与空 `items`，稍后再次查询。查列表用 `?page=1`，每页 20 项，按版本倒序，两种参数互斥。响应为 `{id,revision,total,page,items}`。记录含版本、变更编号、操作人、时间、修改前后额度、任务影响和每项能力变更的 ID、类型、字段名。不会在变更记录中保存凭据、指令或能力说明原文。
7. 外部应用继续使用原令牌和请求号。新请求按新授权执行。原请求号、能力、正文完全一致时，即使能力已删除也返回原任务和 `duplicate:true`，不创建新任务。对已删除能力的新请求返回 403。更换团队时请新建独立应用。

## 控制端和 Worker 接口

下面的示例和运维脚本适用于完整控制端项目，独立应用接入包不含部署环境。管理操作和数据范围详见完整包的 `docs/operations.md`，多入口和回写见 `docs/business.md`。

所有写入使用 JSON 请求体。控制端认证头为 `Authorization: Bearer <token>`。远程管理请使用受管网络的 HTTPS 入口。管理令牌可读取所有任务和结果，仅在可信操作端使用。下表中的 ID 均为接口返回的标识。

| 方法与路径 | 权限 | 用途 |
| --- | --- | --- |
| GET /healthz | 无 | 进程在线检查 |
| GET /api/state | 已登录用户，各角色内容不同 | 节点、任务统计、最近的任务与事件 |
| GET /api/nodes/:id/outages | 管理员、运维员 | [离线巡检与中断记录](#离线巡检与中断记录)，按设备分页查看心跳中断 |
| GET /api/nodes/impact | 管理员、运维员 | 需要跟进的设备和各类任务数量 |
| GET /api/nodes/:id/impact | 管理员、运维员 | 设备当前任务及近 24 小时记录 |
| GET /api/jobs/:id/attempts | 管理员、运维员 | 逐次执行轨迹 |
| GET /api/blueprints 或 /api/blueprints/:id | 管理员、运维员 | 查询岗位方案、最近批次与智能体差异 |
| POST /api/blueprints | 管理员 | 创建岗位方案 |
| POST /api/blueprints/:id/update | 管理员 | 按版本编辑方案，需另行应用 |
| POST /api/blueprints/:id/apply 或 /detach | 管理员 | 批量应用或解除关联 |
| POST /api/blueprints/:id/undo 或 /delete | 管理员 | 回退整批或删除无关联方案 |
| POST /api/nodes/:id/agents/:agent | 管理员 | 覆盖指定节点上单个 Agent 的暂停、并发、角色策略 |
| POST /api/nodes/:id/start | 管理员 | 使用预先绑定的 LOM 或 Home Assistant 送出开机请求 |
| POST /api/nodes/:id/unlock | 管理员 | 取得事先核验的 SSH 别名，操作员自行在终端解锁 |
| POST /api/nodes/:id/vault | 管理员 | 仅保存 Bitwarden 项目 UUID，空字符串解除关联 |
| POST /api/nodes/:id/vault/open | 管理员 | 按用途生成受限的保险库项目链接并记录事件 |
| POST /api/nodes/:id/settings | 管理员 | 设备名、部门、分组、Agent 限定和自动降载 |
| POST /api/nodes/:id/remote 或 connect | 管理员 | 绑定或解绑 RustDesk ID，记录原因并返回连接入口 |
| POST /api/policies | 管理员 | 配置全局或分组的调度约束 |
| POST /api/commands | 管理员、运维员 | 提交受控运维申请，可使用请求号防止重复提交 |
| POST /api/commands/history | 管理员、运维员 | [运维历史](#运维批次与处理记录)分页、筛选与各状态计数 |
| POST /api/commands/batches | 管理员、运维员 | [按批次](#按批次查看进度)分页与整批设备状态 |
| POST /api/commands/receipt | 管理员、运维员 | 按本人请求号查回原批次，可选原设备顺序 |
| GET /api/commands/:id | 管理员、运维员 | 单项运维详情、期限与处理记录 |
| POST /api/commands/:id/approve、reject、resolve | 管理员 | 批准、拒绝、核查结果后结案 |
| POST /api/commands/:id/cancel | 管理员或提交者 | 撤销未执行的操作 |
| POST /api/users | 管理员 | 创建个人账号，令牌仅在成功响应中提供一次 |
| POST /api/users/:id/profile | 管理员 | 设置或清除个人账号显示名 |
| POST /api/users/inactive/list | 管理员 | 分页查询停用账号 |
| POST /api/users/:id/transfer/preview 和 /transfer | 管理员 | 预览并确认调岗或角色变更 |
| POST /api/organization/departments 和 /positions | 管理员 | 登记、编辑、归档、恢复部门和岗位 |
| GET 或 POST /api/organization/positions/targets | 管理员 | 读取岗位成员或按预览版本提交完整名单 |
| POST /api/nodes/:id/settings/preview | 管理员 | 核对设备变更所属部门的影响 |
| GET /api/users/:id/lifecycle | 管理员 | 查在用个人账号的签发版本、时间与停用影响 |
| POST /api/users/:id/rotate | 管理员 | 确认换发个人令牌，保留原身份及其工作 |
| POST /api/users/:id/revoke | 管理员 | 永久停用账号，撤回未执行的工作 |
| POST /api/users/:id/scope/preview | 管理员 | 预览在用员工的目标和受影响工作数量 |
| POST /api/users/:id/scope | 管理员 | 确认修改员工的派单授权，保留部门和个人令牌 |
| POST /api/users/target-guides/list | 管理员 | 按部门、派单方式和填写情况查询[派单说明](#部门派单说明) |
| POST /api/users/target-guides/save | 管理员 | 按当前版本填写、修改或清除一项目标的说明 |
| POST /api/workflows、/api/workflows/:id/cancel | 管理员、运维员 | 创建工作流，核对当前步骤后取消 |
| POST /api/workflows/:id/decision | 管理员 | 核对本组指令、通过或拒绝待审组 |
| POST /api/workflows/history、/api/workflows/receipt | 管理员、运维员 | 只读查询工作流历史或本人启动回执 |
| GET /api/workflows/:id | 管理员、运维员 | 查看全部步骤的派单条件、任务 ID 和实际领取者 |
| POST /api/files/search | 管理员、运维员、员工 | [分页检索资料库](#分页检索资料库)，按文件信息或知识正文查询 |
| GET /api/files/:id/reference | 同上 | 读取默认引用的准确文本 |
| POST /api/files/:id/passage | 同上 | [按关键词选取片段](#按关键词选取片段)，或用起止位置核对指定引用 |
| GET /api/knowledge?q=关键词 | 同上 | 兼容旧客户端，最多 40 条。新客户端请使用 POST 检索 |
| GET /api/files/:id、POST /api/files | 有资料权限的用户 | 下载和上传文件 |
| POST /api/files/:id/delete | 管理员或上传者 | 删除资料 |
| GET /api/audit/history | 管理员 | 按操作人、操作、目标与时间查询审计，支持游标翻页 |
| POST /api/executions/load | 管理员、运维员 | [负载分析](#负载分析)，比较设备和智能体的忙碌时间、并发峰值与趋势 |
| POST /api/executions/history | 管理员、运维员 | [执行记录](#执行记录)，按实际 Mac 和智能体查询历次领取 |
| POST /api/jobs/lookup | 管理员、运维员、员工 | [快速查找任务](#快速查找任务)，员工限本人，按原请求号仅限管理员 |
| GET /api/follows | 管理员、运维员、员工 | [任务关注](#任务关注)，读取本人清单 |
| POST /api/follows | 管理员、运维员、员工 | 关注、取消关注或按精确版本标记已读 |
| GET /api/outage-notifications | 管理员、运维员 | 本人[离线提醒](#离线提醒)设置和最近投递 |
| POST /api/outage-notifications | 管理员、运维员 | 开启、关闭离线提醒或确认发送测试 |
| GET /api/expiry-notifications | 管理员 | 查询本人的[应用令牌到期提醒](#应用令牌到期提醒)设置和最近投递 |
| POST /api/expiry-notifications | 管理员 | 开启、关闭到期提醒或确认发送测试 |
| GET /api/approval-notifications | 管理员 | 本人[审批提醒](#审批提醒)设置和最近投递 |
| POST /api/approval-notifications | 管理员 | 选择待审提醒类别或确认发送一次审批测试 |
| GET /api/follows/notifications | 管理员、运维员、员工 | 本人[手机提醒](#手机提醒)设置和最近一次投递 |
| POST /api/follows/notifications | 管理员、运维员、员工 | 保存本人提醒范围或确认发送一次测试 |
| POST /api/jobs/sent | 管理员、运维员、员工 | [我的派单](#我的派单)，仅读取本人手动派单的摘要 |
| POST /api/jobs/progress | 员工 | [个人任务进度](#个人任务进度)，仅本人，按最近更新排序 |
| POST /api/queue/analysis | 管理员、运维员 | [全队列诊断](#全队列诊断)，按状态与原因统计及分页 |
| GET /api/queue/:id/inspection | 管理员、运维员 | 查看指定排队任务授权范围内的设备、匹配智能体与空位 |
| GET /api/queue | 管理员、运维员 | 查本轮等待超过 5 分钟的排队任务 |
| GET /api/jobs/late | 管理员、运维员 | 补传证据列表，仅元数据 |
| GET /api/jobs/:id/attempts/:attempt/late | 管理员 | 审计后返回指定尝试的补传原文 |
| POST /api/agents/directory | 管理员、运维员 | 只读查询智能体、岗位覆盖与共享空位 |
| POST /api/dispatch/coverage | 管理员 | 只读查询当前授权及排除指定设备后的覆盖情况 |
| POST /api/dispatch/preview | 管理员、运维员 | 只读派单预检，员工与应用范围限管理员 |
| GET /api/jobs/:id/diagnostics | 管理员、运维员 | 逐台核查可接单范围、技能与并发情况 |
| GET /api/audit?after=0 | 管理员 | 按 seq 游标读取审计 |
| GET /api/readiness | 管理员、运维员 | 只读投产检查。[限定原接入批次](#按接入批次检查)仅限管理员 |
| POST /api/trials | 管理员、运维员 | 逐项确认后发出标准试单，使用 `Idempotency-Key` |
| GET /api/trials、/api/trials/:id | 管理员、运维员 | 查询本人的试单批次和逐项回执 |
| GET /api/report | 管理员、运维员、只读用户 | 按 Agent 汇总的累计用量，按当前单价估算 |
| GET /api/budgets | 管理员、运维员 | 部门月预算、已知用量与数据缺口 |
| GET /api/budgets/history | 管理员、运维员 | 单一部门在指定月份最近 30 条变更 |
| POST /api/budgets | 管理员 | 核对版本后设置或删除当月或指定月份的预算 |
| GET /api/ledger | 管理员、运维员 | 按月分组统计，保留每次领取时的部门及价格 |
| GET /api/ledger/entries | 管理员、运维员 | [按次查询执行明细](#按次查询执行明细)，不含任务正文和结果 |
| POST /api/ledger/export | 管理员 | 导出所有匹配分组，记录审计 |
| GET /api/pricing | 管理员 | 查询模型列表、单价、缺项及最近变更 |
| POST /api/pricing | 管理员 | 确认设置或撤回控制台单价 |
| POST /api/invitations/preview | 管理员 | 检查设备 ID 和接入码状态，返回预览版本 |
| POST /api/invitations | 管理员 | 确认签发，每台一个独立接入码 |
| POST /api/invitations/clear-expired | 管理员 | [清理过期接入码](#清理过期接入码)，逐项核对原签发记录，整批提交 |
| GET /api/invitations/batches | 管理员 | 按批次分页或精确匹配节点 ID |
| GET /api/invitations/batches/:id | 管理员 | 核对接入状态、上报配置和调度策略 |
| GET /api/nodes/:id/enrollment | 管理员 | [核对当前登记的签发配置](#核对当前登记的签发配置) |
| POST /api/nodes/:id/enrollment/expectation | 管理员 | [采用最新上报或恢复签发预期](#更新接入预期) |
| POST /api/worker/hello | 无 | 使用空对象确认执行机入口，不传设备资料和令牌 |
| POST /api/enroll | 一次性接入码 | 提交 id 和 code 兑换节点令牌 |
| POST /api/nodes/:id/withdraw | 管理员 | 只撤销已登记且从未发来心跳的动态设备，须提交当前登记标识和节点 ID |
| POST /api/nodes/:id/revoke | 管理员 | 撤销单个未兑换码时，按[原签发记录](#核对和签发)传 `invitationOnly:true`、`expiresAt` 和 `inviteId`。空对象 `{}` 会请求注销动态节点 |
| POST /api/nodes/:id/capacity | 管理员、运维员 | 设置[单机调度目标](#设备并发和接单授权)，`limit` 为 1 至 64 的整数或 `null`。超出本机授权时仅管理员可确认暂存 |
| GET /api/jobs | 管理员、运维员、员工 | 按关键词、状态和游标分页。员工仅查本人 |
| GET /api/jobs/receipt | 管理员、运维员、员工 | 请求头使用原 `Idempotency-Key`，只查本账号的任务回执 |
| POST /api/schedules/preview | 管理员、运维员、员工 | 按权限和时区预览未来时点 |
| POST /api/schedules | 管理员、运维员、员工 | 明确确认后创建，必须带 `Idempotency-Key` |
| GET /api/schedules/receipt | 管理员、运维员、员工 | 带原 `Idempotency-Key` 查询本人的计划 |
| GET /api/schedules 或 /api/schedules/:id | 管理员、运维员、员工 | 计划列表或含运行记录的详情 |
| POST /api/schedules/:id/pause、/resume、/archive | 创建人 | 暂停、恢复、归档。管理员还可暂停他人的计划 |
| GET /api/templates 或 /api/templates/:id | 管理员、运维员、员工 | 本人模板列表或单条详情 |
| POST /api/templates | 管理员、运维员、员工 | 创建个人指令模板 |
| POST /api/templates/:id/delete | 管理员、运维员、员工 | 删除本人模板，请求体为 {} |
| POST /api/nodes/maintenance/preview | 管理员、运维员 | 只读检查整批设备的接手情况和排空进度 |
| POST /api/nodes/maintenance/confirm-pause | 管理员、运维员 | 重新核对影响范围后一次性暂停，按设备审计 |
| POST /api/nodes/intake | 管理员、运维员 | 同一事务内批量暂停或恢复接单 |
| POST /api/jobs | 管理员、运维员、授权员工 | 新建任务，返回 id |
| GET /api/jobs/:id | 管理员、运维员、本人任务的员工 | 查询状态和文本输出。员工获得[个人进度](#个人任务进度)，仅成功时返回输出 |
| POST /api/jobs/:id/cancel | 管理员、运维员、本人任务的员工 | 取消排队任务，可提交 `expectedAttempt` |
| POST /api/jobs/:id/retry | 管理员、运维员 | 重试符合条件的失败或待核查任务，可提交 `expectedAttempt` |
| POST /api/jobs/:id/resolve | 管理员 | 记录核查说明，关闭待核查任务，不触发重试 |
| POST /api/nodes/:id/pause 或 /resume | 管理员、运维员 | 暂停或恢复接单，请求体为 {}。运维排队、执行中或待核查时恢复返回 409。核查结案后需要另行恢复 |
| POST /api/integration/jobs | 集成令牌 | 通过集成专属节点范围及 Agent 提交正文，必须指定 Idempotency-Key |
| GET /api/integration/jobs/:id | 集成令牌 | 仅查询本集成入口创建的任务 |
| POST /api/worker/heartbeat、/claim、/finish | 对应节点 | 仅供 Worker 使用 |
| GET /metrics | 指标令牌 | Prometheus 文本，默认未开启 |

在可信主机使用下列命令提交示例，先将密钥从私有配置载入当前进程。相同的请求号和参数会返回原任务 ID。首次 HTTP 201，重复 HTTP 200，参数冲突 HTTP 409。新任务请更换请求号。避免将令牌粘贴到命令历史。

```sh
node --env-file=ops/server.env --input-type=module <<'JS'
const url = 'http://127.0.0.1:4310/api/jobs';
const headers = { authorization: 'Bearer ' + process.env.ADMIN_TOKEN };
const response = await fetch(url, {
  method: 'POST', redirect: 'error',
  headers: {...headers,'content-type':'application/json','idempotency-key':'pilot-001'},
  body: JSON.stringify({agent:'main',prompt:'仅回复联调成功，不使用工具',priority:1,maxAttempts:1})
});
const result = await response.json();
if (!response.ok) throw Error(result.error);
console.log(result.id);
console.log(await (await fetch(url+'/'+result.id,{headers,redirect:'error'})).json());
JS
```

`agent` 和 `prompt` 必填。可选字段包括 `skill`（需实际启用且可用）、`desktop`（同一台机器标记为 true 的任务互斥）、`pin`（固定节点）、`tag`（能力标签）、`priority`（0 至 9）、`timeoutSec`（30 至 3600，默认 300）、`maxAttempts`（1 至 3）。员工仅可选择获授权的智能体或岗位，按本人部门限制设备，不可指定设备或标签。员工任务使用默认资源与重试设置。可用 `knowledge` 数组引用至多 3 份可读知识资料，拼入的内容也计入正文长度。管理员和运维员可设置上述路由和资源条件。如任务允许重复执行，可在 maxAttempts 大于 1 时显式设置 `safeToReplay:true` 允许在失联或结果不明时自动重新排队。默认关闭。标识符及请求号为 1 到 64 个英文字母、数字、短横线或下划线，首位必须为字母或数字。正文最多 16000 个 UTF-16 码元。常规任务状态为 queued、running、succeeded、failed、review 或 cancelled。轮询间隔建议至少 2 秒。

## 原生入口证书状态

`GET /api/state` 对管理员返回 `tlsCertificates` 数组。只含当前进程启动时载入的原生 HTTPS 服务器证书。未启用或演示时返回空数组。其他角色没有该字段。即使域名或端口相同，也应按入口种类读取，不要推断外部代理或受管设备的信任状态。

| 字段 | 含义 |
| --- | --- |
| `kind` | `WORKER`、`APP` 或 `MOBILE` |
| `validFrom`、`validTo` | Unix 毫秒，含起始、不含结束 |
| `status` | 以 `now` 比较。生效前为 `notYetValid`，到期为 `expired`。剩余时间不超过 7 天为 `critical`，超过 7 天且不超过 30 天为 `warning`，其余为 `ok` |
| `scope` | `direct` 表示发布源与原生监听地址一致，`separate` 表示地址不同或经通配监听另行发布，`unpublished` 表示通配监听未提供访问地址 |
| `nameMatches` | 直连时按 [Node.js X509Certificate](https://nodejs.org/api/crypto.html#x509checkipip) 比较 IP 或主机名与证书备用名称，其他情况为 `null`。有效期与名称匹配独立判断 |
| `sharedWith` | 本进程内共用相同服务器证书的其他入口种类数组。无共用时为空 |

该接口不读取替换后的磁盘文件，不探测外部服务。更换后重启并核验各入口。参见[手机与应用入口](access.md#证书核验)。

## 组织目录与岗位分配

正式环境管理员可在 `GET /api/state` 的 `organization` 中读取 `departments` 与 `positions`。部门含 `id,name,description,archived,revision,users,nodes,positions,documents`，最后一项是资料数。岗位含 `department,id,name,description,archived,revision,users,targets`。`users` 为在用账号 ID，岗位只列直接获该岗位授权的员工。目标以 `{node,agent}` 区分同名智能体。`revision=0` 表示从现有数据发现，查询不会自动更改配置。

- `POST /api/organization/departments` 提交 `{"id":"market","name":"市场部","description":"","archived":false,"revision":0}`。标识和名称各限 1 至 64 字，说明最多 240 字，单行无首尾空白和不可见字符。空部门专指未分组设备，不可编辑。`POST /api/organization/positions` 增加 `department` 字段，岗位 ID 须以字母或数字开头，只含字母、数字、短横线或下划线，最长 64 字。空部门也可配置岗位。成功返回 `{ok,id,revision}`。
- 后续修改提交当前版本及完整字段。`archived:true` 要求已解除用户、设备及未归档岗位等关联。归档保留原标识和资料，`archived:false` 可恢复。显示名称不会改写派单、授权和历史费用中的原始标识。允许不同部门使用相同岗位 ID。员工获授权的岗位默认展示此名称和说明，独立派单说明优先。
- `GET /api/organization/positions/targets?department=market&id=writer` 返回 `{department,id,version,users,agents}`。`agents` 逐项含 `node,agent,nodeName,agentName,selected,available`。`available` 表示已纳入本机和调度端允许的接单名单，实时状态还要核对心跳和容量。`missing:true` 的历史成员可以解除已有分配。
- 向同一路径 POST `{"department":"market","id":"writer","version":"预览值","targets":[{"node":"mini-01","agent":"main"}]}`。必须提交最终完整名单，包括筛选后未显示但仍要保留的成员。`[]` 表示全部解除。服务端校验成员身份、策略版本、部门和岗位授权，保留其他岗位、并发与暂停状态。成功返回 `{ok,added,removed}`，任一失败整批回滚。版本过期返回 409，请重新读取并核对。
- 设备转部门先向 `POST /api/nodes/:id/settings/preview` 提交 `{"department":"market"}`。返回 `from,department,node,roles,leaving,joining,queued,version`。后两组员工与排队数按智能体或岗位匹配估计，不保证在线或立即可接单。确认后在 `POST /api/nodes/:id/settings` 的完整设置中附上 `moveVersion`，值取自预览的 `version`。已有部门的设备转入匹配现有员工授权的部门时强制校验。原部门为空的首次设置可沿用原接口。单机智能体策略可附 `expectedDepartment` 防止设备转部门后误改同名岗位。

## 用户资料与调岗

正式环境管理员在 `state.users` 中读取 `displayName` 和 `profileRevision`。个人账号创建和调岗可选传 `displayName`，允许重名，最多 64 字。修改时向 `POST /api/users/:id/profile` 提交 `{"displayName":"林小夏","revision":0}`，清空传空串。版本从 0 起，成功返回 `{id,displayName,revision}`，保留原账号、权限和令牌。`POST /api/users/inactive/list` 提交 `{"q":"","page":1}`，按 ID、显示名或部门标识搜停用记录，返回 `{items,page,pages,total}`，每页 20 条。账号管理权限沿用下方换发规则。

1. 向 `POST /api/users/:id/transfer/preview` 提交新身份 `{"id":"lin-02","role":"employee","department":"market","agents":[],"roles":["writer"]}`。新 ID 必须未使用过，部门或角色至少一项变化。非员工传两个空数组。服务端返回原身份、工作影响、`version`、`confirmation` 和 `next`。
2. 核对影响后，向 `POST /api/users/:id/transfer` 提交 `next` 的各字段，另加原账号的 `confirmId`、预览的 `version` 和 `confirmation`。成功返回 `{id,token,impact}`。旧账号停用、工作撤回和新账号创建同事务提交。原资料和任务历史不迁移。新账号令牌只展示一次。409 时重新预览，连接中断时先查账号和审计，切勿盲目重提。

## 个人账号换发与停用

这些接口仅供正式环境的管理入口使用，不接受查询参数。管理员可管理其他员工、运维员和只读用户，只有主管理员可管理个人管理员。不能操作当前账号或主管理员。请使用账号 ID 的原始大小写。

**核对账号**　`GET /api/users/lin-01/lifecycle` 不改变账号或任务，返回 `id,role,department,issuedAt,version,impact,confirmation`。`issuedAt` 是最近一次签发的 Unix 毫秒时间，历史记录缺失时为 `null`。令牌 `version` 从 1 开始，每次换发递增，与派单授权 `revision` 彼此独立。此接口不提供原令牌、指令、资料内容或个人模板正文。

| `impact` 字段 | 按当前账号统计 |
| --- | --- |
| `queued`、`running` | 排队、运行中的任务各多少条。手动任务、计划、验收试单与流程步骤按任务 ID 去重 |
| `plans`、`workflows` | 未归档的计划数、仍在运行或待核查的工作流数 |
| `operations`、`runningOperations` | 待审批或排队中的运维数、已经下发的运维数 |
| `files`、`templates` | 原账号上传的资料数、个人模板数。停用保留原归属 |
| `drafts` | 有未提交草稿时返回数量。换发令牌保留，停用后清除草稿内容 |

**换发**　向 `POST /api/users/lin-01/rotate` 提交以下字段。返回 200 和 `{token,version,issuedAt}`。原令牌立即失效。新令牌只在此次响应中出现，持有人仍使用原账号权限和原任务回执。相同版本不能重复换发。此操作不改变排队、执行或计划状态。

```json
{"version":1,"confirmId":"lin-01"}
```

**停用**　再次核对账号，使用本次读取的版本和确认值向 `POST /api/users/lin-01/revoke` 提交。确认值绑定当前管理员、目标账号、令牌及授权版本和受影响的工作。成功响应为 `{"ok":true}`。令牌失效、撤回待执行工作、停用计划与审计一起写入。已领取的任务仍可回传，原用户 ID 无法重新启用。

```json
{"version":2,"confirmId":"lin-01","confirmation":"替换为核对页返回的确认值"}
```

- 个人令牌与账号 ID 通过不同字段传递。请求体不要携带旧令牌。令牌通过 `Authorization` 请求头使用，收到新令牌的客户端不得把响应原文写入日志。
- 请求字段或 ID 确认错误返回 400，无权操作返回 403，找不到在用账号返回 404，版本或停用影响已变化返回 409。冲突时重新核对，断网后先检查最新版本、账号状态和 `GET /api/audit/history`，不要自动重试。
- 为兼容 rc.13 及以前的管理客户端，已授权管理员仍可用空对象 `{}` 直接停用，旧方式不校验影响预览。此兼容入口沿用旧版的 ID 大小写规则。新版控制台使用完整确认。不要将校验失败的请求降级为空对象。

## 运维批次与处理记录

使用控制端或手机管理入口。仅管理员与运维员有权查看，应用和执行机不提供这些路由。所有路径均拒绝 URL 查询参数。以下示例在获准维护的设备上使用。只需查看时，请直接查询历史。操作手册见[运维流程](https://github.com/HappyStupidChild/clawpool/blob/main/docs/operations.md#运维流程)。

### 托管操作

正式设备由本机按项授权。管理员和运维员可在 `GET /api/state` 查看 `nodes[].machine.delegation`，包含 `create,agents,slots,models,skills,upgrades` 六个开关、`allowedAgents,allowedModels,availableModels,allowedSkills,removable` 名单。旧版或未启用受限管理时可能无此字段。控制端没有开启本机托管权限的接口。

`POST /api/commands` 保持原回执、审批和批次约定。每批最多 50 台。选定的设备必须分别满足授权。下面两种请求应独立提交，使用各自的唯一 `requestId`。

```json
{"nodes":["mini-00","mini-01"],"kind":"agent.add","args":{"agent":"editor"},"requestId":"create-editor-001"}
```

`agent.add` 可选 `model`。若目标创建 ID 未预留，需本机授权 `create`。创建后核对清单，并将该 ID 追加至本机授权。出现未确认状态请先核对实际清单，切勿直接重试。

```json
{"nodes":["mini-00","mini-01"],"kind":"dispatch.extend","args":{"agents":["qc"],"slots":6},"requestId":"extend-qc-001"}
```

`dispatch.extend` 仅限正式环境管理员。`agents` 是已探测但尚未加入本机明确授权名单的成员 ID，`slots` 是新的本机并发授权上限。只提高并发时用 `agents:[]`，只追加成员时用 `slots:null`。至少有一项实际新增。接口不接受任意环境变量，也不改写单机或分组策略。详见[托管范围与撤回](https://github.com/HappyStupidChild/clawpool/blob/main/docs/worker-management.md#调度端托管)。

### 提交与查回

发起前生成并保存唯一的 `requestId`。示例 `POST /api/commands` 会让两台设备排空在途任务并刷新信息。

```json
{"nodes":["mini-01","mini-02"],"kind":"probe","args":{},"requestId":"check-20260615-001"}
```

- `nodes` 是有序、去重的 1 至 50 个节点 ID。`kind` 和 `args` 仍受操作白名单及执行机本地授权限制。管理员和运维员可刷新设备信息，其余写操作由运维员申请、管理员审批。电源操作仍仅限正式环境管理员逐台确认。确认前必须核对实际设备状态。
- 可用 `Idempotency-Key` 传递请求号。两处都传时必须一致。请求号长 1 至 64 位，首位为英文字母或数字，其余允许英文字母、数字、下划线和短横线。不能用令牌作为请求号。未提供请求号的旧客户端仍可提交，但无法按号查回或去重。
- 接收成功返回 201 和 `{batchId,ids,status}`。`ids` 是按输入节点顺序排列的操作 ID，`status` 是创建时的 `pending` 或 `queued`。同一账号凭原请求号、相同有序节点、操作和参数重试返回 200，附带 `duplicate:true`，不再创建操作或重复记录提交审计。参数对象键顺序可变，数组顺序必须相同。有效内容与旧请求不符返回 409。
- 提交后断线，用原账号向 `POST /api/commands/receipt` 发送 `{"requestId":"check-20260615-001"}`，返回原 `{batchId,ids,status}`。404 表示当前账号暂未查到，稍后再查。**查询原始回执不能判断设备是否已执行。** 请按批次查询最新状态，尤其在控制端恢复备份之后。勿改用新号盲目重发。
- 要核对设备归属，可在同一请求中加 `"includeNodes":true`。返回值增加原 `requestId` 和 `nodes` 数组。`nodes[i]` 对应 `ids[i]`，顺序与提交时一致。省略或传 `false` 保留原响应。只允许布尔值。先升级控制端，再启用此选项。
- 批次只有提交时统一校验。每台设备由单独的操作 ID 跟踪、审批和结案，不提供整批批准。旧记录仍可用操作 ID 查询，`batchId` 为 `null`，不会按时间或申请人猜测分组。

### 按批次查看进度

管理员或运维员向 `POST /api/commands/batches` 发送不超过 32 KiB 的 JSON 对象。`{}` 返回最近提交的 10 批。按创建时间倒序，同一时刻后入库的在前。多页查询期间可能有新提交或状态变化。此接口只读，不能批准或重放操作。

```json
{"node":"mini-01","mine":true,"filter":"attention","page":1}
```

所有字段可选，条件取交集。`page` 为 1 至 1000000 的整数。`mine` 默认为 `false`，设为 `true` 仅返回本人发起的批次。`node` 和 `batchId` 分别精确匹配设备 ID 和批次号，区分大小写。`q` 最长 120 个字符，按字面子串匹配批次号、发起人、操作号或设备 ID，忽略英文字母大小写。请勿传凭据、控制字符或额外字段。同一批中，`node` 和 `q` 可以分别匹配两台设备，返回整批。

| `filter` | 批次入选条件 |
| --- | --- |
| 省略或 `""` | 全部有批次号的记录 |
| `active` | 至少一台 `pending`、`queued` 或 `running` |
| `pending` | 至少一台 `pending` |
| `attention` | 至少一台 `review`、`failed`、`rejected` 或 `cancelled` |
| `done` | 所有设备均为 `done` |

响应为 `{now,page,pageSize,total,counts,items}`。`total` 是当前筛选的批次数。`counts` 包含 `all,active,pending,attention,done`，只忽略 `filter`。同一批可以同时计入多项，不能将各项相加求总数。

- 每项为 `{batchId,actor,kind,createdAt,updatedAt,members}`，更新时间取成员最新值。时间均为 Unix 毫秒。
- `members` 按原提交顺序列出 1 至 50 项 `{id,node,status,updatedAt,deadlineAt}`。操作参数、消息和请求号不在批次列表中。按操作 ID 读取详情。
- RC49 起新批次独立保存提交设备数。批次或回执查询发现成员缺失、重复设备或顺序断档时返回 409。请逐台核查，勿自动重发。旧批次没有独立的原始总数，无法仅凭连续序号发现末尾成员整条丢失。未记录批次号的历史操作仍在逐条历史中。

### 搜索和核对

`POST /api/commands/history` 接受不超过 32 KiB 的 JSON 对象。`{}` 返回第一页。支持以下可选条件，组合时取交集。

| 字段 | 含义 |
| --- | --- |
| `page` | 1 至 1000000 的整数，每页 25 条 |
| `q` | 最长 120 个字符。操作 ID、节点 ID、批次号、操作名或代码、申请人、回执消息的字面子串。英文字母忽略大小写，`%` 与 `_` 按原字符匹配。不检索操作参数和请求号 |
| `node`、`kind`、`batchId` | 分别精确匹配节点 ID、操作代码、批次号，区分大小写 |
| `mine` | 布尔值，默认 `false`。`true` 仅查本人发起的操作 |
| `status` | 留空或选 `review`、`pending`、`queued`、`running`、`done`、`failed`、`rejected`、`cancelled` |

返回 `{now,page,pageSize,total,counts,items}`。`total` 包含状态筛选，`counts` 在相同搜索范围内统计全部八种状态。先列待核查、待审批、待执行、执行中，各组优先列最早需要处理的记录。已结束的操作按创建时间倒序。分页反映当前数据，状态变化可能导致记录换页。

`items` 中每项含 `id,node,kind,args,actor,status,createdAt,updatedAt,message,batchId,deadlineAt`。时间为 Unix 毫秒。待审批和待执行各有 30 分钟，电源待执行期限为 30 秒。执行中的 OpenClaw 升级等待回执 30 分钟，其余操作等待 15 分钟。超时转待核查，其余状态的 `deadlineAt` 为 `null`。状态由控制端定期刷新，过期申请在下一次刷新前也不能批准。

`GET /api/commands/{id}` 返回单项上述字段、服务器时间 `now` 和按处理顺序排列的 `decisions`。每条为 `{actor,verb,at}`。仅记录新版实际发生的批准、拒绝、撤销、人工核查，不从终态推断早期操作人。`GET /api/state` 保留最多 500 条 `commands` 摘要，管理角色还可读取全量 `commandCounts` 与节点 `openCommand`（`{id,status}` 或 `null`）。

### 逐项决定

先读详情，再向 `POST /api/commands/{id}/{verb}` 发送 `{"expectedStatus":"pending"}`，值取自确认时的状态。`approve` 和 `reject` 需要管理员处理待审批申请，禁止批准自己的申请。`cancel` 允许管理员或本人撤回待批、待执行记录。`resolve` 仅限管理员核实待核查结果后结案，记录转为失败，设备仍须人工恢复接单。

成功返回 `{"ok":true}`。过期、状态变化或已经处理返回 409。旧客户端可发送 `{}`，此时只检查动作当前是否可用。网络中断时重读详情和 `decisions`，不要自动重复操作。

### 核验 OpenClaw 版本

- 对目标设备提交 `POST /api/commands` 和 `{"kind":"probe","nodes":["mini-00"]}`，由 Worker 读取设备信息与更新状态。升级待核查期间可单独提交这项只读操作，其他写操作仍需等待。请通过回执或操作号跟进，避免重复提交。
- 管理员与运维员从 `GET /api/state` 的 `nodes[].machine.upgradeCheck` 读取最近一次核验。包含 `cliVersion、gatewayVersion、split、pending、healthy、checkedAt`，可能另有 `latestVersion` 和 `lastRun:{before,after,createdAtMs,finishedAtMs}`。时间为 Unix 毫秒，未核验时可省略整个对象。只有明确成功、状态一致的版本变更会作为最近成功记录上报。
- 升级收到 `ok:false,uncertain:true` 时先进入 `review`。后续自动核验通过后，`GET /api/commands/{id}` 可返回 `upgradeEvidence`，含升级前后版本、开始及完成时间、核验时间和 `originalStatus、originalMessage、originalAt`。历史、批次与筛选使用复核后状态。核验不会自动恢复接单。[核验条件](https://github.com/HappyStupidChild/clawpool/blob/main/docs/openclaw-upgrades.md#延迟升级与历史回执)

## 多步工作流

只在本机管理端和受管手机入口使用管理员或运维员令牌。所有请求均不带 URL 参数，POST 使用 JSON 对象。第三方平台使用[外部应用接口](#外部应用接口)，无需读取工作流记录。

### 启动和查回

`POST /api/workflows` 创建 2 至 12 个步骤，默认顺序执行。名称最多 64 字，每步指令最多 2,000 字。指定 `byRole:true` 时 `agent` 填岗位 ID，其余情况填具体智能体 ID。每步的 `pin`、`tag`、`skill`、`desktop` 可省略，沿用[派单预检](#派单预检)的路由约束。

```json
{
  "name": "周报",
  "requestId": "report-2027-04-16",
  "steps": [
    {"agent":"brief","byRole":true,"pin":"mini-03","prompt":"整理本周公开信息，列出两个要点"},
    {"agent":"writer","pin":"mini-02","prompt":"将上一步内容写成简短周报"}
  ]
}
```

- 发送前保存唯一请求号。可放在 `Idempotency-Key` 请求头或 `requestId` 字段，均提供时必须一致。以英文字母或数字开头，仅含英文、数字、短横线或下划线，最长 64 字符。显式 `null`、空串及不一致的请求号返回 400。为兼容旧客户端仍可同时省略两者，此时没有按号查回或去重能力。
- 首次启动返回 201 与 `{"id":"流程ID"}`。同一身份复用同一请求号和相同内容时返回 200 与 `{"id":"原流程ID","duplicate":true}`，不会重复派发或增加一条启动审计。内容冲突返回 409。工作流完成或取消后复用原请求号也不会重新执行。
- 响应丢失时，调用 `POST /api/workflows/receipt`，仅发送 `{"requestId":"report-2027-04-16"}`。200 返回 `{"id":"流程ID"}`。404 表示当前身份此刻没有匹配记录，请核对账号并稍后重查。网络超时后请勿换号重投。此接口只查询当前身份。
- 旧调用完全省略 `shared` 和所有步骤的 `handoff` 时，仍只附加紧邻上一步的文字，合并到 16,000 个 UTF-16 码元后截断并标注。新调用建议至少传 `"shared":{}` 启用下述完整交接规则。

### 个人流程模板

`GET /api/workflow-templates` 返回本人的模板摘要数组，包含 `id、name、revision、updatedAt、total`。`GET /api/workflow-templates/{id}` 另含 `steps`。两个接口仅限管理员和运维员。每人最多 50 个，名称不重复。

`POST /api/workflow-templates` 发送 `{"name":"复核","steps":[{"agent":"main","prompt":"整理要点"},{"agent":"review","prompt":"核对要点","handoff":{"steps":[1]}}]}` 创建并返回 201。按编号更新时 POST 到详情地址，提交名称、全部步骤和原 `revision`。删除时向 `POST /api/workflow-templates/{id}/delete` 提交 `{"revision":1}`。修订号冲突返回 409。步骤交接仅允许 `steps、includeShared、publish`，拒绝存储历史结果、资料引用和共享背景。模板操作不会提交工作流。

### 上下文与资料交接

普通任务与流程都能按编号选取来源。`POST /api/handoff/catalog` 使用个人管理凭据，发送 `{"kind":"jobs","q":"周报","page":1}` 查询历史结果，改用 `"kind":"documents"` 查资料。返回 `items、total、page、pages`，每页 20 项。结果仅列本人发起、当前可转交的成功手动任务或流程步骤。已隔离、人工裁定、存在结果完整性警告或产出已移除的记录不可转交。资料沿用资料库可见范围。结果的 `artifact` 列出文件名和字节数，资料的 `mode` 为 `text` 或 `attachment`。目录不返回正文、文件内容或会话。只读账号和外部应用无此入口。

`POST /api/jobs` 可以传以下字段。编号请替换成目录返回值，使用新的 `Idempotency-Key`。员工只选已授权的目标。

```json
{
  "agent": "review",
  "prompt": "核对表中合计并列出差异",
  "handoff": {
    "context": "按含税金额计算",
    "jobs": ["此前完成的任务ID"],
    "files": ["资料ID"],
    "publish": "核对结果.xlsx"
  }
}
```

`POST /api/workflows` 用 `shared` 配置公共背景和来源。以下第二步只收第一步的文字与文件，第三步同时收公共资料和前两步结果。各设备的智能体须已授权，流程仍依次执行。

```json
{
  "name":"月报复核",
  "shared":{"context":"只统计本月已结算订单","files":["资料ID"]},
  "steps":[
    {"agent":"main","pin":"mini-00","prompt":"整理月报底表","handoff":{"publish":"底表.csv"}},
    {"agent":"qc","pin":"mini-01","prompt":"检查底表","handoff":{"includeShared":false,"steps":[1]}},
    {"agent":"main","pin":"mini-00","prompt":"解释差异并写摘要","handoff":{"steps":[1,2]}}
  ]
}
```

- `includeShared` 默认开启。`steps` 使用从 1 开始的前序步骤编号，只能指向已经排在当前步骤前面的不同步骤。缺省取紧邻上一步，`[]` 不传递任何前序输出。`jobs` 与 `files` 可在步骤里单独添加，和共享来源按编号合并去重。不会传递前序指令、账号、登录会话或任意本机路径。
- 每步合并后最多引用 6 个历史结果和 6 份资料，另可选择流程内前序结果。`context` 上限 4,000 个 UTF-16 码元。知识资料及 UTF-8 的 txt、md、csv、json 按全文传递，同一资料不可同时选作普通任务的 `knowledge` 节选。所有附加文本含标记合计上限 128,000 个 UTF-16 码元，独立于原指令限制。请同时考虑实际模型窗口。其余原始文件及前序产出按附件传递，共计最多 6 份，大小合计默认 5 MiB，管理员可调低。
- `publish` 只填写一个文件名，最多 100 个 UTF-16 码元，支持 pdf、docx、xlsx、pptx、png、jpg、jpeg、txt、md、csv、json。Worker 只接受指定位置新生成的 1 字节至 1 MiB 的独立常规文件和完整的文字结果。每位发起人的[产出文件额度](#调度策略与存储配额)默认 512 MiB，排队或执行中的每份产出预留 1 MiB。默认请保持不自动重放，只有确定重复执行安全时才声明 `safeToReplay`。
- 在启动、步骤推进及领取时按需核对来源和权限。格式错误或非法引用返回 400，变更已接收请求的交接计划返回 409，不可用的结果、累计文本超限或无合适的文件 Worker 等情况返回 422。后续步骤才发现资料失效或输出超限时流程停止。`GET /api/workflows/{id}` 可返回 `handoffError`，发起人还可查看 `steps[].handoff` 清单。`GET /api/jobs/{id}` 向发起人返回交接摘要，资料仍有效时在指令后展示附加文字。
- `GET /api/jobs/{id}/result` 中 `canHandoff:true` 表示当前账号可转交，`artifact` 返回可用产出文件元数据。发起人用 `GET /api/jobs/{id}/artifact` 取 `{name,size,data}`，`data` 为 Base64。`POST /api/jobs/{id}/artifact/delete` 发送 `{"confirmId":"任务ID"}` 移除产出，保留文字，随后标记 `artifactRemoved:true`。已撤回附件的结果无法再次转交。删除引用的资料或产出会阻止未领取的任务和后续重试，已经送达的副本无法撤回。下载和删除均有审计。
- 正式 Worker 需同时在 `heartbeat` 和 `claim` 声明 `acceptsAttachments:true` 才能领取含附件或产出要求的任务。`claim` 可返回 `job.attachments[]` 中的 `id、name、data` 及 `job.publish`。成功时通过 `finish` 的 `artifact:{name,data}` 交付指定文件，文件数据使用 Base64。相同回执重复提交只处理一次，迟到回执仅保留文字证据。详见[执行机检查](https://github.com/HappyStupidChild/clawpool/blob/main/docs/worker-quickstart.md#核对跨设备文件交接)。

### 个人产出文件清单

`POST /api/handoff/files` 用当前账号查询本人有权下载的产出，仅返回元数据。请求示例 `{"q":"核对","order":"size","page":1}`。按文件名、目标智能体或任务编号检索，默认 `recent` 按完成时间倒序，`size` 优先展示大文件。响应含 `items、total、page、pages、usage`，每页 20 行。`usage` 含 `count、used、reserved、limit`，容量与在途预留以字节计。归档文件可以下载和移除，只有 `canHandoff:true` 的结果可转交。下载和删除使用上节接口。

### 查询和取消

`POST /api/workflows/history` 和 `POST /api/workflows/receipt` 请求体上限为 32 KiB。发送 `{}` 查第一页。示例 `{"q":"周报","status":"review","page":1}`。

| 字段 | 含义 |
| --- | --- |
| `q` | 最长 120 个 UTF-16 码元。对名称、发起人、流程 ID 和任一步任务 ID 做子串匹配，英文忽略大小写。百分号和下划线按原字符匹配。指令、结果和请求号不参与 |
| `status` | 空字符串表示全部，其余为 `running`、`review`、`succeeded`、`failed` 或 `cancelled`。按流程状态过滤，当前步骤的任务可能仍在排队 |
| `page` | 1 至 1000000 的整数，每页 25 条。按创建时间倒序，同一毫秒按后写入的在前。翻页期间状态可能改变，请刷新核对 |

响应含 `now`、`page`、`pageSize`、`total`、`counts` 和 `items`。`counts` 汇总符合搜索词的各状态数量，`total` 同时应用状态条件。每条包含 `id`、`name`、`actor`、`status`、`step`、`total`、`jobId`、`createdAt`、`updatedAt` 和当前任务的 `jobStatus`、`attempts`、`jobUpdatedAt`。历史查询不受 `GET /api/state` 最近 200 条的限制。

`GET /api/workflows/{id}` 返回上述单条字段及 `now`、`cancelGuard`、`steps`。`step` 从 1 开始。各步列出 `agent`、`byRole`、`skill`、`desktop`、`tag`、`pin`、`jobId`、`status`、`attempts`、`createdAt`、`updatedAt`、`node`、`assignedAgent`。未领取时实际设备和智能体为空字符串。未创建的任务 ID 与时间为 `null`，状态为 `waiting`（待启动）或 `skipped`（已停止后续步骤）。记录缺失显示 `missing`。已创建任务沿用任务状态。新历史与步骤接口均不返回任务指令、输出或请求号。需要核对正文时按权限读取 `GET /api/jobs/{jobId}`。管理员和运维员读取工作流任务详情时会收到 `workflowId`、`workflowStep` 和 `workflowTotal`，可用来定位所属流程和原步骤。

取消前重新读取详情，核对流程 ID、当前步骤和任务状态。`cancelGuard` 非空时，用 `POST /api/workflows/{id}/cancel` 发送 `{"cancelGuard":"详情中的原值"}`。成功返回 `{"ok":true}`。领取、重试、完成或步骤变化后旧确认返回 409，需重新读取并人工确认。关闭流程无法撤销已执行的操作。旧客户端的空对象 `{}` 仍支持直接取消活动流程，缺少状态核对保护。新客户端应始终提交确认值。取消响应丢失后读取详情核对状态。

## 智能体目录

管理员和运维员在 `GET /api/state` 的 `nodes[].machine.agents[].dispatch` 中可读本机单个成员的接单情况。该对象含 `availability`（`ready`、`busy` 或 `unavailable`）、`reason`、`action`、`freeSlots`。旧控制端、只读用户和员工无此字段。与指定该 Mac 和成员、无额外标签或技能、无需独占桌面的派单预检共用判断逻辑。

同一台设备的各成员共享 `nodes[].freeSlots`，成员的可用数不能相加。`queued` 仅统计固定到具体成员和设备的直接排队任务。岗位、员工、应用或额外技能条件需要重新预检。

`POST /api/agents/directory` 使用管理员或运维员的管理令牌。仅本机控制台和受管手机入口提供。发送 `application/json` 对象，最多 32 KiB，URL 不带查询参数。不会写入策略、创建任务、续租或预留空位。[操作指南](https://github.com/HappyStupidChild/clawpool/blob/main/docs/operations.md#智能体目录)

```json
{"view":"roles","role":"brief","skill":"copy.edit","desktop":true,"page":1}
```

所有条件可省略。发送 `{}` 读取第一页智能体，发送 `{"view":"roles"}` 查看已上报成员的岗位。示例中的技能需要对应 Agent 独立上报为已启用且可用。

| 字段 | 语义 |
| --- | --- |
| `view`、`page` | `agents` 或 `roles`。页码为 1 至 1000000 的整数，每页 25 条。超出末页返回空列表 |
| `q` | 最多 192 个字符，忽略大小写的子串。智能体视图查设备 ID 和名称、部门、资源池、Agent ID、模型、岗位和已上报技能名。岗位视图只查岗位名 |
| `node`、`role`、`skill` | 设备 ID、岗位 ID、可用技能名，区分大小写并精确匹配。空字符串不限。技能名搜索可命中停用项，`skill` 条件只保留有可用证据的成员 |
| `department`、`group` | 部门、资源池精确匹配。空字符串不限，`null` 仅匹配未分配 |
| `desktop` | 布尔值，默认 `false`。为 `true` 时每台设备只能提供一个独占桌面，已被独占的设备没有桌面空位 |
| `status` | 默认空字符串。智能体可选 `ready`、`busy`、`unavailable`，岗位可选 `none`、`single`、`multi` |

响应含 `now`、`view`、`page`、`pageSize`、`total`、`unreportedNodes`、`summary` 和 `items`。`unreportedNodes` 仅按设备、部门和资源池过滤，表示登记后还没有机器清单的设备数。每次翻页重新读取，变更期间请从首页重新核对。

- `summary` 针对全部匹配记录，含 `agents`、`nodes`、`ready`、`busy`、`unavailable`、`active`、`freeSlots`、`roles`、`none`、`single`、`multi`。同一设备上的同一个 Agent 只计一次。`active` 统计匹配成员的全部在途任务，`freeSlots` 还扣除筛选范围外占用的整机并发。
- 智能体按 `node` 和 `agent` 排序。每项含 `name`、`department`、`group`、`online`、`model`、`isDefault`、`policy`（`roles`、`paused`、`limit`）、`availability`、`reason` 和 `action`。`active/limit` 是成员占用与有效上限，`nodeActive/slots` 是整机占用与有效上限。`queued` 仅计明确指定该设备和 Agent 的队列。`skills` 最多列出 5 个可用技能，`skillCount` 为去重总数或未知时的 `null`。精确筛选检查整份清单。
- 岗位先按 `coverage` 从 `none`、`single` 到 `multi`，再按 `role` 排序。每项含 `agents`、`nodes`、`ready`、`busy`、`unavailable`、`active`、`freeSlots`。`eligibleNodes` 为可接单或繁忙的设备数，决定覆盖等级。`readyNodes` 只统计有空位的设备。跨岗位、同机成员的 `freeSlots` 不可直接相加。
- 目录只描述设备与成员的接单条件。员工或外部应用的实际授权、节点限制、审批及额度请另做派单预检。错误的字段或条件返回 400，无有效凭据返回 401，角色不允许返回 403。

## 授权覆盖

`POST /api/dispatch/coverage` 仅供管理员从本机或受管管理入口查询。请求体为 JSON 对象，最多 32 KiB。所有字段可省略，`{}` 查询当前覆盖的第一页。禁止 URL 查询参数，不需要幂等键。不会生成任务、暂停设备、修改授权或扣减额度。

```json
{"kind":"application","owner":"approval-lab","exclude":["mini-03"],"filter":"lost","page":1}
```

| 字段 | 说明 |
| --- | --- |
| `q` | 字面子串，最多 120 个 UTF-16 码元，无控制字符。忽略首尾空白和大小写，搜索账号 ID、部门、能力 ID、岗位或智能体 ID、标签和技能 |
| `owner` | 精确匹配员工或应用 ID，区分大小写，结合 `kind` 区分同名账号 |
| `kind` / `target` | 来源 `employee` 或 `application`。目标 `agent` 或 `role`。空串表示全部 |
| `exclude` | 仅在评估中排除的已登记设备 ID 数组，最多 50 台，不可重复。空数组只查当前状态。所有查询均不改变接单状态或设备登记 |
| `filter` | 任选下方一种状态，空串表示全部 |
| `page` | 1 到 1,000,000 的整数，每页 20 项。超出末页返回空数组 |

响应包含 `now`（毫秒）、`demo`、`exclude`、`page`、`pageSize`、`total`、`counts`、`items`。每次请求读取一次设备快照。按失去覆盖、其他无匹配、单台、多台排列。翻页期间状态可能变化。`total` 为状态过滤后的授权数。`counts` 应用其余查询条件，忽略 `filter` 和 `page`，其中 `all` 为授权总数，`employees` 与 `applications` 为有匹配查询条件的不同员工和应用数。

- `lost` 表示原来有匹配设备，排除指定设备后归零。`affected` 表示匹配台数减少，包含 `lost`。
- `unavailable`、`single`、`multiple` 分别表示排除指定设备后有 0 台、1 台、至少 2 台匹配。繁忙的设备也算匹配。
- `ready` 表示至少一台可接单，`busy` 表示有匹配但全部繁忙。`quota` 表示应用未完成数或当日用量达到上限，`approval` 表示能力要求逐次审批。不同维度可能重叠。

应用已暂停新单时，覆盖明细另含 `submissionsPaused: true`，不改变原有设备覆盖和额度的计算。每项返回 `kind`、`owner`、`department`、`capability`、`agent`、`byRole`、`tag`、`skill`、`desktop`、`approval`、`quota`、`limits`、`lost`、`affected`、`current`、`after`。员工每个授权目标一项，`limits` 为 `null`。有效应用每个已发布能力一项，`limits` 包含 `active`、`maxActive`、`today`、`dailyLimit`，按应用共享，当日用量按 UTC 计算。

`current` 与 `after` 分别描述当前和排除指定设备后的设备状况。两者均返回 `eligible`（匹配台数，等于 `ready + busy`）、`ready`、`busy`、`freeSlots`、`only`（唯一匹配设备 ID，否则为空串）、`availability`（`ready`、`busy` 或 `unavailable`）、`reason`、`action`。每项按不同设备计数，各项空位不能累加。需要逐台解释时使用下方派单预检，预检不接受 `exclude`。

无效条件返回 400，缺少有效凭据返回 401，管理端角色不允许返回 403，管理员使用 GET 返回 405。所选设备已不在登记范围返回 409，刷新后重选。请求体过大返回 413。详见[操作指南](https://github.com/HappyStupidChild/clawpool/blob/main/docs/operations.md#授权覆盖)。

## 派单预检

`POST /api/dispatch/preview` 使用管理员或运维员的管理凭据，在本机控制台或受管手机入口调用。请求体为 JSON，最大 32 KiB，不接受 URL 查询参数。只读操作，无需幂等键。不会提交任务、预留并发、调用模型、查询指令正文或消耗应用额度。[界面与判断方法](https://github.com/HappyStupidChild/clawpool/blob/main/docs/dispatch.md#派单预检)

每次使用一种请求体。手动派单及工作流步骤需要传入或产出文件时，额外传 `needsFiles:true` 检查文件交接能力。不要附带指令、资料、令牌、角色权限、配额或其他额外字段。

| 场景 | 示例请求体 | 权限和范围 |
| --- | --- | --- |
| 手动派单 | `{"agent":"brief","byRole":true,"pin":"mini-03","tag":"docs","skill":"copy.edit","desktop":true}` | 管理员和运维员。只有 `agent` 必填，`pin` 可指定设备，否则检查已登记设备 |
| 员工账号 | `{"employeeId":"author","agent":"brief","byRole":true}` | 仅管理员。服务器核对员工当前岗位或智能体授权与部门，拒绝自行指定节点、标签、技能、部门或独占桌面 |
| 应用草稿 | `{"nodes":["mini-01","mini-02"],"agent":"brief","byRole":true,"skill":"copy.edit"}` | 仅管理员。除 `agent` 外必填 `nodes`，指定 1 到 256 台已登记并上报身份的不同设备。可选 `byRole`、`tag`、`skill`、`desktop` |
| 已发布能力 | `{"appId":"weekly","capability":"summary"}` | 仅管理员。只传这两个 ID，服务器读取该应用当前有效的授权及配额。此请求不用应用令牌 |

`agent` 表示具体智能体 ID，`byRole:true` 时表示岗位。`byRole` 与 `desktop` 默认 `false`，标签、设备和技能的可选值省略或传空字符串表示不限。目标与技能的命名规则和提交任务相同。请求中的 ID 须与实际大小写一致。

**响应**

- `now` 是调度器快照时间，单位为毫秒。`query` 返回规范化条件。`scope.kind` 分别为 `manual`、`employee`、`draft` 或 `application`。员工范围包含 `employeeId` 与 `department`。已发布能力包含 `appId`、`capability`、`approval`、`limits`，其中 `today` 与 `dailyLimit` 按 UTC 日历日统计，`active` 与 `maxActive` 反映未完成任务。
- `availability` 为 `ready`、`busy` 或 `unavailable`，描述设备当前接单状态。`reason` 解释原因。应用即使显示设备可用，额度耗尽时也无法新提交任务，审批要求继续有效。
- `summary.total` 为范围内设备数，`ready`、`busy`、`unavailable` 为三种设备数量，`preferred` 为优先设备数。`freeSlots` 为相同条件下此刻的空闲并发，已扣除智能体上限、整机上限和独占桌面约束。预检不推演已排队工作，不承诺最终领取结果。
- `options` 每台返回 `id`、`name`、`availability`、`reason`、`action`、`active`、`slots`、`freeSlots`、`candidate`、`preferred` 和 `agents`。`candidate` 为本机候选智能体 ID，无候选时为 `null`。`agents` 只展示相关目标的 `id`、`availability`、`reason`、`action`、`active`、`limit` 和 `freeSlots`。同机各智能体共享设备并发，不可直接累加。
- 授权缺失返回 403，未找到当前员工、应用或能力返回 404，应用失效返回 409。校验失败返回 400，过大的请求体返回 413。返回 200 且无可接单设备时，展开各项原因和建议，调整配置后重新预检。

## 员工派单授权

仅允许在控制端管理入口使用个人身份。外部 Agent 平台请走[应用接口](#外部应用接口)。员工的 `role` 是账号类型，`roles` 是允许派单的岗位 ID 列表。分配岗位前请管理员确认该部门内现有和未来的岗位成员均可处理相关业务。

**添加员工**　管理员向 `POST /api/users` 提交以下示例。成功返回 201 和一次性显示的 `token`。已有员工升级后保留原 `agents`，新增岗位列表默认为空。

```json
{"id":"lin-01","role":"employee","department":"市场部","agents":["editor"],"roles":["brief"]}
```

- `agents` 和 `roles` 必须是数组，创建时可省略其中一项。每项上限 256 个 ID，区分大小写，去重后至少保留一个派单目标。岗位 ID 不能为 `constructor` 或 `prototype`。目标可以暂时未上线。
- 员工调用 `GET /api/state` 时，`user` 含本人 `id,role,department,agents,roles,revision`。管理员可在 `users` 数组中读取各员工的相同字段。修订号从 1 开始递增。
- 员工状态顶层的 `employeeTargets` 仅含本人授权目标。每项有 `{agent,byRole,status}`。本部门为该派单方式和 ID 填写了[派单说明](#部门派单说明)时，另有 `name` 和 `description` 两个字符串。说明可为空串。`ready` 表示当前可接单，`busy` 表示并发已满，`offline` 包括离线、暂停、维护或网关未就绪，`missing` 表示本部门没有符合策略的目标。显示状态不预留资源。
- 提交 `POST /api/jobs` 或创建计划时，`byRole` 默认 `false`，要求 `agent` 在 `agents` 中。显式传 `true` 则要求 `agent` 在 `roles` 中。两类授权相互独立。员工历史与详情保留 `byRole`、原始目标和本人任务信息，隐藏具体执行位置与分配结果。

```json
{"agent":"brief","byRole":true,"prompt":"仅整理这段公开资料，输出三条要点。"}
```

**修改范围**　以下两次请求使用同一管理员身份，均不接受查询参数。提交完整目标清单，不能更换成员、部门、个人令牌或账号类型。

1. 向 `POST /api/users/lin-01/scope/preview` 提交当前修订号和希望保留的完整范围。返回 `added`、`removed`、`impact` 和 `confirmation`。前两项各含 `agents` 与 `roles` 数组。`impact.queued` 表示将取消的排队数，`running` 表示继续执行数，`schedules` 表示暂停的活动计划数。预览不会修改权限。
2. 核对后向 `POST /api/users/lin-01/scope` 传原请求三项，并增加刚收到的 `confirmation`。成功返回 `{ok:true,revision,impact}`。确认值绑定管理员、原权限、新范围和受影响的任务及计划。出现 409 时重新读取、预览并确认。请求结果不明时，先查 `GET /api/state` 和审计记录，避免重复保存。

```json
{"revision":1,"agents":[],"roles":["brief","review"]}
```

撤回权限与排队取消、计划暂停和审计记录一起提交。已开始的任务仍可以回传，失去原授权时无法重试。重新授权不会自动恢复计划或重派已取消任务。保留原令牌、部门资料和本人历史。员工账号停用仍使用 `POST /api/users/:id/revoke`。

## 部门派单说明

仅管理员通过管理入口调用。下列 JSON 示例的字段均须提供，不接受多余字段和 URL 参数。请求体上限 4 KiB。名称、说明和搜索词使用单行文字，长度按 UTF-16 码元计算。请勿填写凭据、邮箱或内部敏感信息。操作见[设置部门派单说明](https://github.com/HappyStupidChild/clawpool/blob/main/docs/operations.md#设置部门派单说明)。

**读取目标**　向 `POST /api/users/target-guides/list` 提交以下字段。

```json
{"department":"","q":"","page":1,"filter":"all"}
```

- `department` 最多 64 个码元，传 `""` 取首个部门。`q` 最多 120 个码元，在 ID、名称或说明中按字面子串匹配，忽略大小写。`filter` 可为 `all`、`agent`、`role`、`named`、`unnamed`，依次表示全部、智能体、岗位、已填写、未填写。`page` 从 1 开始，每页 20 项。
- 返回 `{departments,department,items,total,page}`。无部门时 `departments` 为空数组，`department` 为空串。每项为 `{agent,byRole,name,description,revision,active}`。`byRole:true` 表示岗位，同名智能体单独管理。保存时按原样使用部门、派单方式和区分大小写的 ID。
- `active:true` 表示目标仍关联本部门已登记设备的有效配置或在用员工授权，接单情况另见 `employeeTargets[].status`。已无关联但仍有说明的项目返回 `active:false`，仅可清除。

**保存一项**　向 `POST /api/users/target-guides/save` 提交刚读取的目标与版本。示例适用于从未填写的岗位。

```json
{"department":"市场部","agent":"brief","byRole":true,"name":"周报整理","description":"提炼公开周报的进度和待办。","revision":0}
```

- `name` 去除首尾空白后须有内容，原输入最多 32 个码元。`description` 最多 100 个码元。经用户确认后将两项同时传 `""` 可清除原说明。
- 成功返回更新后的一项，另含 `department`。`revision` 初始为 0，每次保存和清除加 1。清除后重新填写仍须使用最新版本。参数无效返回 400，非管理员的个人账号返回 403，请求体过大返回 413。版本过旧、目标失去关联后尝试写入或清除不存在的说明均返回 409。冲突或提交结果不明时先回读核对，勿自动重发。
- 员工从 `GET /api/state` 获取已授权目标，在本地[查找目标](https://github.com/HappyStupidChild/clawpool/blob/main/docs/dispatch.md#手机上如何选岗位)。点选只填入表单。确认提交任务或启用计划时，目标仍用 `agent` 和 `byRole`，无需附带说明。设置说明不改变授权或调度，也不会将说明发给模型。

## 负载分析

在管理入口调用 `POST /api/executions/load`。管理员和运维员可读，员工和只读用户不可用。发送 JSON 对象，最大 32 KiB。拒绝 URL 参数、额外字段及含令牌的条件。发送 `{}` 按默认条件查看最近 24 小时。查询不会改变任务状态。

```json
{"view":"agents","period":"7d","node":"mini-03","sort":"peak","filter":"used","page":1}
```

| 条件 | 可选值 |
| --- | --- |
| `view` | `nodes` 按设备，默认。`agents` 按设备与智能体的组合 |
| `period` | `24h`、`7d` 或 `30d`。分别返回 24、28、30 段 |
| `node` | 精确设备 ID，区分大小写。空字符串或不传表示所有设备 |
| `q` | 不区分大小写的字面子串，最多 120 个 UTF-16 码元。匹配设备 ID、当前名称，智能体视图也匹配智能体 ID |
| `filter` | 默认 `all`。`used`、`unused` 表示当前名册有执行或无执行，`history` 为当前名册之外但时间窗内有记录 |
| `sort` | 默认 `busy` 按忙碌时间降序，`least` 按忙碌时间升序，`peak`、`attempts` 分别按峰值和执行次数降序。同值按设备和智能体 ID 升序 |
| `page` | 默认 1。正整数，最大 1000000。每页 20 行，超出尾页时为空 |

响应时间戳为 Unix 毫秒。`from` 至 `now` 是相对当前时刻的滚动时间窗，返回 `period,view,page,pageSize,total`。`counts` 是应用关键词和设备筛选后的四个名册分组计数。`total`、`summary`、`series` 还应用 `filter`，覆盖所有匹配页。每次查询重新计算，翻页期间可能有新记录。

- `summary` 返回不同设备数 `nodes` 和 `attempts,active,uncertain,busyMs,workMs,peak`，依次为有交集的执行次数、执行中、结果不确定、合并重叠的忙碌毫秒、逐次累计毫秒、同时在途峰值。顶部忙碌时长跨设备合并。
- `items` 的每行含相同的六项执行指标，以及 `node,agent,name,registered,online,lastAt`。设备视图的 `agent` 为 `null`。智能体视图中，仍在本机名册且已上报名称的行另含 `agentName`，也允许按该名称搜索。显示名取自当前名册，分组仍依据设备与智能体 ID。`registered` 表示该身份在当前名册，`online` 只表示设备在线。`lastAt` 是有交集的最近一次原始领取时间，可早于 `from`，无记录为 `null`。
- `series` 按时间从早到晚列出 `{from,until,peak,workMs,attempts}`。这里的 `attempts` 仅计该段新领取，恰在边界开始的计入后一段，等于查询时刻的归末段。早于窗口开始且仍在途的执行只产生相交时长。零时长领取计次，不增加峰值。计算口径见[负载分析指南](https://github.com/HappyStupidChild/clawpool/blob/main/docs/operations.md#负载分析)。

## 执行记录

使用管理员或运维员凭据在管理入口调用 `POST /api/executions/history`。只读查询，发送 `{}` 可查看全部有记录的尝试。接受 JSON 对象，最大 32 KiB。不接受 URL 参数、额外字段或包含令牌的条件。应用与 Worker 入口不提供此能力。

```json
{"node":"mini-03","agent":"writer","target":"role","period":"7d","filter":"later","page":1}
```

| 可选条件 | 说明 |
| --- | --- |
| `node`、`agent` | 分别精确匹配本次领取的设备 ID 和智能体 ID，区分大小写，可以查已移除的 ID |
| `q` | 按字面子串匹配任务 ID、当次设备、当次智能体、原派单目标。最多 120 个 UTF-16 码元，忽略 ASCII 大小写 |
| `target` | 原目标类型。`agent` 指定智能体，`role` 按岗位 |
| `period` | `24h`、`7d`、`30d` 按一次领取的 `startedAt` 筛选，从查询时间往前推，含两端 |
| `filter` | 本次结果 `running`、`succeeded`、`failed`、`uncertain`，或附加标记 `requeued`、`later`、`late`、`review` |
| `page` | 默认 1，正整数且不超过 1000000，越过最后一页得到空列表 |

字符串条件省略或传空字符串表示不限。返回 `{now,page,pageSize,total,counts,items}`。每页 20 条，按 `startedAt`、任务 ID 和尝试序号依次降序排列。每次查询反映当时的状态，翻页期间可能有新领取。`total` 是所有条件下的尝试数。`counts` 只忽略 `filter`，其中 `all` 为全部尝试数，`jobs` 为不同任务数，其他键与 `filter` 取值一致。

- 每行的 `id` 为任务 ID，`attempt` 为本次序号。`node,agent` 始终对应当次领取。`target` 为原派单目标 ID，`byRole` 区分岗位和直派。请求独占桌面时另含 `desktop: true`。
- `startedAt,endedAt,outcome,tokens` 记录本次开始、结束、结果和原始 Token 用量。时间为 Unix 毫秒。运行中结束时间为 `null`。用量未知为 `null`，报告为零时保留 `0`。`late` 为空或补传摘要 `{receivedAt,outcome,tokens}`，不替换原结果。
- `requeued` 为本次结束时是否自动重排。`later` 表示当前总尝试数大于本次序号，含手动重试。`status,attempts,resolvedAt` 是整单当前状态、总尝试数和人工结案时间，未结案时 `resolvedAt` 为 `null`。筛选 `review` 会返回当前状态为待核查的任务在范围内的所有尝试。标记可能重叠。
- 仅查询已记录的领取。未领取的任务、旧库缺失的轨迹不会生成占位行。记录不含指令、输出、核查备注和补传原文。用 `GET /api/jobs/:id/attempts` 核对任务轨迹，用 `GET /api/jobs/:id` 查看当前详情。

## 快速查找任务

`POST /api/jobs/lookup` 使用管理入口和个人身份。只读操作，仅接受 JSON 对象，无 URL 查询参数。输入关键词时控制台只筛选已同步的功能和资源。下列查询需单独提交。

```json
{"mode":"job","q":"writer_2","page":1}
```

| 参数 | 说明 |
| --- | --- |
| `q` | 必填字符串，原长最多 64，不能含控制字符或令牌。匹配前去除两端空白 |
| `mode` | 可省略，默认为 `job`。可选 `request` |
| `page` | 可省略，默认为 1。整数 1 至 1000000，固定每页 20 条 |

- `job` 按任务 ID 或最初指定的岗位、智能体 ID 查找。仅允许英文字母、数字、短横线和下划线，按字面包含匹配，忽略英文大小写。精确命中任务 ID 时该条在最前。管理员和运维员查询全部任务，员工只查本人记录。不会检索正文、结果、实际接单成员和设备。
- `request` 仅管理员可用。`q` 必须是区分大小写的完整应用请求号，格式为 `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`。不同应用可使用同一号码，保留历史来源。应用自行核对请用 `POST /api/v1/receipts`。
- 其余结果按创建时间倒序，同一毫秒内按写入顺序倒序。每次读取当前数据，翻页期间若新增任务，页边界可能变化。超出结果范围时 `items` 为空，仍返回总数。

成功响应示例

```json
{
  "now": 1780000002000, "demo": false, "mode": "job",
  "page": 1, "pageSize": 20, "total": 1,
  "items": [
    {"id":"565a650a-363f-4cb2-86e0-1fa37c4d7054","agent":"writer_2","byRole":true,"status":"queued","createdAt":1780000000000}
  ]
}
```

`byRole` 为真表示 `agent` 是原岗位 ID。`request` 模式每行另有 `appId` 和 `capability`。时间为 Unix 毫秒。响应不含请求号、指令、输出或成员信息。打开详情须另调 `GET /api/jobs/:id`，由控制端重新鉴权。

无效条件、多余字段或 URL 参数返回 400，未认证返回 401，无权查询该范围返回 403，已授权账号使用 GET 返回 405，超过 32 KiB 返回 413。请避免在反向代理和访问日志中记录请求正文。

## 分页检索资料库

`POST /api/files/search` 查询当前身份能读取的资料。管理员和运维员可跨部门检索，员工只限本部门。只读用户和外部应用不能查询。这项操作和读取引用预览都不派单、不调用模型、不计入下载次数。请求不接受 URL 查询参数，关键词放入 JSON 请求体。

```json
{"mode":"content","q":"缺货天数","kind":"knowledge","mine":false,"offset":0}
```

| 字段 | 取值与默认行为 |
| --- | --- |
| `mode` | 默认 `metadata`，查文件名、部门、上传者和文件 ID。`content` 查知识资料的文件名和正文 |
| `q` | 最多 100 个 UTF-16 单位，去掉两端空白，正文检索必填。按连续字面文本匹配，英文字母 A 到 Z 忽略大小写，`%` 和 `_` 也按普通字符匹配 |
| `kind` | 默认空字符串，另可用 `knowledge` 或 `file`。正文检索不接受 `file` |
| `mine` | 默认 `false`。`true` 限本人上传，仍按当前部门权限检查 |
| `offset` | 默认 0，非负安全整数，每页 20 份。超出总数返回空列表 |

结果包含 `offset、limit、total、items、usage`。`total` 是当前匹配的文件数。`usage` 返回本人上传的文件数 `count`、已用字节 `used` 和上限字节 `limit`，不随筛选变化。资料按上传时间倒序排列，时间相同则后入库的排在前面。按 `offset + limit` 取下一页。上传、删除可能使不同请求看到的列表发生变化。发生 409 时重新检索并核对文件 ID。

- 每项返回 `id、name、department、owner、kind、size、type、createdAt`。文件信息检索不传正文。正文检索另外返回 `snippet` 和 `match`。`name` 表示只匹配文件名，`excerpt` 表示完整关键词出现在本次可引用正文，`outside` 表示匹配在节选之外或跨越截断边界。正文优先于同名匹配。
- `GET /api/files/{id}/reference` 按当前权限读取单份知识资料。返回 `id、name、department、owner、createdAt、units、truncated、text`。`text` 包含前置换行、资料说明、文件名和实际引用内容，超长时包含节选提示。`units` 与该段文本的 UTF-16 长度一致。共享文件、已删除或无权读取的资料返回 404。
- 派单时将所选 ID 或[指定片段](#按关键词选取片段)按顺序放入 `knowledge`。将预览文本粘进 `prompt` 会导致重复引用。提交之前可以[核对多份资料占用](#复用个人任务和核对引用长度)。提交时重新验证权限并读取资料。
- `GET /api/state` 带请求头 `X-ClawPool-Files: recent-knowledge` 时，`files` 仅包含最新 12 份可读知识资料的元数据。未指定该值的旧客户端仍收到最多 500 份文件元数据。完整检索不受这两项上限影响。

## 按关键词选取片段

`POST /api/files/{id}/passage` 仅供有权读取这份知识资料的个人账号使用。员工限本部门。该请求不会创建任务或触发模型。禁止 URL 查询参数，以下两种 JSON 请求体任选其一。

**按关键词定位**　例如在门店巡检记录中查看第 3 处匹配所在行。

```json
{"q":"缺货天数","index":3,"span":"line"}
```

- `q` 必填，与资料库正文检索使用相同的字面匹配规则，只查正文。按从头到尾互不重叠的顺序计数。`index` 从 1 开始，默认 1。未匹配或序号超出总数时返回 422。
- `span` 可以是数字 400、1200、3600，默认 1200。控制端围绕匹配位置截取文字，接近首尾时会移动范围。`"line"` 取该行，排除行尾 CR、LF 或 CRLF。超长行以匹配位置为中心在该行内最多取 4,000 个 UTF-16 单位。自动选取时避免切开代理对和 CRLF。
- 响应包含 `id、name、department、owner、createdAt、start、end、length、text、units、truncated、match`。`length` 是解码后原文的 UTF-16 长度，`start` 从 0 计且包含，`end` 不包含。原换行保留。`text` 是实际附在任务指令后的完整引用，含资料名与从 1 起算的范围说明。`units` 等于 `text.length`。`truncated` 表示这份引用只覆盖部分原文。
- `match.index` 与 `match.total` 是当前序号和命中总数。高亮使用 `text.slice(match.offset, match.offset + match.length)`。这里的偏移量相对于返回的 `text`，而 `start`、`end` 相对于资料原文。

**按范围复核**　将上一次返回的 `start` 和 `end` 原样传回同一接口，例如 `{"start":4500,"end":4535}`。响应的 `match` 为 `null`。范围须在原文内，长度为 1 至 4,000 个 UTF-16 单位，不能截断代理对或只含空白。非法范围或混用两种请求返回 400，资料删除、共享文件或不可见时返回 404。

**提交与重发**　以下请求体可以直接用于 `POST /api/jobs/knowledge`。提交 `POST /api/jobs` 时使用相同的 `knowledge` 数组，另填派单目标与任务指令。示例编号与位置请按真实响应替换。

```json
{"knowledge":["brief",{"id":"inspection","start":4500,"end":4535}]}
```

普通字符串 ID 沿用默认引用。片段对象只接受 `id、start、end`，同一文件不能同时指定片段和默认引用，也不能指定多段。合计仍限三项。控制端按当前权限从原文件提取片段。检索词、预览正文和高亮位置都无需发送。用同一请求号重发时，引用顺序或范围变化会返回 409，调整对象内字段顺序不影响回执。

## 复用个人任务和核对引用长度

以下接口使用控制端个人身份，供管理员、运维员和员工调用。应用令牌不具备这些权限。获取草稿和计算引用长度均为只读操作，两个接口均拒绝 URL 查询参数。

- `GET /api/jobs/{id}` 在可复用时带 `reusable: true`。旧任务无法可靠分离指令时返回 `reuseUnavailable: "legacy"`。从原单创建的任务可带 `copiedFrom`，值为原任务 ID。
- `GET /api/jobs/{id}/draft` 只允许本人读取已成功、失败或取消的手工任务。返回 `id、updatedAt、attempts、agent、byRole、targetAllowed、prompt、knowledge、missing`。`prompt` 是原始指令，`knowledge` 是按原顺序仍有权读取的 `{id,name,department}` 列表。指定片段另有 `start、end`，复用时保留两项。失效资料只计入 `missing`。管理员和运维员另有 `pin、pinAvailable、tag、skill、desktop、priority、timeoutSec`。原目标不再授权或设备不可用时提示用户重选。应用任务、自动化来源、验收试单、恢复前的记录和已人工处置的不确定任务不可复用。来源不可见返回 404，旧指令无法还原返回 409。
- `POST /api/jobs/knowledge` 仅接受 `knowledge` 数组，允许 0 到 3 项，支持资料编号或片段对象。响应含 `limit`、`units` 和按请求顺序排列的 `items`，每项含 `id、units、truncated`，片段对象另有 `start、end`。`units` 包括引用说明、文件名、正文和节选标记的 UTF-16 长度。默认引用资料超过 4,000 个单位时正文只取前 3,980 个单位，修正截断的代理对并加提示。实际提交的 `prompt.length + units` 不能超过 16,000。控制台在本地计算去除首尾空白后的指令长度，该请求只发送资料编号和可选范围。
- `POST /api/jobs` 仍可直接新建。复用时填入完整的新内容，并在 `copyOf` 原样传回草稿的 `id、updatedAt、attempts` 三项。仅当 `missing` 大于 0，且用户已确认时提交相同数值的 `acknowledgeMissing`。所有引用都按本次 `knowledge` 读取。控制端再次核对原单状态、版本、缺失数量、目标权限和引用。来源变化时重新获取草稿，勿静默重试。

例如，某员工有权使用 `brief` 岗位，原资料有一份失效。核对后，使用新的 `Idempotency-Key` 和下列请求体提交。示例中的编号、时间和执行次数要替换为真实响应。

```json
{
  "agent": "brief",
  "byRole": true,
  "prompt": "根据本周报表整理简报",
  "knowledge": ["this-week"],
  "copyOf": {"id":"previous-job","updatedAt":1780531200000,"attempts":1},
  "acknowledgeMissing": 1
}
```

新任务拥有独立编号。超时先使用原请求号查 `GET /api/jobs/receipt`。对本版已受理的同一请求，完全相同的内容在授权仍有效时可取回原回执，即使资料随后被删除。指令、引用顺序、来源版本或有效调度参数冲突时会拒绝复用请求号。新建另一项业务任务必须使用新请求号。

## 结果中心

使用管理入口与本人令牌。管理员、运维员可查询全部成功任务。员工仅可查自己的手动和定时任务，按任务归属判定。只读用户无权访问，外部应用仍应使用 `/api/v1/jobs/{id}`。下面三个接口都不接受 URL 查询参数。

| 请求 | 行为 |
| --- | --- |
| `POST /api/jobs/results` | 只读查询。JSON 可为空对象，允许 `page`、`q`、`source`、`period`、`starred` 和 `warning` |
| `GET /api/jobs/{id}/result` | 只读预览，返回单条列表记录及 `output`，不含原始指令。不存在、未成功或非本人可见时均为 404 |
| `POST /api/jobs/{id}/star` | 请求体只允许 `{"starred":true}` 或 `{"starred":false}`。返回 `{id,starred}`。明确设值，可重复操作。收藏按登录用户保存，不改变派单归属、执行时间或权限 |

- `page` 为 1 至 1000000 的整数，默认 1。每页 20 条。`q` 最多 120 个 UTF-16 码元，去除首尾空白后按字面子串匹配任务 ID 和原始目标 ID，忽略 ASCII 大小写。运维员和管理员还可查实际 Mac、实际智能体、应用和能力 ID。搜索不匹配指令、结果正文或外部请求号。
- `period` 为空或 `24h`、`7d`、`30d`。从控制端当前时刻回溯，完成时间恰好落在起点也计入。`source` 为空或 `manual`、`schedule`、`app`、`workflow`、`trial`、`integration`、`other`。员工只能指定前两类或空。`starred` 为布尔值，默认 false，设为 true 则只返回本人收藏。
- `warning` 默认空字符串，表示不限。`any` 表示只查需核对的成功结果，也可指定 `empty`、`truncated`、`invalid` 或 `omitted`。例如 `{"source":"manual","warning":"omitted","starred":true}` 查询本人收藏且附件未传输的手动派单。
- 响应包含 `now,page,pageSize,total,counts,warningCounts,items`。`warningCounts` 给出 `any` 及四种类型在本人可见结果中的数量，保留收藏等其他条件，忽略 `warning` 自身。`counts.all` 与 `counts.starred` 表示应用其余条件后的总数和个人收藏数。`total` 为当前筛选命中数。按 `updatedAt`、`id` 依次降序。翻页时有新任务完成，记录位置可能改变。
- 每条包含 `id,agent,byRole,source,createdAt,updatedAt,attempts,starred,bytes,outputWarning`。`bytes` 按实际回传文本的 UTF-8 字节计算，含警告后缀。没有警告时本页 `outputWarning` 为空字符串。管理员、运维员额外收到 `node,assignedAgent,appId,capability`。列表不包含执行正文。时间戳单位为毫秒。

## 结果完整性

应用查询、提交返回的已有成功任务、集成接口与控制台任务详情**仅在存在警告时**额外提供 `outputWarning`。执行状态仍为 `succeeded`。自动化应在处理文本前检查字段和实际正文。发现任何警告或空白正文，保留原任务 ID 并转人工核查，勿重新派发。

| 警告 | 含义 |
| --- | --- |
| `truncated` | 超过 64000 个 UTF-16 码元的回传上限，文本以 `[结果过长，已截断]` 结束 |
| `omitted` | 同一响应中有文本和媒体引用，执行机只返回文本，末行 `[仅返回文本，附件未传输]` |
| `invalid` | 空字符或无效的 Unicode 代理项已被替换，末行 `[文本含无效字符，已替换]` |
| `empty` | 已记录成功但没有有效文本，例如历史空结果。当前标准 Worker 对仅含媒体或无文本的回复按执行结果不确定处理 |

保留原 Worker 协议。控制端识别文本末尾换行后的完整标记，原文如恰好以该标记结尾也会提示复核。多种情况并存时只报告末尾标记，截断优先。旧 Worker 未标记的附件或替换字符无法从历史文本推断。未出现警告也不能据此推断业务已经完成。平台不会跟随媒体链接或读取回复中提到的本地路径。通过[指定产出文件](#上下文与资料交接)提交的文件由 Worker 独立校验和回传。

## 个人派单草稿

本机控制台和手机管理入口允许管理员、运维员、员工操作本人的手动任务草稿。无查询参数。使用小写 UUID v4 作草稿 ID，由客户端为每份新草稿生成一次。管理员也无法从这些接口读取其他人的草稿。每个账号最多 20 份。

| 请求 | 语义 |
| --- | --- |
| `GET /api/drafts` | 返回 `{items,limit}`，按最近保存时间倒序。每项只含 `id,revision,updatedAt,title,agent,byRole,referenceCount` |
| `GET /api/drafts/{id}` | 返回版本元数据、原始指令、目标和 `targetAllowed`。`knowledge` 仅含当前有权使用的资料元数据及可选范围。`missing` 为失效资料数。非员工还会收到调度字段和 `pinAvailable` |
| `POST /api/drafts/{id}/save` | 新建返回 201，更新返回 200，正文均为单项元数据。使用相同 ID、原版本和同样内容重复保存当前版本，返回 200 和已有记录 |
| `POST /api/drafts/{id}/delete` | 发送 `{"revision":1}` 并确认当前版本。成功返回 `{"ok":true}` |

员工首次保存示例

```json
{
  "revision": 0,
  "missing": 0,
  "title": "华东回访",
  "prompt": "整理需要优先跟进的问题。",
  "agent": "brief",
  "byRole": true,
  "knowledge": []
}
```

管理员和运维员还需提交 `pin,tag,skill,desktop,priority,timeoutSec`，空值和默认值分别为 `"","","",false,0,300`。员工不得附加这些字段。`title` 可空，最多 40 个 UTF-16 码元。`prompt` 须为有效非空文字，最多 16,000 个码元。`agent` 允许空字符串。`knowledge` 按顺序提交最多三份不同资料的编号或 `{id,start,end}`，范围规则同[引用长度核对](#复用个人任务和核对引用长度)。草稿不保存自动重试、失联重派、派单请求号或资料正文。

更新使用最近读取的 `revision` 和经用户确认的 `missing`。提交任务时在普通 `POST /api/jobs` 正文中增加 `"fromDraft":{"id":"…","revision":1,"missing":0}`，并提供独立的 `Idempotency-Key`。提交的是最终编辑过的任务字段，权限和资料会重新核对。不得同时使用 `copyOf` 或 `acknowledgeMissing`。受理和清除同版草稿在同一事务中完成。原请求号与相同正文仍可找回原回执。

冲突返回 409，请重新核对版本和「我的派单」。读取不存在、已关闭或其他人的草稿返回 404。删除、提交、账号停用和灾备恢复会清除相应草稿内容，保留已用编号及归属、版本和时间，防止迟到写入重新创建。审计记录 `drafts/create`、`drafts/update`、`drafts/delete` 只记录动作和操作人，派单沿用 `jobs`。

## 任务关注

使用控制台个人凭据，只能关注本人提交的手动任务和单次定时运行，员工还需匹配当前部门。每人最多 30 项。排除应用、旧集成、试单、工作流及其他账号的任务。关注记录不会扩大任务访问权限。原生手机入口支持以下接口。只读用户无权访问。

- `GET /api/jobs/{id}` 的 `canFollow` 表示该来源和账号能否关注。名额在写入时核对。
- `GET /api/state` 对有权限的用户返回 `following`，含 `now`、`limit`、`total`、`unread` 和 `items`。每项仅含 `id`、`revision`、`unread`。只读用户没有此字段。
- `GET /api/follows` 返回同样的顶层结构。每项另含 `agent`、`byRole`、`title`、`status`、`attempts`、`createdAt`、`updatedAt`、`followedAt`、`resolved`、`source`。有结果警告时附带 `outputWarning`，同样计入控制台「异常」。来源为 `manual` 或 `schedule`。无个人标题时为空串。时间为 Unix 毫秒。未读项优先，同组按任务更新时间倒序排列。清单不包含指令、结果、执行机或实际分配的智能体。
- `POST /api/follows` 接受 JSON 请求体，最大 32 KiB。两种方法均拒绝 URL 查询参数。每次只能执行一种操作。

| action | 其余必填字段 | 效果 |
| --- | --- | --- |
| `follow` | `id` | 新关注从当前状态起算，重复关注保留已有未读状态 |
| `seen` | `items` 含 1 至 30 项 | 标记指定版本已读，重复确认相同版本不会计入此次变更 |
| `unfollow` | `items` 恰好一项 | 取消指定版本的关注，任务继续执行 |

`items` 每项严格为 `{id,revision}`。使用最新清单返回的 64 位小写十六进制版本字符串。任务动态变化或重新关注会生成新版本。已读操作不改变版本。成功返回 `{ok:true,action,changed}`，其中 `changed` 为实际改变的条数。只读查询不会确认任何提醒。

重复 ID、额外字段或格式错误返回 400。任务不属于本人或不符合来源要求返回 404。版本变化、原关注已移除或名额已满返回 409，整批回滚。响应丢失时先重新读取，不自动重放。常规重启与个人令牌换发保留记录。停用和灾备恢复会清除相应记录。

## 离线提醒

`GET /api/outage-notifications` 供管理员和运维员在管理控制台或手机 HTTPS 入口读取本人的设置。读写均不接受查询参数。未配置通知渠道也可查看[离线巡检与中断记录](#离线巡检与中断记录)。

- `available` 表示本人已绑定可用渠道，`enabled` 默认关闭。无绑定时两者为 false，`revision` 和 `last` 为 null，`testAfter` 为 0。
- `revision` 是离线提醒独立的 64 位小写十六进制版本。`last` 为 null 或 `{kind,status,at}`，`kind` 为 `test` 或 `outage`。`status`、`at`、`testAfter`、`now` 见[手机提醒](#手机提醒)。
- `POST /api/outage-notifications` 限 1,024 字节的 JSON。以下两种请求均使用刚读取的 `revision`，成功返回与 GET 相同的结构及新版本。`enabled` 只接受布尔值，传 false 关闭。测试不改变开关。

```json
{"action":"set","enabled":true,"revision":"<离线提醒设置版本>"}
```

```json
{"action":"test","revision":"<离线提醒设置版本>"}
```

无可用绑定时写入返回 403，参数错误返回 400，设置版本冲突返回 409，测试过频返回 429。响应丢失时先重读。开启时包括当前仍离线的设备。同轮多台合并，每个账号对同一次中断最多尝试一次，发送前已恢复或暂时隐藏的中断会跳过。离线提醒与测试分别每 60 秒最多一次。通知不含设备名、账号或链接，`accepted` 只表示 ntfy 已接收。[核对手机实收](https://github.com/HappyStupidChild/clawpool/blob/main/docs/notifications.md#设备离线提醒)

## 应用令牌到期提醒

`GET /api/expiry-notifications` 只在管理控制台与手机 HTTPS 入口提供，仅管理员可读本人设置。没有查询参数。读取不会登记订阅或触发投递。

- `available` 表示已有可用绑定，`enabled` 表示本人已开启。没有绑定时两者为 false，`revision` 和 `last` 为 null。
- `revision` 为此提醒设置的独立版本。`last` 为 null 或 `{kind,status,at}`。`kind` 为 `test` 或 `expiry`，`status`、`at`、`testAfter`、`now` 沿用[手机提醒](#手机提醒)定义。回执只证明通知服务的处理状态。
- `POST /api/expiry-notifications` 限 1,024 字节的 JSON，无查询参数。下面的 `revision` 使用刚读取的值。保存时 `enabled` 必须为布尔值，测试时不传此项。测试不改变开关。

```json
{"action":"set","enabled":true,"revision":"<到期提醒设置版本>"}
```

```json
{"action":"test","revision":"<到期提醒设置版本>"}
```

本人无可用绑定时写入返回 403，字段错误返回 400，版本冲突返回 409，重复测试限频返回 429。响应丢失时先读取设置及最近记录。每名管理员在每个应用令牌版本的 7 天、24 小时及到期阶段各最多尝试一次，同轮合并，业务提醒和测试分别限频 60 秒。见[阶段划分与手机实收核对](https://github.com/HappyStupidChild/clawpool/blob/main/docs/notifications.md#应用令牌到期提醒)。

## 审批提醒

管理控制台与手机 HTTPS 入口支持 `GET /api/approval-notifications`。仅限管理员本人。无查询参数。调用不登记订阅、不发消息、不修改任何审批决定。

```json
{"available":false,"apps":false,"operations":false,"revision":null,"last":null,"testAfter":0,"now":1800000000000}
```

- `available` 表示管理员已绑定通知主题。没有绑定时返回上面的结构。`apps` 与 `operations` 分别控制新应用请求和新运维申请，两者均默认关闭。
- `revision` 为当前账号审批偏好的版本，已配置时是 64 位小写十六进制字符串。与任务关注、个人任务提醒的版本相互独立。
- `last` 为 null 或 `{kind,status,at}`。`kind` 为 `test`、`apps`、`operations` 或 `both`。`status`、`at`、`now`、`testAfter` 和[手机提醒](#手机提醒)定义一致。`accepted` 表示通知服务已受理，审批决定仍需查原记录。

`POST /api/approval-notifications` 仅接收 JSON，限 1,024 字节，不含查询参数。保存范围需要两个布尔值。仅在用户明确要求时发送一次测试，测试不更改偏好。示例中的版本需替换为最新读取值。

```json
{"action":"set","apps":true,"operations":false,"revision":"<审批提醒版本>"}
```

```json
{"action":"test","revision":"<审批提醒版本>"}
```

成功时均返回完整设置和新版本。额外字段、类型错误或非法版本返回 400，非管理员或未绑定时写入返回 403，版本冲突返回 409，过于频繁的测试返回 429。写入中断先 GET 核对，避免重复测试。请勿传入账号、主题、地址或令牌。

只提醒启用后新增且投递时仍有效的申请。两类审批共用每位管理员的 60 秒合并间隔，审批测试另计。停用账号或灾备恢复会清除偏好。详见[接入与核对](https://github.com/HappyStupidChild/clawpool/blob/main/docs/notifications.md#管理员审批提醒)。

## 手机提醒

登录控制台后调用 `GET /api/follows/notifications`。设置属于当前个人账号。只有管理端和手机入口支持。只读账号、Worker 和外部应用不能代为设置。GET 不发送提醒。

| 字段 | 含义 |
| --- | --- |
| `available` | 当前账号是否已绑定渠道。演示环境恒为 false |
| `mode` | `off` 关闭，`attention` 包括失败、待核查和有结果警告的成功任务，`finished` 另含正常完成和取消。历史结果不会因升级重新投递 |
| `revision` | 64 位小写十六进制设置版本，与任务关注版本分开。未配置为 null |
| `last` | null 或 `{kind,status,at}`。kind 为 `test`、`attention` 或 `finished`。status 为 `queued`、`sending`、`accepted`、`rejected`、`unknown`。at 为毫秒时间戳 |
| `now`、`testAfter` | 服务端当前时间、下一次可申请测试的最早时间，均为毫秒时间戳。无冷却时 testAfter 可为 0 |

`POST /api/follows/notifications` 发送 JSON，限 1024 字节。保存设置用 `{"action":"set","mode":"attention","revision":"<上次读取的设置版本>"}`。明确确认发送一次测试用 `{"action":"test","revision":"<上次读取的设置版本>"}`。关闭时也可测试，测试不会自动开启提醒。成功返回与 GET 相同的结构及新版本。`queued` 表示已进入调度器队列。`accepted` 表示收到匹配的 ntfy 回执，手机实际收件还需另行确认。

两个接口均拒绝查询参数。额外字段、未知选项或非法版本返回 400，无绑定时写入返回 403，版本变化返回 409，过于频繁的测试返回 429。出现冲突或网络中断后只重新读取，不自动重放。勿在请求中加入账号、主题、URL 或令牌。参见[配置与送达核对](https://github.com/HappyStupidChild/clawpool/blob/main/docs/notifications.md)。

## 我的派单

`POST /api/jobs` 可选填 `title`。标题为单行字符串，最多 40 个 UTF-16 代码单元，去除首尾空白，省略或全空白均按无标题处理。它单独存储在控制库中，随备份保存。调度指令、执行机任务、回执、通用任务详情和复用草稿均不含标题。相同 `Idempotency-Key` 对应的标题若改变，返回 409。先查询原回执，修改内容另建任务。

`POST /api/jobs/sent` 为只读查询，使用个人管理凭据和 JSON 请求体。空对象取第一页。上限 32 KiB，拒绝 URL 参数、额外字段、常见凭据和邮箱。只列当前账号自己有权查看的手动派单，员工还须匹配当前部门。排除应用、定时运行、工作流和试单。只读用户返回 403。外部应用按[接入说明](apps.md)查本应用的任务。

```json
{"q":"华东周报","period":"7d","status":"succeeded","page":1}
```

| 可选字段 | 规则 |
| --- | --- |
| `q` | 最多 64 个 UTF-16 代码单元，按字面子串匹配标题、任务 ID 或请求的岗位或智能体 ID。ASCII 字母忽略大小写 |
| `period` | 空串、`24h`、`7d` 或 `30d`，以本次查询时刻向前滚动，含起点 |
| `status` | 空串或 `queued`、`running`、`review`、`failed`、`succeeded`、`cancelled` 之一。已核查结案也计入 `cancelled` |
| `page` | 正整数，最大 1,000,000，每页 20 条。越界页返回空数组 |
| `anchor` | 首次省略。翻页沿用首个响应的非空 `anchor`，排除其后插入的任务。锚点失效时返回 409，清空并从第一页重查 |

返回 `now`、`page`、`pageSize`、`total`、`counts`、`anchor` 和 `items`。`counts` 含 `all` 及每个状态在筛选状态前的数量，`total` 为筛选状态后的总数。`anchor` 为本账号可见的最新插入手动任务 ID，无记录时为空串。每次重新计算状态、授权和时间范围。按提交时间倒序，同毫秒按插入顺序倒序。

`items` 每项含 `id`、`title`、`agent`、`byRole`、`status`、`createdAt`、`updatedAt`、`attempts`、`maxAttempts`、`resolved`。成功但交付不完整时另含 `outputWarning`，状态和数量仍归入 `succeeded`。旧版无标题记录的 `title` 为空串。`byRole=true` 表示 `agent` 是请求的岗位。查看指令或结果时再按原权限请求 `GET /api/jobs/:id`。

## 个人任务进度

员工在管理入口使用个人令牌调用 `POST /api/jobs/progress`。传空 JSON 对象 `{}` 可读第一页。无需提供员工 ID。请求体最大 32 KiB，拒绝 URL 参数、多余字段和含令牌的搜索内容。仅查询已有状态，不会派单、清理过期任务或触发重试。

```json
{"q":"brief","source":"manual","target":"role","filter":"attention","page":1}
```

| 可选字段 | 取值 |
| --- | --- |
| `q` | 任务 ID 或原派单目标的字面子串，忽略 ASCII 字母大小写，最多 120 个 UTF-16 码元。只匹配 ID 和目标。 |
| `source` | `manual` 手动、`schedule` 定时 |
| `target` | `agent` 指定智能体、`role` 按岗位 |
| `filter` | `attention`、`queued`、`running`、`succeeded`、`failed`、`review`、`cancelled` |
| `page` | 1 至 1000000 的整数，默认 1，超出结果页数返回空列表 |

字符串条件传空字符串表示不限。返回 `{now,page,pageSize,total,counts,items}`。按 `updatedAt` 倒序，同一毫秒时后写入的任务优先。每页 20 条，翻页期间状态可能变化。`total` 含所有筛选，`counts` 只忽略 `filter`，包含 `all`、`attention` 和六种任务状态的计数。`attention` 与状态有交集，不能直接相加。

每行有 `id,agent,byRole,status,attempts,createdAt,updatedAt,progress`。`agent` 是原目标 ID。成功但有结果警告时，行内另含 `outputWarning`。列表不含指令、输出或设备信息。`progress` 提供以下字段。

- `code` 在排队时为 `ready`、`busy`、`unavailable`、`authority` 或 `expired`，分别表示有空位、繁忙、没有可接单目标、原授权或重试条件变化、到达等待截止时间。检查沿用全队列的调度规则。其他任务取当前状态，人工关闭的记录为 `resolved`，此时外层 `status` 仍为 `cancelled`。
- `source,reason,action` 表示派单来源、当前原因和处理建议。`attention` 标记本轮等待超过五分钟、无可用目标、授权变化、到期、失败、待核查、已核查结案及结果需核对。带结果警告的成功任务保持 `status=code=succeeded`。`needsReview` 只标记 `review` 与 `resolved`，提醒核实外部业务影响。
- `now,waitingUntil,startedAt,endedAt,resolvedAt` 均为 Unix 毫秒。依次为查询时间、定时任务排队截止时间、最近一次实际尝试的开始和结束时间、人工结案时间。不存在或未记录的时间为 `null`，自动重排后仍可能有上次执行的记录。

员工调用 `GET /api/jobs/:id` 仅能读取本人任务。详情的 `progress` 另含 `totalRuns` 和 `runs`。后者按尝试序号倒序，最多 10 条 `{attempt,startedAt,endedAt,outcome,requeued}`。`outcome` 可为 `running,succeeded,failed,uncertain`，`requeued` 表示该次结束时自动重排。旧库已有尝试次数可能多于时间记录数。本人指令仍可读取。**从 rc.25 开始，员工仅在 `succeeded` 时获得 `output`，其他状态返回空字符串。** 请按 `progress.code` 处理，勿解析错误原文或依赖内部 `retryBlocked`。个人详情不返回实际接单成员、设备身份、结案备注或原始执行错误。

## 全队列诊断

管理员与运维员可从本机或手机管理入口查询。两个接口均为只读，不接受 URL 查询参数。它们不会清理到期任务、发起模型请求、占用执行位置或改变队列顺序。仅分析当前 `queued` 任务。待审批的应用请求请在[审批中心](apps.md#应用审批中心)查看。

### 按条件查询

向 `POST /api/queue/analysis` 发送 JSON 对象，请求体最大 32 KiB。发送 `{}` 即可查看所有来源。以下示例查看需要独占桌面且资源繁忙的应用任务。

```json
{"source":"app","desktop":true,"availability":"busy","page":1}
```

| 可选字段 | 范围 |
| --- | --- |
| `page` | 从 1 起，最多 1000000。每页 25 项 |
| `q` | 最长 120 个字符，在任务 ID、智能体或岗位、技能、标签、固定设备 ID、应用 ID 和能力 ID 中匹配字面子串，英文字母不区分大小写。不检索任务指令、结果或外部请求号 |
| `pin` | 精确匹配任务明确指定的设备 ID。不会把可以自动调度到该机的任务或以前在该机执行的任务一并列出 |
| `source` | `manual` 普通派单、`employee` 员工派单、`app` 外部应用、`integration` 集成接口、`workflow` 工作流、`schedule` 定时计划、`trial` 投产试单 |
| `desktop`、`byRole`、`longWait` | 默认均为 `false`，即不限制。设为 `true` 分别筛选独占桌面、按岗位、本轮等待严格超过 300 秒的任务 |
| `availability` | `ready` 有可用位置、`busy` 资源繁忙、`unavailable` 没有可接单的设备 |
| `cause` | 下表的一个主要原因。字符串条件留空表示不限 |

返回 `{now,page,pageSize,total,thresholdSeconds,counts,causes,oldestAt,longCount,items}`。各条件取交集。`counts` 按接单状态统计，`causes` 按主要原因统计，`longCount` 是超过 5 分钟的数量，`oldestAt` 是本轮最早入队的时间，无记录为 `null`。这些汇总忽略 `availability` 和 `cause` 两个条件，便于在同一范围内比较。`total` 和 `items` 应用全部条件。队列变化会影响翻页。

每项含 `id,agent,byRole,skill,pin,tag,desktop,priority,attempts,since,source,appId,capability` 及 `availability,cause,reason,action,summary`。时间为 Unix 毫秒。按 `since` 从早到晚排列，同一时刻按数据库插入顺序。`since` 从本轮进入队列起算，不包含审批等待和此前执行时间。真正领取仍服从任务优先级和调度策略。

| 接单状态 | 主要原因 |
| --- | --- |
| `ready` | `ready` 有可用位置，等待 Worker 领取 |
| `busy` | `desktop` 独占桌面正被占用，`capacity` 设备或智能体并发已满 |
| `unavailable` | `skill` 技能不可用，`agent` 目标或岗位不匹配，`health` Gateway 或探测未就绪，`delivery` 结果补传阻塞，`tag` 标签不符，`paused` 暂停或维护，`offline` 离线或未首报，`scope` 设备未登记或授权范围内无候选 |
| `unavailable` | `authority` 授权已变或原任务受重试限制，`expired` 原申请或等待时限已到，尚待控制端清理 |

### 核对候选设备

`GET /api/queue/{id}/inspection` 返回该项的全部字段、服务器时间 `now` 和 `options`。任务不存在返回 404，已经离开排队状态返回 409。此时请重新查询或查看任务详情。

- `summary` 含 `total,ready,busy,unavailable,freeSlots`。最后一项是这条任务按当前条件可使用的空闲位置，多个任务可能共享同一批位置。不能把所有任务的空位相加当成集群并发。
- `options` 列出任务原有授权和指定范围内的设备、状态、原因、建议、占用与上限、可用位置、候选智能体和匹配的 `agents`。每个智能体可查看 `active,limit,freeSlots,availability,reason,action`。尚未登记的指定设备只显示标识和状态，不推测硬件信息。授权失效或到期的任务没有候选。
- 单项诊断与 `GET /api/jobs/:id/diagnostics` 会在当前[调度策略](#调度策略与存储配额)的优先窗口内，为符合优先条件的非固定设备添加 `preferred:true`。窗口结束后所有合格设备都可以领取。设备排序不随负载分变化。
- 单项诊断的每台设备另含 `occupants`，仅列该设备正在执行的 `{agent,startedAt,desktop}`。独占桌面者优先，`agent` 为实际领取者，旧记录缺失的智能体或开始时间为 `null`。即使占用者不属于所查目标岗位，也计入同机占用。不会返回占用任务的指令、结果或提交人。
- 一个任务只计入一个主要原因。可用设备优先，其次是资源繁忙的设备。都不可用时，选择最接近满足条件的一项建议，详见每台设备的判断。`candidate` 只代表该机的当前候选，无派单承诺。复查时重新读取心跳、策略和占用。
- 参数有误返回 400，超出查询体积限制返回 413。无权限的管理角色返回 403。应用与执行机入口不提供后台诊断。操作步骤见[排队诊断](https://github.com/HappyStupidChild/clawpool/blob/main/docs/operations.md#排队诊断)。

## 值班检查和审计

- `GET /api/state` 的 `nodes[].freeSlots` 是计入各 Agent 上限后的剩余并发。管理员和运维员另可查看 `desktopBusy`、`attention.queue`、`attention.operations` 与 `attention.backup`，分别表示桌面占用、超时等待、待批运维与控制端定时快照。
- `GET /api/queue` 返回 `{now,thresholdSeconds,jobs,nextAfter}`，按本轮入队时间升序，严格超过 300 秒才显示。每页至多 25 项，下一页将 `nextAfter` 作为查询参数 `after` 发送。值为 null 时结束。队列随派发变动，重新进入队列的任务会按新时间计。响应不含任务原文。
- `GET /api/jobs/:id/diagnostics` 仅限排队中的任务，离开队列后返回 409。`availability` 为 `ready`、`busy` 或 `unavailable`。`options` 只返回派单授权范围内的设备及各自的原因，`candidate` 是检查时符合条件的候选 Agent，不预留位置。
- `GET /api/audit/history?actor=admin&action=approve&limit=50` 按序号降序返回 `{rows,nextBefore}`。`actor` 用完整 ID 精确匹配，`action` 和 `target` 按字面子串匹配，ASCII 字母不区分大小写。每个筛选词最多 160 个 UTF-16 码元。`from` 含起点，`until` 不含终点，均为 Unix 毫秒。`limit` 允许 1 至 200，默认 50。按相同条件传入 `before=<nextBefore>`，游标为空时停止。每条记录仅有 `seq`、`at`、`actor`、`action`、`target`。原先的 `GET /api/audit?after=0` 仍按序号升序导出。
- 请不要把密钥、任务原文或个人信息作为查询参数。数据库管理员可以改动审计记录，合规留存应由独立系统完成。

## 投产检查与标准试单

这些管理接口支持手机入口。请使用个人管理员或运维员凭据。应用令牌和 Worker 凭据均不能调用。

### 只读检查

`GET /api/readiness` 从当前已登记设备及控制端汇总证据生成报告。查询条件同名只可出现一次。示例 `GET /api/readiness?nodes=mini-01,mini-02&hours=24&requireTrials=1`。只读检查不会安排任务、发出设备指令或生成快照。

| 查询参数 | 默认值 | 作用 |
| --- | --- | --- |
| `nodes` | 已登记的全部设备 | 逗号分隔的 1 至 100 个不同 ID。第一次心跳未到的登记也参与检查 |
| `sourceBatch` | 不限定批次 | 仅管理员可用。传入接入批次 ID 时必须同时指定 `nodes`，各节点均须属于原批次且当前已就绪 |
| `hours` | `24` | 成功证据和最近备份的时间窗口，整数 1 至 8760 |
| `agent`、`allAgents` | 全部有效 Agent | 填 `agent` 检查每台特定 Agent，不与 `allAgents=1` 同用。只设 `allAgents=0` 表示每台至少一个 |
| `requireVersion`、`requireOutbox`、`requireAttempts` | `1` | 分别要求 Worker 与调度器同版本、已上报健康且空的本地队列、成功执行轨迹 |
| `requireTrials` | `0` | 仅接受当前配置下最新标准试单成功且回复匹配，自动要求轨迹 |
| `trialDetails` | `0` | 设为 `1` 后，按同一份设备和成员筛选条件返回试单覆盖明细，并让目标校验值包含本次观察到的最新试单 |
| `requireBlueprints`、`requirePowerStatus` | `0` | 分别启用全群岗位方案检查、目标设备电源状态上报检查。电源检查仅管理员可用 |

布尔参数仅支持 `1` 和 `0`。返回 `automaticPass,checkedAt,demo,controllerVersion,nodes,blockers,warnings,manual` 及本次检查条件、快照和全群待核查汇总。节点的 `issues` 仅列本机问题。`trialReady` 表示当前是否能尝试派发，不能替代验收结论。`agents[]` 返回 `id,latestSuccess,version`，其中 `latestSuccess` 为匹配当前规则的 ISO 时间或 null。`version` 为目标校验值，仅供提交时核对，用途不同于 Worker 的软件版本号。网页导出会去掉校验值并替换节点和 Agent ID。演示环境始终无法通过正式检查。

#### 按接入批次检查

管理员可在[接入批次详情](#首次连接和交接)中选择 `state=ready` 的设备。将签发响应的 `batchId` 或批次列表的 `items[].id` 原样传给 `sourceBatch`。它是小写 UUID，区别于界面显示的批次序号、单台设备的 `inviteId` 和标准试单请求号。

```http
GET /api/readiness?sourceBatch=92f58cf0-45e4-41b4-9666-9d3793806b99&nodes=mini-01,mini-02&trialDetails=1
```

控制端用同一时刻的设备状态核验每个 ID 的大小写、原签发记录和就绪状态。成功时报告返回相同的 `sourceBatch`，节点明细只含列出的设备，全群阻断条件仍单独检查。即使其他设备也已就绪，检查范围也不会自动扩大。查看试单覆盖不会发送任务。

未明确指定节点、ID 重复或参数格式错误返回 400，非管理员或演示环境使用此参数返回 403，找不到批次返回 404。任一节点不属于原批次、已换发或不再就绪时返回 409，需重新查询批次并确认范围。若代理拒绝过长的地址，请保留 `sourceBatch`，分组传入更少的 ID。

#### 试单覆盖明细

例如 `GET /api/readiness?trialDetails=1&nodes=mini-01,mini-02&agent=writer&hours=24`。`nodes[].coverage` 按设备内的智能体 ID 去重，未收到清单时返回空数组。只读查询不会取消超时试单。范围由 `nodes` 和 `agent` 限定，`requireTrials` 决定验收条件，覆盖明细始终按标准试单计算。

| 字段 | 类型和含义 |
| --- | --- |
| `id,model,roles` | 智能体 ID、成员模型或默认模型、岗位 ID 数组。未上报模型时为空串 |
| `eligible` | 是否进入有效成员集合，等价于出现在同一节点的 `agents[]`。被排除的成员也能看到最近状态，不计入有效分母 |
| `availability,reason,action` | `ready`、`busy`、`unavailable`，附当前派单原因和处理提示。排除原因优先于整机不可用原因 |
| `state` | `missing` 无记录、`expired` 匹配超出窗口、`changed` 配置变化或恢复后旧证明失效、`queued` 排队、`running` 执行中、`review` 待核查、`failed` 失败、`cancelled` 取消、`mismatch` 回复不符、`passed` 当前匹配 |
| `at` | 最新试单状态的 ISO 时间，无记录为 null。批次序号确定先后，即使两条记录时间相同 |

明细不含试单所属人、批次号、任务 ID、提示词或结果。网页从明细中选择 `eligible` 为真且设备 `trialReady` 的成员，排除 `queued`、`running` 和 `review`。发送时使用同一读取结果中 `agents[].version`，不要跨报告复用。推荐客户端采用 `trialDetails=1`。未带明细的旧版报告保留原目标校验方式，无法识别预览后已结束的另一批试单。

### 发送与查回执

1. 先核对目标、权限和额度。正式环境将调用各设备的 OpenClaw，可能产生模型费用。发送 `POST /api/trials`，为本批设置唯一请求头 `Idempotency-Key`，使用 UUID 即可。仅在明确确认后提交以下结构，`version` 替换为刚检查的目标原值。

   ```json
   {
     "confirm": true,
     "targets": [
       {"node": "mini-01", "agent": "writer", "version": "<该设备该智能体的目标校验值>"}
     ]
   }
   ```

2. 每批 1 至 10 对，不能重复或附加任意指令。所有目标均通过校验后才会原子建单。按本人和请求号去重。首次 HTTP 201，同号同参数同顺序返回 HTTP 200 和 `duplicate:true`。目标已变、明细预览后最新试单变化、存在同目标在途试单、最近试单待核查或同号不同参数返回 409。每次新建按目标写入审计。
3. RC50 起，控制端为新批次保留原始有序目标摘要。发现记录缺失、顺序不一致或状态与匹配结果矛盾时返回 409，请先核对原始任务。旧记录没有摘要，无法仅凭剩余序号识别末尾成员缺失。查询和提交的成功响应格式不变。
4. 断网时先 `GET /api/trials/:id`，`id` 为原请求号。404 也可能是原请求尚未完成。请勿用新编号自动补发。`GET /api/trials` 从新到旧每页最多 20 批，下一页使用 `?before=<nextBefore>`，游标为空时结束。只提供本人批次，批次 ID 不跨用户共享。
4. 批次格式为 `{id,createdAt,items:[{node,agent,jobId,status,matched}]}`。`createdAt` 为毫秒，只有 `succeeded` 的 `matched` 是布尔值，严格比较去除首尾空白的文本与 `CLAWPOOL_OK`。其他状态为 null。普通任务详情仍按原权限提供结果。每项固定设备及 Agent，任务超时设为 120 秒，排队满 10 分钟仍未领取则取消，不重派。配置变化会使原证明失效。结果不明确时须核查外部业务。

### 首次上线和版本

- 完整心跳 `POST /api/worker/heartbeat` 的顶层可带 `workerVersion`，例如 `1.0.0-rc.117`。`machine.version` 继续表示 OpenClaw 版本。未上报 Worker 版本时不得推断一致。
- 管理员和运维员可从 `GET /api/state` 获取 `registeredNodes`、`controllerVersion`、上报的 `nodes[].workerVersion` 和 `evidence.trialSuccesses`。已签发但尚未兑换的接入码不属于登记名单。
- 仅管理员可读取 `enrollments` 中已兑换、未上线节点的 `registrationId`。原登记确实无法继续时，调用 `POST /api/nodes/:id/withdraw` 传 `{"registrationId":"原登记标识","confirm":"原节点ID"}`。该操作使原 Worker 令牌失效。若已收到心跳、登记已更新或目标是静态节点，操作将被拒绝。确认撤销后，原 ID 可以重新签发接入码。

### 接入诊断

`GET /api/state` 在管理员和运维员视图中增加 `workerConnections` 数组。按 `lastAt` 倒序列出已登记节点最近一组通过认证后被拒绝的心跳。旧控制端缺少本字段时，客户端应提示未提供记录。匹配 `registeredNodes` 时使用完整节点 ID，不能只遍历 `nodes`，尚无首次心跳的登记也可能有记录。

```json
{
  "id": "mini-01",
  "code": "instance_busy",
  "firstAt": 1800000000000,
  "lastAt": 1800000004000,
  "count": 2,
  "recoveredAt": null,
  "retryAt": 1800000020001,
  "version": "1.0.0-rc.117"
}
```

- 时间使用 Unix 毫秒。`version` 为被拒报告中的有效 Worker 版本或 `null`。最近接受的版本仍在 `nodes[].workerVersion`。
- 同一有效实例连续遇到同一原因时累加 `count`，间隔超过 30 秒、实例或原因变化、上次已恢复则重新计数。`firstAt` 可以早于最近 30 分钟。`recoveredAt` 记录该实例随后首次被接受的时间，无法关联或尚未确认时为 `null`。同一节点下其他实例的成功不会改变它。
- `retryAt` 仅在实例冲突时表示当时预计最早可交接的时间。旧进程继续上报时可能顺延。其他原因返回 `null`。控制端重启、撤销登记或距最后一次拒绝满 30 分钟后记录消失。
- 列表只含上述字段。身份验证未通过、请求体无法解析、领取任务、提交任务结果和其他非心跳请求均不会写入此列表。拒绝不更新已接受的心跳时间、设备清单或任务租约。

`POST /api/worker/heartbeat` 保持原 HTTP 状态和 JSON 错误体。控制端在已通过认证并进入心跳校验的请求失败时，用 `X-ClawPool-Heartbeat` 响应头给出以下固定原因。旧版或代理未传递响应头时，按 HTTP 状态提示核查。`401` 请在本机核实节点身份与入口。

| HTTP | 原因 | 含义 |
| --- | --- | --- |
| 409 | `instance_busy` | 另一实例的最后心跳距今不超过 20 秒 |
| 409 | `device_duplicate` | 该设备已绑定其他节点 |
| 409 | `fingerprint_changed` | 与此节点原有指纹不一致 |
| 409 | `protocol_old` | 已登记完整设备信息后收到旧格式心跳 |
| 409 | `receipt_mismatch` | 运维回执不匹配该设备和实例 |
| 400 | `agent_mismatch` | 上报的授权智能体与本机清单不一致 |
| 400 | `invalid_report` | 版本、设备信息、负载或其他心跳字段无效 |
| 403 | `mock_mismatch` | 模拟及正式运行模式不一致 |

正式设备的登录凭据和设备指纹均匹配时，`instance_busy` 可附带 `X-ClawPool-Device-Match: 1`，帮助区分重载期间的短暂冲突。该提示不含指纹和实例 ID，不能证明旧进程已退出，也不会缩短保护期。

`instance_busy` 可带 `Retry-After`，以秒向上取整，范围 1 至 21。两条心跳发生在同一毫秒时，必须等待超过 20 秒，显示 21 秒。内置 Worker 仅用它估算等待时间，保持原心跳频率和任务续租规则。

### 离线巡检与中断记录

仅管理员和运维员可在管理控制台和手机 HTTPS 入口查看。`GET /api/state` 的 `workerOutages` 按记录序号倒序列出每台已登记设备最近一次可见中断。没有可见中断的设备不在数组中。时间均为 Unix 毫秒。

- 控制端约每 2 秒巡检一次。超过 20 秒未收到有效心跳，设备即显示离线。从上次有效心跳和控制端启动分别算起，两者都达到当前告警阈值才新增中断记录，已有中断保留。
- 正式环境管理员调用 `GET /api/outage-policy` 读取 `{minutes,revision}`，初始值为 2 分钟、修订号 0。`POST /api/outage-policy` 提交相同结构，使用最新修订号和 1 至 60 的整数分钟数。冲突返回 409，修改会记入审计。管理员和运维员可在 `GET /api/state` 的 `outagePolicy` 中读取当前值。此设置不改变派单资格或个人推送开关。
- 未报到、心跳时间在未来、暂停接单或有 `queued`、`running`、`review` 运维的设备不新增记录。暂停或运维期间暂时隐藏持续中的中断，只有再次接受心跳才记为恢复。恢复记录满 24 小时移出，未恢复的中断不受此时限影响。
- 每项含 `{id,lastSeen,detectedAt,recoveredAt,occurrences}`。`lastSeen` 为中断前最后一次有效心跳，`detectedAt` 为巡检发现时间，`recoveredAt` 为恢复心跳时间，未恢复时为 null。`occurrences` 统计该设备所有可见中断，至少两次计入「反复中断」。最近心跳请看 `nodes[].lastSeen`。心跳间隔无法证明 Mac 实际停机时长。

- 正式环境中，已恢复的反复中断项另带当前账号的 `review:{seq,revision,acknowledged,expiresAt}`。序号绑定最近一次中断，修订号初始为 0。若没有新中断，`expiresAt` 为反复中断自动移出待处理的时间，即倒数第二次恢复后 24 小时。
- 管理员和运维员可向 `POST /api/nodes/{id}/outages/review` 提交 `{seq,revision,acknowledged}`，确认传 true，撤回传 false。设备当前在线才能确认。成功返回 `{id,seq,revision,acknowledged}`，修订号加一。状态变化或中断更新返回 409，重新读取状态后再核对。操作记入审计，只影响当前账号的概览。新中断单独处理，巡检记录、其他账号、手机推送和任务状态保持不变。

`GET /api/nodes/{id}/outages` 用完整、区分大小写的设备 ID 只读查询同一范围内的中断。首次不带参数。返回 `{id,now,total,events,nextBefore}`。`total` 为当前可见总次数。`events` 每页最多 10 项，按 `seq` 倒序，每项含 `{seq,lastSeen,detectedAt,recoveredAt}`。

下一页仅传 `?before=<nextBefore>`，不重复游标对应的记录，`nextBefore` 为 null 时结束。游标须为无前导零的十进制正整数，最大值为 `9007199254740991`。参数错误、重复或多余返回 400，设备未登记返回 404。游标不属于该设备当前可见记录时返回 409，请从第一页重查。

## 设备影响和逐次执行

仅开放在管理页面对应的 API 上，须使用管理员或运维员个人身份。应用令牌、Worker 令牌、只读用户和员工无权查看。使用[值班手册](https://github.com/HappyStupidChild/clawpool/blob/main/docs/tracking.md)中的判定口径。时间为 Unix 毫秒。以下三种查询均不返回指令、执行输出或租约。

- `GET /api/state` 的 `evidence.tracedSuccesses` 含已采集到的最近成功轨迹，按 `node,agent` 分组，`updatedAt` 为最后一次成功结束时间。常规 `evidence.successes` 仍保留旧版任务记录。
- `GET /api/nodes/impact` 不接受查询参数。`{now,items}` 中的每个设备含 `id,name,resourceGroup,lastSeen,checkedAt,reasons,counts`。`reasons` 可同时列出离线、未就绪、暂停和维护等原因。`counts` 包括 `running,queued,review,replayed`。`GET /api/state` 中 `attention.impact` 汇总需跟进的设备数 `nodes`、待核查任务数 `review`、近 24 小时结果不明后重排次数 `replayed`，以及当前停止接单的设备上的指定排队与在途数 `queued,running`。
- `GET /api/nodes/:id/impact?group=queued` 查询指定设备，返回设备字段及 `now,group,jobs,nextAfter`。支持 `review,running,queued,replayed,failed,succeeded`。省略分类则按上述顺序选择第一项非空分类，全空时使用 `running`。当前任务按状态更新时间升序，近 24 小时的分类按时间降序。每页最多 20 条。翻页须保留原分类并传 `after=<nextAfter>`。`replayed` 每条对应本机一次结果不明后的自动重排，`attempt` 和 `agent` 是原执行序号和实际智能体，`status` 是任务当前状态。其他分类的 `assignedAgent` 是实际智能体，排队时为空。`at` 为对应事件或状态更新时间。设备已注销时返回 404。
- `GET /api/jobs/:id/attempts` 返回 `{now,id,status,attempts,missing,nextBefore,runs}`。每页 20 次，按领取序号降序。下一页传 `before=<nextBefore>`。`missing` 是历史未采集的尝试数。每条含 `attempt,node,agent,startedAt,endedAt,outcome,requeued,tokens`。`outcome` 可为 `running,succeeded,failed,uncertain`。`endedAt` 执行中为空，结果不明时表示控制端判定时间。`requeued` 仅表示此次结果触发自动重排。用量未知时 `tokens` 为 null。
- 游标为 null 即已到末页。列表随任务推进而变化，回到首页刷新可取得新记录。

### Worker 交付结果

执行端使用独立 Worker 身份。`POST /api/worker/claim` 可附带 `exclude`，最多 64 个本机尚未释放的任务 ID，控制端会跳过它们。`POST /api/worker/heartbeat` 成功响应在续租失败时附带 `invalidated`，仅包含本次上报未续上的 `{id,lease}`。仅应中止本地仍匹配两项的执行。

`POST /api/worker/finish` 提交 `id,instance,jobId,lease,output` 和可选 `usage`。成功或明确失败提供布尔 `ok`。结果不确定时提供 `uncertain:true` 并省略 `ok`。控制端在一次事务中登记结果、轨迹、用量和回执摘要。当前已认证实例重复提交同一租约、结果和相同标准化用量时，返回 `{"ok":true,"duplicate":true}`，不再计量。普通回传遇到已失效租约或结果冲突会被拒绝。此确认仅适用于控制端收取结果，无法替业务系统消除副作用。

### 加密队列与补传核查

- Worker 在完整设备心跳顶层附加 `delivery`。示例为 `{"pending":0,"oldestAt":null,"expired":0,"fault":false,"blocked":false}`。`pending` 为 0 至 256，非空时 `oldestAt` 为最早待传的 Unix 毫秒数。`expired` 为该身份在本地累计清理的过期数。`blocked` 表示暂停领取新任务，故障必定阻塞。省略 `delivery` 表示没有上报。支持补传的控制端在此心跳中返回 `deliveryProtocol:1`。
- `POST /api/worker/finish` 附带 `durable:true` 时，调用者必须是已登记设备的当前实例。相同身份、租约、结果、输出和标准化用量可跨实例去重。若租约已失效，只有控制端仍持有该次匹配凭据，且失联判定未超过 24 小时时，才允许补充一次证据，返回 `{"ok":true,"late":true}`。重复确认只返回 `{"ok":true,"duplicate":true}`。恢复隔离会清空未使用的补传凭据。
- 管理员和运维员可从 `GET /api/state` 查看 `nodes[].delivery` 以及近 24 小时的 `attention.late`（`total,latestAt`）。`GET /api/jobs/late` 每页返回 20 条以内，格式为 `{now,items,nextBefore}`，下一页使用 `?before=<nextBefore>`。按接收时间倒序列出所有历史补传的 `id,attempt,node,agent,receivedAt,outcome,status`。`outcome` 表示补传结果，`status` 表示任务当前状态。
- `GET /api/jobs/:id/attempts` 的对应记录可附带 `late:{receivedAt,outcome,tokens}`。单独的 `GET /api/jobs/:id/attempts/:attempt/late` 仅管理员可访问，无查询参数，返回 `id,attempt,node,agent,receivedAt,outcome,tokens,output`。每次成功读取登记「查看补传原文」及任务 ID、执行序号。普通任务结果及对外应用接口不会返回此证据。见[处置手册](https://github.com/HappyStupidChild/clawpool/blob/main/docs/delivery.md)。

## 定时派单

仅通过管理入口使用个人身份。用于只读日报、周报等可预估成本的任务，详见[使用说明](https://github.com/HappyStupidChild/clawpool/blob/main/docs/schedules.md)。所有时间戳为 Unix 毫秒。

1. `POST /api/schedules/preview` 只校验输入和授权并计算日历，不建计划、不保留位置、不调用模型。`days` 从周一 1 到周日 7，`time` 为 24 小时制 `HH:mm`，`zone` 为 UTC 或有效 IANA 地区时区。`limit` 为 1 至 90 的整数。`byRole` 和 `pin` 可省，默认按智能体自动匹配设备。员工仅限本人授权智能体或岗位，不接受指定设备。指定设备须已登记，暂时离线允许，未登记或已移除返回 409。示例请求如下。

```json
{
  "name": "周一简报",
  "agent": "writer",
  "prompt": "整理 {{date}} 的公开动态，列出三条可核对的结论。",
  "time": "09:00",
  "days": [1],
  "zone": "Asia/Shanghai",
  "limit": 4
}
```

2. 读取返回的 `slots` 数组，向用户展示未来最多 5 个时点、目标、指令和费用影响。确认后向 `POST /api/schedules` 发送刚才的内容，附加 `confirm:true` 和 `expectedNextAt`（原 `slots[0]` 数值），并带请求头 `Idempotency-Key`。首次成功返回 201 和计划详情。时间失效或同一请求号绑定不同计划返回 409。同账户及相同请求号、内容重放返回 200 和 `duplicate:true`。断网后应先用相同请求头 `GET /api/schedules/receipt`，未查到时核对列表和原请求，避免重复创建。
3. `GET /api/schedules?scope=mine&page=1` 返回 `{items,total,page}`，每页 20 项。`scope=all` 只允许管理员。可传 `status` 筛选 `active`、`paused`、`review`、`finished` 或 `archived`。`GET /api/schedules/:id` 另含 `slots` 和 `runs`，创建人还可看到 `prompt`。`runs` 按预定时间从新到旧列出 `dueAt`、`jobId`、`status` 和 `reason`，未派单的跳过记录为 `skipped` 且任务号为空。`used` 包括已跳过时点。
4. 暂停或归档时向对应接口发送 `{"revision":1}`，数字取详情中的当前修订号。恢复时还要带 `confirm:true` 和刚复核的 `expectedNextAt`。过期页面提交会被拒绝，请刷新核对。暂停或归档只撤回尚未领取的任务。归档后不能恢复。每人最多保留 20 份未归档计划。
5. `GET /api/state` 的 `scheduleReviewCount` 对管理员汇总全部待复核计划，对员工和运维员仅统计本人。定时任务在可见的队列、历史和任务详情上带 `scheduleDueAt`，有权查看计划的用户还会收到 `scheduleId`。只读用户无上述字段。调度失败时先核查任务，不可直接重试原计划任务。

## 提交回执、个人模板和批量接单

这些路径只供本机控制端和已启用的手机管理入口使用。外部平台应使用 `/api/v1/jobs` 和应用自身的 `requestId`。页面操作见[派单手册](https://github.com/HappyStupidChild/clawpool/blob/main/docs/dispatch.md)。

- `GET /api/jobs/receipt` 使用和原 `POST /api/jobs` 相同的个人令牌身份和 `Idempotency-Key` 请求头。查到时返回 `{id,status,createdAt}`，查不到返回 404，缺失或无效请求号返回 400。即使是管理员，也只能按请求号查本人提交的任务。原请求可能仍在传输，404 不保证没有接单。此操作不触发执行。确认重发时须沿用原请求号和原参数。回执可在引用资料被删除后查询，重新提交则仍需通过资料检查。
- `POST /api/templates` 只接收 `{"name":"周报","prompt":"按部门汇总本周公开进展"}`，成功返回 201 和 `{id,name,createdAt}`。名称 1 至 40、指令 1 至 16000 个 UTF-16 码元。每人最多 50 个，重名或超限返回 409。`GET /api/templates` 返回这些元数据的数组，`GET /api/templates/:id` 另含 `prompt`。读取或删除他人的模板返回 404。创建和删除审计按模板 ID 记录，不保存模板名称和指令。套用模板仍需另行正常派单。
- `POST /api/nodes/intake` 接收 `{"ids":["mini-01","mini-02"],"paused":true}`，恢复时使用 `false`。接收 1 至 50 项，按 ID 去重，成功返回 `{changed,unchanged}` 两个数量。维护中的设备需要变更或命中恢复保护时返回 409，未找到设备返回 404。失败时不保存部分变更。仅对实际变更的设备记录逐台审计，连接中断请先读取 `/api/state` 核实。

## 维护检查

管理员和运维员通过本机或手机管理入口操作。两个接口均使用 JSON 对象，最大 32 KiB，不接受查询参数。外部应用、MCP 和 Worker 无管理权限。详见[值班流程](https://github.com/HappyStupidChild/clawpool/blob/main/docs/operations.md#维护检查)。

1. `POST /api/nodes/maintenance/preview`，请求体如 `{"ids":["mini-01","mini-02"]}`。只传 1 到 50 个不同的节点 ID。尚无首次心跳或未知节点返回 404。可在暂停前后重复读取，不修改任务、计划、运维或审批状态。
2. 返回 `{now,demo,ids,confirmation,summary,nodes,impact}`。`summary` 汇总 `total`、`paused`、`drained` 台数和 `running` 调度器在途任务、`review` 待核查任务及运维、`pending` 已知待回传结果数。`nodes` 每项含 `id,name,paused,online,lastSeen,active,workerRunning,pending,review,phase,reason`。缺少当前有效上报时 `workerRunning` 或 `pending` 为 `null`，不能按 0 处理。
3. 需要暂停时，先向值班人员展示完整检查结果。全已暂停或存在妨碍暂停的运维冲突时 `confirmation` 为 `null`。用户明确同意后向 `POST /api/nodes/maintenance/confirm-pause` 提交 `{"ids":["mini-01","mini-02"],"confirmation":"上一步返回的确认值","confirm":true}`。控制端在同一事务中重新检查账号、选择、设备状态、受影响任务、计划版本和替补情况。变化时返回 409，重新检查再确认。成功返回 `{changed,unchanged}`，只记录实际暂停的节点。重复使用旧确认值无法再次暂停已恢复的节点。
4. 提交应答丢失时只重复第一步，核对 `nodes[].paused` 与操作记录。所有设备暂停后可每 5 秒刷新一次。检查不会自动运维或恢复。恢复时按原有 `/api/nodes/intake` 接口明确指定设备。

| `phase` | 含义 |
| --- | --- |
| `needsPause` | 尚未暂停 |
| `waiting` | 需收到暂停或控制端重启后的新心跳 |
| `running` | 调度器或 Worker 仍报告在途任务 |
| `delivery` | 有待传结果或队列阻塞、异常 |
| `review` | 有待核查任务、未结运维或仍在重启、关机观察期 |
| `offline` / `unknown` | 离线、心跳时间异常或缺少设备、回传信息 |
| `drained` | 已暂停，当前心跳显示本平台在途任务和回传队列均已清空，无未结运维与待核查任务 |

`impact.summary` 按来源统计 `queued,pending,schedules`，按接手结果统计 `pinned,uncovered,busy,covered`。前者的 `pending` 指应用审批，区别于节点的待回传结果。指定所选设备的任务直接归入 `pinned`。其他任务须符合至少一台所选设备的条件，检查时忽略所选设备的接单暂停开关。替代范围只包括本批之外的在线、就绪、未暂停且符合权限与路由条件的设备。

`impact.restricted` 是运维员无权读取明细的他人定时计划数，仍计入汇总。`impact.items` 最多返回 100 条可见明细，依次优先指定设备、无替补、替补繁忙、可接手。每项包含 `kind,id,agent,byRole,pin,tag,skill,desktop,nextAt,status,alternatives,candidate`，`kind` 为 `queued`、`pending` 或 `schedule`。`alternatives` 包括符合条件的繁忙设备，`candidate` 为当前建议的空闲替代设备 ID 或 `null`。估算逐项独立进行，不预留并发。结果中没有指令或任务输出。

## 任务历史和待核查结案

- 管理员、运维员查询失败或待核查任务时，`retryBlocked` 给出禁止重试的原因。原账户已停用、工作流已结束或步骤已变更、外部应用申请、标准试单、定时派单和恢复前的任务均不能直接重试。调用取消或重试时建议发送 `{"expectedAttempt":1}`，数值取刚核对的 `attempts`，不匹配会返回 409。旧客户端的空对象仍兼容，无法校验页面对应的执行次数。

- 管理员、运维员和员工可用 `GET /api/jobs?status=review&limit=100` 获取 `{jobs,nextBefore}`。省略 `status` 查询全部，除常规状态外还可筛选应用待审的 `pending`。按创建时间从新到旧排序，`limit` 为 1 至 200，默认 100。下一页按原筛选条件增加 `before=<nextBefore>`，游标为 null 时结束。
- `q` 可选，去除首尾空白后最多 120 个 UTF-16 码元。按字面子串查询任务 ID、智能体名称、指令开头 320 个字符，ASCII 字母不区分大小写。员工仅查自己的任务。管理侧还可匹配角色、指定节点、标签、技能、应用和能力 ID，以及实际分配的设备和智能体。执行结果不参与搜索。各参数仅允许一次。
- 仅管理员可用 `GET /api/jobs?appId=sales-pilot` 按完整应用 ID 精确匹配，区分大小写。可与 `status`、`before`、`limit` 和一种搜索条件（`q` 或 `appRequestId`）组合。没有匹配时返回空列表。按应用查询仍只在指定原请求号时返回该号码。
- 仅管理员能用 `GET /api/jobs?appRequestId=order-42` 精确匹配应用原请求号，区分大小写。可与 `limit`、`status`、`before` 组合，与 `q` 互斥。此查询和管理员的单条任务详情会返回 `appRequestId`。普通历史搜索不匹配此字段。跨应用可出现同号任务，核对 `appId` 后再查看审批记录。
- `GET /api/state` 的任务列表最多 200 条。允许翻页的用户可见 `nextBefore`，仅管理员和运维员可见最早一批 `reviewJobs`。历史列表的 `prompt` 只展示开头。任务队列和历史列表只为有结果警告的成功任务附带 `outputWarning`，只读用户不接收此字段。使用 `GET /api/jobs/:id` 读取完整正文、尝试次数与结果。员工仅在成功时取得输出，其他状态请查看[个人任务进度](#个人任务进度)。管理侧按情况附加 `appId`、`capability`、`waitReason` 或 `resolution`。
- 必须先在执行设备和业务系统核对实际影响。管理员对仍为 `review` 的记录调用 `POST /api/jobs/:id/resolve`，例如 `{"expectedAttempt":1,"note":"已与业务方核对原单并登记处理情况"}`。`expectedAttempt` 使用刚核查的 `attempts`，说明为单行 4 至 160 个 UTF-16 码元。状态或尝试次数已变时返回 409。成功后仅将调度记录标为 `cancelled`，保留核查人、说明及时间，未撤销外部操作。

## 岗位方案与多人编辑

控制端和手机管理入口使用个人令牌，Worker 与外部应用入口不开放以下管理操作。[完整操作流程](https://github.com/HappyStupidChild/clawpool/blob/main/docs/blueprints.md)

1. `POST /api/blueprints` 提交 `{"name":"简报岗","roles":["news"],"limit":2,"skills":["news.digest"]}`。名称 1 至 40 个 UTF-16 码元，不能重名。角色和技能各最多 32 项，均可传空数组。`limit` 为 1 至 64 或 `null`。成功返回 201 和方案对象。
2. `GET /api/blueprints?page=1` 返回 `{plans,changes,page,pages,total}`，从第一页起每页 20 个应用批次，含当时应用的策略与版本、原策略、是否可回退及原因。`POST /api/blueprints/:id/update` 提交完整定义与当前 `revision`，成功返回新版方案。复制可将所需字段与新名称提交至创建接口。保存方案不会自动改动设备。`GET /api/blueprints/:id` 返回 `{plan,targets}`。每项有节点、Agent、预览版本、当前角色与并发、关联、偏差、不可应用原因和提醒。
3. `POST /api/blueprints/:id/apply` 从预览中选择 1 至 50 个目标，仅回传 `{"targets":[{"node":"mini-01","agent":"writer","version":"预览返回的值"}]}`。版本发生变化、存在不可应用项或目标关联其他方案时返回 409。成功返回 `{changed,unchanged,changeId}`。没有变化时 `changeId` 为 null。`detach` 使用相同格式，只解除当前方案的关联，返回 `{changed}`。
4. `POST /api/blueprints/:id/undo` 接收 `{"changeId":"原应用批次 ID"}`。服务器会重新检查整批状态。回退失败不修改任何目标。`delete` 接收 `{"revision":1}`，只允许删除没有关联的方案。仅版本 1 兼容空对象。回退和应用的逐项审计中均含原批次 ID。
5. `GET /api/state` 对管理员和运维员额外返回 `blueprintSummary`，包括已关联数量 `assigned`、偏差数量 `drift`、暂不可应用数量 `unavailable`，后两项可能重叠。

独立编辑时，建议把打开表单时的以下对象放在请求体 `expected` 字段中。服务器在同一事务中比较原值，冲突返回 409。刷新并核对后再提交。省略该字段的旧客户端继续使用原行为。

| 接口 | `expected` 原值 |
| --- | --- |
| `/api/nodes/:id/agents/:agent` | `{paused,roles,limit}`，默认值为 `false`、空数组、`null` |
| `/api/nodes/:id/settings` | `{name,group,department,allowedAgents,autoThrottle}`，降载取本机 `localThrottle` |
| `/api/nodes/:id/capacity` | 原先配置的 `cap` 数值或 null |
| `/api/policies` | 对应名称原有的 `{maxSlots,autoThrottle,allowedAgents}`，未创建时为 null |

## 设备并发和接单授权

RC62 起，管理员和运维员可从 `GET /api/state` 的 `nodes[]` 区分各项设置。

| 字段 | 含义 |
| --- | --- |
| `localSlots` | Worker 上报的本机默认并发，来自心跳顶层 `slots` |
| `slotCeiling` | 本机授权的最高并发。旧 Worker 省略时按 `localSlots` 处理 |
| `cap` | 已保存的调度目标。为 `null` 时跟随本机默认值 |
| `slots` | 实际整机并发上限。先取调度目标或本机默认值，再与本机授权、分组、集群上限取最小值，并应用自动降载。降低上限不会终止在途任务 |
| `machine.agents`、`reportedAgents`、`agents` | 本机发现的清单、Worker 实际放行的 ID、叠加智能体暂停及设备、分组、全局策略后可参与调度的 ID |
| `machine.followAgents` | 可选布尔值，表示本机是否开启跟随。调度端始终以 `reportedAgents` 核对本机授权 |

**设置并发**　向 `POST /api/nodes/mini-01/capacity` 发送 `{"limit":6,"expected":null}`。若本机只允许 2，默认返回 400。管理员明确确认后可发送 `{"limit":6,"expected":null,"defer":true}`。运维员传 `defer:true` 返回 403。保存后 `cap` 为 6，实际并发仍不超过 2。若本机随后放行 4，最多可用 4。发送 `{"limit":null,"expected":6}` 可恢复跟随本机默认值。`expected` 对比原先的 `cap`，不匹配时返回 409。

**指定智能体**　管理员在 `POST /api/nodes/:id/settings` 的完整设备设置中填写 `allowedAgents`。显式名单中的已发现成员若尚未获本机授权，会随心跳提示执行机用户核对。`null` 表示设备层不额外限制，不申请新增授权。空数组表示该设备不允许任何智能体接单。只改变控制端名单不能代替本机放行。

**心跳协商**　`POST /api/worker/heartbeat` 的 `machine.slotCeiling` 可省略，提供时须为不小于顶层 `slots` 且不超过 64 的整数。`machine.followAgents` 为可选布尔值。顶层 `agents` 只填本机核实并允许接单的 ID。提供有效可调上限的 Worker 会在成功响应中收到以下字段，旧版省略该上限时不返回这两项。

- `dispatchLimit` 为 `min(cap ?? localSlots, slotCeiling)`。Worker 以本机授权为上限，调度端在领取任务时另行核对全部有效策略。
- `dispatchRequest` 仅在有待核对项时返回。例如 `{"slots":6,"agents":["qc"]}`。没有超限目标时 `slots` 为 `null`，没有待确认成员时 `agents` 为空数组。名单只包含设备显式允许、已发现且 Worker 尚未授权的 ID。此字段只用于本机提示，不会修改执行机配置。

自动跟随仅在本机清单完整核实且不超过 256 个成员时生效，超限或无法完整核实时回退至手动名单。跟随只适用于接单，不扩大运维权限。详见[执行机设置和升级](https://github.com/HappyStupidChild/clawpool/blob/main/docs/worker-management.md#接单设置何时生效)。

## 一个节点内的角色、技能与电源

- `POST /api/nodes/mini-03/agents/writer` 示例请求为 `{"paused":false,"limit":2,"roles":["brief"]}`。上限可为 1 到 64 或 `null`。`roles` 为至多 32 个不重复的 ID。授权交集独立计算。详见完整包的 `docs/operations.md`。
- 管理员和运维员可在新任务或工作流步骤中传 `{"agent":"brief","byRole":true,"pin":"mini-03","skill":"report.export","prompt":"起草简报"}`。省略 `byRole` 时按实际 ID 选择。技能名最多 100 字符，允许单个点分隔。任务记录保留原 `agent` 和实际 `assignedAgent`，执行端领取的是具体 Agent ID。
- `POST /api/commands` 的 `agent.skills` 参数为 `{"agent":"writer","skills":["report.export"]}`，一次覆盖完整范围，0 到 256 个条目，必须保留不可编辑项。`GET /api/state` 的 `nodes[].machine.agents[]` 包含 `policy`、`active`、`queued`、`usage` 及独立 `skills`。`skills:null` 表示尚未核验。
- 电源动作仅正式环境管理员可提交，`nodes` 只能有一个 ID。`power.restart` 和 `power.shutdown` 在 `args` 中传 `{"confirm":"mini-03"}`，必须先暂停并排空。`power.autorestart` 另传布尔值 `enabled`，`power.schedule` 另传未来 5 分钟到 30 天内整分钟的 Unix 毫秒值 `at`。执行端收不到确认字段，指令附加 `expiresAt`，30 秒超时。
- `start` 与 `unlock` 仅接受 `{"confirm":"mini-03"}`。`vault` 必须同时传入 `login`、`recovery`、`remote` 三个 UUID 或空字符串。建议同时附带 `expected` 对象，包含打开编辑器时的这三项原值和设备指纹 `fingerprint`。不匹配时返回 HTTP 409，省略该对象的旧客户端不会检查冲突。`vault/open` 传 `{"purpose":"login"}`，也可选择另外两种用途。详见完整包的 `docs/start-and-unlock.md`。

## 可选的 Paperclip 工单接入

多入口或多节点请直接使用 完整包 `docs/business.md` 中的 `INTEGRATIONS` 配置。下面保留旧版单一固定节点配置，适用于一个可信的业务流程。控制端默认关闭这组传统集成。先在对应 Mac 配好受限 Agent，尤其要限制可读写目录、联网和命令执行。令牌持有者可以给该 Agent 下达指令并读取这个集成入口的全部任务。请勿直接把入口暴露给员工或第三方客户。

| 控制端配置 | 值 |
| --- | --- |
| INTEGRATION_TOKEN | 单独生成的随机令牌，例如用 openssl rand -hex 32 生成 |
| INTEGRATION_PIN | 已注册的节点 ID，如 mini-01 |
| INTEGRATION_AGENT | 该节点允许的 Agent ID，如 reviewer |

在 Paperclip 运行进程所在主机准备 Node.js 和仓库的 `integrations/paperclip.mjs`。参考 [Process 适配器](https://docs.paperclip.ing/reference/adapters/process/) 配置，替换路径、域名和密钥引用。使用专用 Paperclip Agent，按需唤醒。建议只给可信人员分配工单的权限。

```json
{
  "adapterType": "process",
  "adapterConfig": {
    "command": "node",
    "cwd": "/srv/clawpool",
    "args": ["integrations/paperclip.mjs"],
    "env": {
      "POOL_URL": "https://pool.example.com",
      "INTEGRATION_TOKEN": {"type":"secret_ref","secretId":"replace-with-your-secret-id","version":"latest"}
    },
    "timeoutSec": 420
  }
}
```

Paperclip 注入 PAPERCLIP_API_URL、PAPERCLIP_API_KEY、PAPERCLIP_AGENT_ID、PAPERCLIP_COMPANY_ID 和 PAPERCLIP_TASK_ID。没有指定工单时不提交。脚本只读取 [工单 API](https://docs.paperclip.ing/api/issues/) 中属于当前公司、分配给当前 Agent 且状态为 todo 或 in_progress 的工单。只转发标题和描述。公司、Agent、工单 ID、标题与描述共同生成去重标识，内容改变会形成新的请求。

完成时结果写入进程标准输出，可能保存在 Paperclip 运行日志中。默认不修改工单。可按完整包 `docs/business.md` 的回写配置启用 `PAPERCLIP_WRITEBACK=document`，签出并向原工单保存结果文档。等待超过约六分钟会退出，集群任务可能仍在排队或运行，需在 ClawPool 核查。测试用的是本地协议替身，首次接入须先用无敏感内容的工单联调。

## 部门月预算

仅供管理控制台和移动管理入口调用。管理员、运维员可读，管理员可写。应用、Worker、员工和只读账号不具备这些权限。详见[操作指南](https://github.com/HappyStupidChild/clawpool/blob/main/docs/ledger.md#设置部门月预算)。

### 查询与历史

- `GET /api/budgets?month=2027-03` 接受单个 `month`，省略后使用调度器时钟的上海当月。可选 `2000-01` 至 `2099-12`。响应有 `month`、`currentMonth`、`zone`、`generatedAt`、`summary` 和 `items`。按月独立保存，无自动继承。
- 每项返回 `department`、`editable`、`revision`、`limitUsd`、`limitTokens`、`warningPct`、`status`、`incomplete` 和 `usage`。集合包括实际用量、设备及在用成员的部门、智能体部门映射和该月设置过预算的部门。无部门的执行归为 `null`。`editable` 表示该名称是否合规，写入还需管理员权限。
- `usage` 与同月 `GET /api/ledger?zone=Asia%2FShanghai&group=department` 统计口径一致。`knownCostUsd` 和 `knownTokens` 为已知数，无法安全汇总时为 `null`。对应的完整值 `costUsd` 或 `tokens` 为 `null` 时，不能按零用量解释。
- `status` 依次判断未配置 `unconfigured`、任一已知用量达到对应限额 `exceeded`、达到预警比例 `warning`、已配置限额的维度有缺口 `incomplete`，其余为 `ok`。布尔值 `incomplete` 独立保留缺口。`summary` 包含 `configured`、`warning`、`exceeded`、`incomplete` 和 `unconfigured`。预警与达限互斥，缺口可以重叠。
- 当月有配置时，管理和运维的 `GET /api/state` 返回 `attention.budgets`，包含 `month` 与汇总计数。概览与监控最多缓存 30 秒，设置变更会使缓存失效，查询当月预算会立即刷新。
- `GET /api/budgets/history?month=2027-03&department=research` 按版本降序返回 `{month,department,items}`。每项有 `action`、`revision`、`actor`、`at`、两个限额和预警比例。删除记录的两个限额和预警比例为 `null`。

### 设置与删除

管理员以 JSON 调用 `POST /api/budgets`，不加查询参数。以部门当月首次设置为例，提交前请先查询当前版本。

```json
{"action":"set","month":"2027-03","department":"research","limitUsd":500,"limitTokens":10000000,"warningPct":80,"revision":0,"confirm":true}
```

部门名称区分大小写，长度 1 至 100，不允许首尾空格、控制或格式字符、行或段分隔符。两个限额至少设置一个，另一项显式传 `null`。美元大于 0 且不超过 10 亿，最多 6 位小数。Token 为正安全整数。`warningPct` 为 1 至 99 的整数。删除时仅传以下字段。

```json
{"action":"remove","month":"2027-03","department":"research","revision":1,"confirm":true}
```

版本按月份和部门独立递增。首次设置版本传 0，删除后重建要传删除后的最新版本。成功返回 `{"ok":true,"revision":2}` 等新版本并写入审计。版本过期、重复设置相同值或删除不存在的预算会返回 409。响应丢失时，重新查询预算及历史，核对后再决定是否提交。以上操作只调整预警，任务、月报和此前的变更记录均保留。

## 用量月报与模型单价

仅限登录控制台或移动管理入口。应用和 Worker 接口不提供月报或单价管理。详见[月报指南](https://github.com/HappyStupidChild/clawpool/blob/main/docs/ledger.md)。

### 查询与导出

- `GET /api/ledger?month=2027-03&zone=Asia%2FShanghai&group=department&page=1`。月份范围为 `2000-01` 到 `2099-12`，默认上海时区的当前月。`zone` 接受 IANA 时区，`group` 可选 `department`（默认）、`node`、`agent`、`model`、`source`、`app`、`capability`。页码从 1 开始，每页最多 20 组。
- `app` 按应用 ID 分组，`capability` 按 `应用 ID/能力 ID` 分组，区分大小写。同名参数可以筛选，例如 `app=sales&capability=sales%2Fbrief`。组合条件取交集。`app=` 或 `capability=` 匹配没有应用映射的执行。只按原任务关联的 ID 归集，移除授权后仍可查旧记录。
- 同名维度参数用于精确筛选。如 `node=mini-01&agent=main`，`model=` 仅选缺少模型的记录。来源取 `manual`、`schedule`、`trial`、`app`、`workflow`、`integration`、`other`，旧记录可能为空。`quality` 可选 `unpriced`、`unreported`、`legacy`，全部记录请省略。拒绝重复或未知参数。
- `total` 是分组数，`items` 含分组键 `key` 和各项汇总。`summary` 汇总全部匹配分组。`reported` 等于 `succeeded + failed + uncertain`，也等于 `priced + unpriced`。`legacy` 是缺领取快照的已回传记录，包含在 `unpriced` 内。`unreported` 单列已结束但无回传的执行。补传会消除原结束月份的缺口，按实际收到月份入账。
- `tokens`、`costUsd` 在对应总量不完整时为 `null`，`knownTokens`、`knownCostUsd` 表示有依据的部分，超出安全精度时可能为 `null`。月报用领取时的部门和单价，`GET /api/report` 按当前配置重算累计用量。
- 管理员调用 `POST /api/ledger/export`，沿用查询条件，去掉 `page`，请求体为 `{"format":"json"}` 或 `{"format":"csv"}`。成功返回 `{filename,mime,content}` 并写入审计。上限为 5,000 组，超过返回 413。JSON 的 `filters` 记录维度和质量筛选。CSV 含 UTF-8 BOM，首行标题，第二行合计，之后为各组明细。可能被识别为公式的标签会加单引号。

### 按次查询执行明细

`GET /api/ledger/entries?month=2027-03&zone=Asia%2FShanghai&app=sales&capability=sales%2Fbrief&page=1`。管理员和运维员可用。沿用上方月报的时间、质量和维度筛选。`group` 仅回显当前月报分组，明细始终逐次列出。拒绝未知或重复参数。

返回 `{month,zone,from,until,group,page,total,generatedAt,items}`。`total` 为全部匹配的执行次数，每页 20 行，超过末页返回空数组。按 `at`、`jobId`、`attempt` 依次倒序。每次读取当前数据，补传可能改变分页。

| 字段 | 含义 |
| --- | --- |
| `jobId,attempt` | 任务 ID 和从 1 开始的执行序号，两者共同标识一行 |
| `at,outcome` | 回传时刻，未回传时为结束时刻。均为 Unix 毫秒。结果为 `succeeded`、`failed`、`uncertain`、`unreported` |
| `department,source,node,agent,model` | 领取归属、来源、执行设备、实际智能体及 `provider/model`。未知为 `null` |
| `app,capability` | 应用 ID 和应用内能力组合键。无应用关联时两项均为 `null` |
| `tokens,inputTokens,outputTokens,cacheReadTokens,cacheWriteTokens` | 总量、输入、输出、缓存读取和写入。未采集或不完整的分项为 `null` |
| `costUsd,pricing` | 领取时价格估算的美元金额。`priced` 表示已计价。`missing_rate`、`incomplete_usage`、`overflow`、`legacy`、`unreported` 分别表示缺少价格、用量不全、超出精度、无快照、尚未回传，金额均为 `null` |

明细不包含应用原请求号、任务指令、执行结果、账号或令牌。`POST /api/ledger/export` 只导出分组统计，沿用应用及能力筛选。应用、Worker 和个人员工令牌不能读取明细。

### 管理单价

1. `GET /api/pricing?q=example&page=1` 按关键词查已回传或已配置模型，每页最多 20 项。`unconfigured` 是无单价模型数，`incomplete` 是已设输入输出价、历史回传有缓存用量但当前缺相应缓存价格的模型数。`missing` 列出缺项，不追溯更改历史月报。
2. `GET /api/pricing?model=example%2Fassistant` 单独查询。核对当前单价 `rate`、部署配置 `base`、来源 `origin`（`config`、`override`、`unknown`）、最近 10 条控制台变更 `history` 和全表版本 `revision`。
3. `POST /api/pricing` 使用刚获取的 `revision`。以下请求以美元 / 百万 Token 为单位。输入、输出必填，缓存读写未知时省略。零表示免费。

```json
{"model":"example/assistant","action":"set","rate":{"input":2,"output":8,"cacheRead":0.5},"revision":"替换为刚读取的版本","confirm":true}
```

4. 撤回时将 `action` 改为 `reset`，去掉 `rate`，保留其余字段并重新获取版本。撤回会沿用当前部署配置。变更会写入审计，返回 `seq` 及新版本。遇到 409 或响应丢失，重新读取该模型的价格与历史，核对后再决定是否变更。

## 执行机批量接入与跟踪

详细操作见[批量接入和网络](https://github.com/HappyStupidChild/clawpool/blob/main/docs/network.md)。签发和批次查询仅限管理员，使用管理地址。执行机使用自己的入口。

### 先连接再勾选

控制台默认采用此模式。调用 `POST /api/invitations/preview` 提交以下请求。签发时对 `POST /api/invitations` 传入相同内容并追加 `revision`、`confirm:true` 和布尔值 `replace`。

```json
{"ids":["mini-01","mini-02"],"setup":{"discover":true,"names":["质检一号",""]}}
```

- 名称数组与节点列表逐项对应，每项最长 64 个字符，可用空字符串留空。名称和模式参与预览校验。`discover:true` 时必须省略 `expected`。执行机导入 `{"format":"clawpool-worker-v2","id":"mini-01","url":"https://workers.example.org","internal":false}`，入口按部署替换。设备名称保存在控制端。
- 首次心跳后，`GET /api/state` 的 `nodes[].setupPending` 为 true。此时 `agents` 为空，不接新单。管理员从该节点的 `machine.agents` 选择 ID，对照 `reportedAgents` 和 `slotCeiling` 确认 Worker 当前授权。接入批次中的 `reason:"setup"` 表示待勾选。
- 管理员向 `POST /api/nodes/:id/commission` 发送 `{"generation":"本次签发标识","agents":["writer","qc"],"limit":3}`。标识取 `enrollmentRefs[id]`。须在线且探测数据新鲜，名单为该 Mac 已发现的 1 至 256 个不同 ID，整机并发目标为 1 至 64。确认后 `setupPending` 消失，原有暂停和权限限制保留。超出 Worker 本机授权的部分仍待本机确认。设备离线、清单失效、重复提交或登记代次变化时返回 409，先重新读取状态。
- 如需预设名单，可用 `setup:{"discover":false,"names":["质检一号",""]}` 与下文的 `expected` 一起提交。省略 `setup` 的旧请求保留原有行为。

### 核对和签发

1. 向 `POST /api/invitations/preview` 发送 `{"ids":["mini-01","mini-02"],"expected":{"agents":["main","writer"],"tags":["docs"],"slots":2}}`。每批 1 至 100 个 ID，去重忽略大小写。可省略 `expected`。提供时，智能体至少一个，智能体和标签各最多 256 个唯一 ID，本机并发为 1 到 64 的整数。请勿传入地址、密钥或接入码。
2. 返回 `revision` 和按输入顺序排列的 `items`。每行含 `id`、`state`，已签发未兑换的码还返回 `expiresAt`。允许新建 `new`、更新过期码 `expired`，覆盖有效码 `active` 需额外确认。`registered` 已登记、`static` 静态配置、`bound` 原设备占用、`retired` 已退役，均须先移除冲突项并重新预览。
3. 保持节点列表顺序及配置不变，向 `POST /api/invitations` 发送原请求体并追加 `revision`、`confirm:true` 和布尔值 `replace`。只有存在 `active` 且用户明确同意时才设为 `true`，其余为 `false`。状态发生变化时返回 409，整批停止。旧版仅传 `ids` 的调用仍可直接替换原码。
4. 成功返回 201 及 `{batchId,invitations}`。`invitations` 中每项有 `id,code,expiresAt,inviteId`。`code` 仅在本次响应出现。请勿记录整个响应，断网后先查询批次。`inviteId` 用于区分同一设备的不同签发，不能用于兑换。管理员的 `GET /api/state` 可通过 `enrollments` 查看待登记状态，通过 `enrollmentRefs` 核对已兑换的新批次关联。要撤销未兑换码，向 `POST /api/nodes/:id/revoke` 提交 `{"invitationOnly":true,"expiresAt":1800000000000,"inviteId":"本次签发标识"}`，时间替换为实际到期毫秒数。请勿传空对象，该操作会注销动态节点。

### 核对当前登记的签发配置

管理员通过 `GET /api/nodes/:id/enrollment` 只读查询当前已兑换的登记，节点 ID 区分大小写，不接受查询参数。返回 `{id,generation,seq,createdAt,actor,expected}`。连接后勾选的记录另带 `discover:true`。其中 `generation` 为签发关联标识，必须与本次 `GET /api/state` 的 `enrollmentRefs[id]` 相同。若不同，请刷新设备列表并重新查询。批次序号为 `seq`，签发时间 `createdAt` 使用 Unix 毫秒，签发人为 `actor`。

`expected` 只包含签发时填写的 `agents,tags,slots`，当时未填写时返回 `null`。静态节点、未兑换、已撤销或无法关联批次的登记返回 404。需要查询旧批次时使用 `GET /api/invitations/batches?node=<节点ID>`。接口不返回接入码、令牌、地址或证书。

用 `state.nodes[]` 里的 `reportedAgents,tags,localSlots` 核对最近心跳，用 `agents,slots` 查看控制端限制后的范围。另见[设备并发和接单授权](#设备并发和接单授权)中的 `slotCeiling` 和 `cap`。显示名称取自本机最近上报的 `machine.agents[].name`，保存策略只提交智能体 ID。编辑设备设置、并发或分组策略不会改写原始签发记录。

### 更新接入预期

`GET /api/nodes/:id/enrollment` 中的 `expected` 始终是原记录。已调整过的登记另带 `adjustment`，包含 `revision,actor,at,expected`。当前核对标准取 `adjustment.expected ?? expected`。管理员可在 `state.enrollmentRevisions[id]` 查看最新修订号，未调整时使用 0。

正式环境管理员向 `POST /api/nodes/:id/enrollment/expectation` 提交以下结构。用真实登记标识替换示例值，`reported` 必须与该节点最新心跳中的 `reportedAgents,tags,localSlots` 一致。

```json
{"generation":"当前登记标识","revision":0,"action":"accept","fields":["agents"],"reported":{"agents":["main","qc"],"tags":[],"slots":2}}
```

- `accept` 只采纳选中的差异项，`fields` 可选 `agents,tags,slots`，每项最多一次。原来无预期时需同时确认三项。`reset` 配合 `fields:[]` 恢复原签发预期，仍需传最新上报和修订号。
- 成功返回 `{ok:true,revision}`。恢复后修订号仍递增，`adjustment.expected` 为 `null`。过期修订号、上报变化、离线或未完成开通时返回 409。请求不改写原始签发、接入凭据、派单权限或其他节点。
- 接入批次的 `items[].expectationRevision` 表示已调整过。使用更新后预期时，`adjustedSlots` 为相应的预期并发，`mismatch`、差异清单和就绪状态按本机当前预期计算。批次顶部的 `expected` 保留原值。

### 清理过期接入码

仅管理员可在管理入口或手机 HTTPS 入口执行。按[手机接入待办](access.md#手机接入待办)核对 `GET /api/state` 的 `enrollments`。已兑换且等待首次心跳的记录为 `claimed:true`，不参与清理。未兑换的记录中，`expiresAt <= now` 表示已过期，`0 < expiresAt - now <= 300000` 表示有效期剩余 5 分钟以内。两个时间均为控制端的 Unix 毫秒值。

确认后向 `POST /api/invitations/clear-expired` 提交不超过 32 KiB 的 JSON，禁止查询参数和额外字段。`confirm` 必须为 `true`。`items` 包含 1 至 100 个未兑换且已过期的接入码，节点 ID 去重时忽略大小写。请从原记录逐项复制以下三个字段，保持节点 ID 大小写，不传接入码或令牌。

```json
{
  "confirm": true,
  "items": [
    {"id": "mini-01", "inviteId": "629080cb-7714-4a94-b0b6-b7c68691795e", "expiresAt": 1800000000000}
  ]
}
```

- 成功返回 200 和按请求顺序排列的 `{"cleared":["mini-01"]}`。每台设备分别记录事件和 `invitations/clear-expired` 审计。原接入批次保留，对应项显示 `inactive`。清理不会注销设备或重新签发。
- 参数错误返回 400，非管理员或演示环境返回 403。任一项仍有效、已登记、已清理、被替换或与原签发记录不符时返回 409，整批不清理。即使新旧码到期时间恰好相同，也要核对 `inviteId`。
- 响应丢失时，先重读待办、批次和操作审计，再决定是否重新选取。仅凭待办消失无法判断是谁完成了操作。请勿自动重发。

### 首次连接和交接

- 执行机先以 `Content-Type: application/json` 向 `POST /api/worker/hello` 发送 `{}`，成功返回 `{"service":"ClawPool","purpose":"worker","version":"1.0.0-rc.117"}`，版本随部署变化。此请求无凭据，不核验节点授权。实际登记走 `POST /api/enroll`，体内提供大小写完全匹配的 `id` 和独立接入码 `code`。
- `GET /api/invitations/batches?page=1` 按签发顺序倒序返回 `page,total,items`，每页 20 批。可选 `node` 按节点 ID 精确匹配，不区分大小写。只有 rc.12 开始签发的批次有记录。
- `GET /api/invitations/batches/:id` 返回 `actor,createdAt,expiresAt,expected,now,counts,items` 等。每行的 `state` 为 `waiting`、`expired`、`claimed`、`offline`、`review`、`ready` 或 `inactive`。对有心跳的设备可检查 `lastSeen,reason,mismatch,localSlots,effectiveSlots,missingAgents,extraAgents,missingTags,extraTags,restricted`。`expected` 仅记录配置预期，未提供时为 `null`。实际权限由 Worker 和调度策略共同决定。被替换、撤销或恢复隔离的旧批次记录不会跟随同名的新设备。

## 分阶段升级

正式管理员使用下列 POST 接口。查询参数不允许。所有请求使用 JSON。应用凭据不能创建升级计划。

- `/api/rollouts/list` 接受 `{"offset":0}`。返回软件清单、设备可选范围和每页 10 个计划。版本和运行清单取自节点最近一次心跳。
- `/api/rollouts/preview` 接受下方示例参数。设备顺序决定阶段，首台试点固定为一台。kind 也可为 upgrade，此时 version 为设备已授权的 OpenClaw 目标版本。
- `/api/rollouts/create` 提交唯一 requestId、预览返回的 revision 与 spec。相同管理员使用相同请求号和参数重试会返回原计划。版本或配置改变时需重新预览。
- `/api/rollouts/stop` 提交 `{"id":"计划ID"}`。停止后续操作和尚未下发的命令。进行中的操作继续记录结果。

```json
{
  "kind": "worker.update",
  "version": "1.0.0-rc.117",
  "nodes": ["pilot", "office-a", "office-b"],
  "phases": [{"count": 1, "minutes": 30}, {"count": 2, "minutes": 60}],
  "cpu": 95, "memory": 92, "minSuccess": 95
}
```

计划状态依次为 applying、observing，最后为 done 或 stopped。各阶段独立观察，详情包括设备操作、停止原因和已结束的任务尝试统计。没有样本时请勿将其计为成功。

## 恢复演练接口

仅限正式管理员。所有操作拒绝客户端提供的路径、密钥和恢复目标。实际备机准备需要管理员在隔离主机上使用离线命令。

- `GET /api/snapshots` 的 drill 字段包含是否配置副本、自动开关、修订号、当前目标最近 10 次演练和最近通过的快照时间。未配置本机快照时为 null。
- `POST /api/snapshots/drill` 提交 `{"id":"快照编号"}`。202 表示受理，完成后查询记录。running 表示进行中，ok 表示通过。local、replica、timeout、interrupted 分别指本机失败、挂载副本失败、超时和中断。
- `POST /api/snapshots/drill-policy` 提交 `{"revision":0,"enabled":true}`，修订冲突返回 409。
- 监控指标包括 clawpool_rehearsal_automatic、clawpool_rehearsal_replica_configured、clawpool_rehearsal_last_failed 和 clawpool_rehearsal_snapshot_timestamp_seconds。最后一项为 0 时暂无通过记录。

## 动态并发

正式管理员使用 `GET /api/elastic` 读取每台设备策略、当前上限、身份指纹、修订号、资源采样、排队岗位和预计空余位置。hourly 为 null 表示样本不足。接口拒绝查询字符串。

`POST /api/elastic` 提交 node、fingerprint、revision 和完整 policy。请使用最近一次读取的值。设备身份、运行状态、维护或修订变化时返回 409。下方示例要求当前设备允许至少 4 个位置且名为 research 的智能体已经在本机清单内。

```json
{"enabled":true,"min":1,"base":2,"max":4,"cpu":70,"memory":85,"browser":1,"profiles":[{"agent":"research","kind":"browser"}]}
```

类型包括 office、browser、analysis、build、model 和 desktop。省略的智能体按 office 处理。详细规则见[调度说明](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.117/docs/dispatch.md#动态并发与资源画像)。

## OpenClaw 模板与迁移

仅正式管理员可调用。使用 POST 和 JSON，禁止 URL 参数。列表传空对象。模板请求最大 32 KiB，迁移请求最大 4 KiB。操作前应重新读取清单和权限。

| 路径 | 请求与结果 |
| --- | --- |
| `/api/runtime-templates/list` | 返回模板历史、设备最近保存值、关联、例外和差异。discoveredModels 为发现的模型，models 为设备允许列表，runtimeAllowed 表示运行参数写入授权 |
| `/api/runtime-templates/save` | 新建传 `{"id":"","version":0,"name":"通用办公","change":{"type":"runtime","maxConcurrent":3}}`。修订传已有 ID 和最新版本号 |
| `/api/runtime-templates/preview` | 传 `{"id":"模板ID","version":1,"nodes":["mini-01"],"overrides":{}}`。返回逐台差异、阻塞原因和 revision。最多 50 台，只有单台可覆盖模板字段 |
| `/api/runtime-templates/apply` | 传预览原文 spec、revision 和唯一 requestId。返回变更操作列表。保存值一致时只关联 |
| `/api/runtime-templates/adjust` | 传 node、关联 revision 和 action。detach 解除关联，accept 还需要 deviceRevision 和 fields，接受已保存值为例外 |
| `/api/agent-transfers/preview` | 传 `{"source":"mini-01","agent":"main","target":"mini-02","member":"editor","skills":true,"move":false}`，返回 plan 与 revision。员工档案入口另传 `staff` 对象，含 `/api/staff/list` 的 identity、revision 及目标姓名 name。同机复制仅限携带 staff 且 move 为 false 的请求。最终交接时才写入档案并核对汇报关系 |
| `/api/agent-transfers/start` | 传预览请求原文 spec、revision 和唯一 requestId。成功后保存返回的迁移 ID |
| `/api/agent-transfers/list` | 最多返回 200 条，活动迁移优先。检查 operation、status、stage、next 和 reason |
| `/api/agent-transfers/advance` | 传迁移 id、当前 operation 和 action。按 next 选择 skills 或 complete，明确结束用 stop |

apply 和 start 遇到响应丢失时，使用同一账号和相同请求原文重发。收到 409 先重读状态，禁止更换请求号盲目重试。advance 前重新读取当前操作号。只有 move 为 true 且交接完成才暂停来源在平台的接单。迁移不复制凭据、资料或会话。

## 并行组和审批

每步可用 `parallel:true` 加入上一组，首步和最后一步除外。同一组不能交接彼此的结果。默认引用前一组的所有步骤，按编号合并。使用 `handoff.steps` 显式选择已结束组的来源，空数组表示不交接任何前序结果。只有非首组的第一步可指定以下控制字段。

- `delaySeconds` 取 0 至 604800，等待调度端确认前组完成后再计时。
- `approval:true` 要求管理员批准。与等待组合时，到达时间后才能批准。
- `ifContains` 和 `elsePrompt` 成对使用。只允许引用一份前序结果。按文本包含关系选择原指令或备用指令，不影响路由。分别限 80 与 2000 字符。

```json
{
  "name": "门店周报",
  "requestId": "weekly-demo-01",
  "steps": [
    {"agent":"main","pin":"mini-01","prompt":"整理销售变化"},
    {"agent":"main","pin":"mini-02","prompt":"整理客服反馈","parallel":true},
    {"agent":"main","pin":"mini-03","prompt":"汇总三项改进建议","approval":true}
  ]
}
```

读取流程详情的 group、steps、gates。step 和 jobId 代表当前关注的任务，判断并行进度需查看全部 steps。扩展流程的 elapsedMs 包括排队时间。管理员可见 costUsd，缺少单价或完整计费时为 null。等待审批的工作流使用 review 状态。核对 gates 内对应步骤的 waiting 状态、readyAt 与 revision。管理员调用 `POST /api/workflows/:id/decision` 并发送 `{"revision":"当前审批版本","decision":"inspect"}` 核对本组指令与来源数量。明确决定后发送相同 revision，decision 使用 approve 或 reject。收到 409 或断线时先重新读取详情，不可盲目重复提交。
