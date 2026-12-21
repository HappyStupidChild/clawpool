# 业务接入与多步工作流

| 需求 | 入口 | 数据去向 |
| --- | --- | --- |
| 多个智能体依次起草、复核和汇总 | 控制台「工作流」 | 控制端 SQLite |
| 指派 Paperclip 工单，按需回写结果 | [进程适配器](../integrations/paperclip.mjs) | 可选写入工单的 Markdown 文档 |
| 企业员工发送私聊指令 | [飞书或企业微信自建应用](../integrations/chat.mjs) | 任务状态回到原发送者，正文预览默认关闭 |
| 从外部任务队列派单 | [BullMQ 和 Temporal](../connectors/README.md) | 外部队列只回传任务 ID 和状态 |

## 限定每条入口可用的设备

企业消息、Paperclip 和外部队列使用独立的集成身份。为每个入口分别运行一次 `openssl rand -hex 32`，在控制端的私有配置 `ops/server.env` 设置 `INTEGRATIONS`，替换以下示意值，再重启控制端。集成 ID 关联已有任务的查询权限，切换业务方时使用新 ID。

```dotenv
INTEGRATIONS='[{"id":"feishu","token":"替换为单独的随机令牌","agent":"reviewer","nodes":["mini-01","mini-02"],"tag":"reports"},{"id":"wecom","token":"替换为另一个随机令牌","agent":"support","nodes":["mini-03"]},{"id":"paperclip","token":"替换为第三个独立令牌","agent":"reviewer","nodes":["mini-01","mini-02"]}]'
```

具名集成可选填 `pin` 固定到单台 Mac，必须包含在该入口的 `nodes` 内。控制端启动时会重新核对旧任务和集成授权。只更换令牌并保留 ID 与派单策略时，原有任务、幂等请求号和查询权限沿用。缩小设备名单后，仍可执行的旧任务只在原名单与当前名单的交集中派发。日后扩大名单不会让旧任务获得更多设备。

移除集成、名单没有交集、换目标 Agent、改标签或更换或取消固定节点后，尚未执行的旧排队任务直接取消，尝试过且仍在排队的旧任务转为待核查。运行中的操作可回传本次结果，失败或失联时不自动重派。被隔离的旧任务不能直接重试，重新加入同名入口也不会自动复活。关闭 `replay` 将同时限制原任务的重派。请先核实业务结果，再由有效入口按需创建新申请。管理员可在「审计记录」查询操作人 `system:integrations`。

每个桥接进程只接收自己的 `INTEGRATION_TOKEN`。先在 OpenClaw 中限制该 Agent 的工具、文件目录、外发和网络访问。所有共享一个集成身份的用户都能向同一组设备发指令。不同部门或信任级别请分开使用应用、凭据、工作空间与设备。集成令牌能读取该入口的所有任务，禁止交给员工或放入客户端。

示例使用同机 `POOL_URL=http://127.0.0.1:4310`。远程部署时改用受信任的内网 HTTPS 反向代理，仅向桥接主机开放 `/api/integration/jobs` 和按 ID 查询的子路径。执行机专用 9443 端口、公开 Worker 代理均不提供这些接口。

## 多步工作流

从「工作流 → 新建工作流」打开画布。桌面右侧、手机下方是同一份步骤表单。蓝色卡片指定智能体，紫色卡片按岗位分配。开始和结束标记不占步骤数。

- **调整布局**　拖动卡片改变位置，拖动空白处平移。用加减号缩放，「适配」显示全图，「自动布局」恢复排列。布局不会改变执行顺序。
- **插入步骤**　点连线的加号，或点「＋ 智能体」「＋ 岗位」在所选步骤后插入。点卡片定位对应指令，表单中的设备、标签、技能和独占桌面条件随步骤移动。
- **连线换序**　从蓝色输出圆点拖到目标卡片，把目标移到来源的下一步。也可用表单箭头调整。执行顺序以卡片上的编号为准。当前引擎只支持单链顺序执行，未提供条件分支、并行或回环。
- **预检和启动**　「表单」和「画布」共用当前草稿。逐步预检只提交派单条件，点「启动工作流」才会提交指令。关闭编辑器会丢弃未提交草稿。系统保存执行顺序和步骤轨迹，不保存临时排版坐标。

<table><tr>
  <td width="72%"><img src="images/flow-canvas.png" alt="桌面工作流画布，三个步骤依次传递文字"></td>
  <td width="28%"><img src="images/flow-canvas-mobile.png" alt="手机工作流画布与编辑面板"></td>
</tr></table>

管理员和运维员可以在控制台按顺序添加 2 至 12 步。手机从「更多 → 工作流」进入。流程名最多 64 字符。每一步可以指定具体智能体或按岗位分配，指令最多 2,000 字符，还可以限定设备、标签、技能和独占桌面。

**先用两台模拟 Mac 试一次**　运行 `node demo.mjs`，打开[演示工作流](http://127.0.0.1:4311/#workflows)并点「体验示例」。第一步在 `mini-03` 按 `brief` 岗位整理要点，第二步交给 `mini-02` 的 `writer` 写周报。点每一步的「预检本步派单」，检查可用设备和候选人。检查时只会向控制端发送该步的派单条件。草稿不会自动执行。点「启动工作流」，等第二步完成后打开「步骤轨迹」，核对每一步实际由谁处理，再点「查看任务」检查输入和输出是否衔接。

真实部署可采用下列三步。先核对每台接收设备及其智能体是否有权处理上一步产生的内容。预检只反映当前设备情况，不预留并发。

1. `writer` 从用户提供的销售数据中提取事实与关键指标。
2. `reviewer` 核对上一步的口径和计算，保留支撑数据。
3. `editor` 将核对后的结果整理为管理层简报。

中间步骤即使执行成功，如果返回文本带有完整性警告，工作流也会停止并记为失败。打开「当前任务」核对原结果和「操作日志」里的流程停止记录。系统既不重跑已完成的步骤，也不派发下一步。最后一步的警告可在结果中心查看。

每步仅自动附加**紧邻前一步**的文本结果，超过剩余的 16000 字符任务容量时附加截断提示。后续任务跨机器执行时不会自动复制工作区。流程保留每一步关联的任务 ID。列表和步骤轨迹只显示执行信息，点击「查看任务」核对完整输出。请把不受信任的输入交给低权限 Agent，不能仅靠提示词隔离权限。

控制端把创建任务、推进步骤和关联记录放在同一个 SQLite 事务中。正常重启后根据当前任务状态继续推进。使用离线灾备恢复时，未完成的流程取消，旧步骤禁止直接重试。调用方为同一发起人的同一次逻辑提交复用 `requestId`，相同参数会返回原流程 ID，更换步骤须使用新请求号。任务失联的「待核查」流程暂停，确认安全后可重试当前任务。明确失败的流程停止。取消会撤销尚未领取的当前任务，并停止创建后续步骤。已经在执行的操作仍可能产生效果。

### 追踪和交接

<table>
  <tr>
    <td width="68%"><img width="100%" src="images/flows.png" alt="工作流全库搜索和五类状态统计"></td>
    <td width="32%"><img width="100%" src="images/flows-mobile.png" alt="手机工作流步骤轨迹，逐步核对实际设备和智能体"></td>
  </tr>
</table>

- **按任务找流程**　从「任务详情 → 查看工作流」返回对应步骤轨迹。也可以用名称、发起人、流程 ID 或任一步任务 ID 搜索全部历史。点击「待核查」可找出停止推进的流程。状态计数按当前搜索词汇总。搜索不会检索指令或结果。
- **按步骤排查**　「步骤轨迹」显示每一步的派单目标、实际设备和智能体。岗位与实际智能体可能不同。「执行中」的流程有时正在等待某一步被领取，点「查看任务 → 派单诊断」检查原因。「待启动」表示还没有创建任务，「已跳过」表示流程停止后没有启动该步。每次领取的记录在任务的[执行轨迹](tracking.md)里。
- **向下一班交接**　提供流程 ID 或带 `#workflows/流程ID` 的内部管理地址。接班人用自己的账号登录。请勿附加登录令牌或把本机回环地址当作异地访问地址。接班人可点击「刷新轨迹」确认最新进度。
- **启动时断线**　控制台在当前页签按账号暂存一条待查请求号。恢复后点「查询回执」，也可用原账号在「凭请求号查回」中输入保存的号码。未查到时先核对账号并稍后重查。关闭页签前记下待查请求号。放弃核对不会取消已启动的流程，直接重建可能执行两次。
- **取消前核对**　点「取消工作流」先读取最新步骤，核对影响再勾选确认。若已被领取、完成或重试，旧确认会被拒绝。切到后台或超过 60 秒请重新核对。提交后断线时重查实际状态。停止后续步骤无法撤回正在进行的外部操作，原任务结果不明仍要核查。

[接口与请求示例](api.md#多步工作流) · [逐项验收](acceptance.md#验证多步工作流)

## Paperclip 结果文档

先按照 [工单接入手册](api.md) 配置 process 适配器。默认只返回进程输出。需要向工单回写时，在该适配器的环境变量中额外指定 `PAPERCLIP_WRITEBACK=document`。启用后需要 Paperclip 注入有效的 `PAPERCLIP_RUN_ID`，并授权读取工单、签出和创建文档。首次请在非敏感的测试工单上验证。

- 仅接收属于当前公司、分配给当前 Agent、状态为 `todo` 或 `in_progress` 的工单。写入模式会先签出工单，可能将其变为进行中。若他人已签出，桥接进程停止。
- 桥接进程在签出后和回写前再次核对工单身份、标题与描述。内容或归属变化会停止操作。结果按纯文本缩进，替换 @ 字符，写入 `clawpool-<摘要>` 文档。已有相同内容不会再次提交，不更新已有修订或自动关闭工单。
- 未启用回写时输出可能在 Paperclip 的进程日志中出现。启用后成功时只打印文档标识。回写使有权读取该工单的人员可以看到结果。若成功任务带有结果警告，适配器会停止正文输出与回写，请按原任务人工核查，勿自动重投。工单与文档服务并非同一个事务，出现超时或冲突请先人工核查。

协议参考 [Paperclip 工单 API](https://docs.paperclip.ing/reference/api/issues/) 与 [签出和运行 ID](https://docs.paperclip.ing/guides/projects-workflow/routines/)。

## 飞书与企业微信

两个桥接进程分别运行。每个进程使用一个企业自建应用、一个受限令牌、一份私有配置和一个独立的 SQLite 文件。两者均采用**加密回调**。只处理允许名单内的个人文本消息，指令格式为 `/claw 请总结以下材料……`。只有斜线命令后有空白和正文时才派单。群聊、其他消息和非授权人员不会获得回复。

### 1. 准备回调入口

企业应配置一个平台能访问的 HTTPS 域名，例如 `chat.example.com`。服务器需能访问企业平台的令牌和发送消息 API。主机时间应同步。反向代理必须保留原始请求体、签名请求头及查询串，不记录密钥、消息体或验证 URL 的查询内容。限制请求速率和来源，正文上限 128 KiB。

[原生 Caddy 示例](../integrations/Caddyfile.callbacks) 适用于与桥接进程同机运行的 Caddy。设置 `CHAT_DOMAIN` 为实际域名，由运维合并到现有 HTTPS 配置。只启用需要的路径。不要把管理台、指标或其他 API 映射到这个域名。

| 应用 | 外部回调地址 | 反向代理上游 |
| --- | --- | --- |
| 飞书自建应用 | `https://chat.example.com/callbacks/feishu` | `127.0.0.1:4322` |
| 企业微信自建应用 | `https://chat.example.com/callbacks/wecom` | `127.0.0.1:4323` |

在项目根目录为所用应用创建对应的私有配置文件，权限设为 600。下列命令便于第一次准备文件。

```sh
umask 077
touch integrations/feishu.env integrations/wecom.env
chmod 600 integrations/feishu.env integrations/wecom.env
```

### 2. 飞书

在飞书开发者后台创建企业自建应用并启用机器人。授予机器人接收用户单聊消息和以应用身份发消息的权限，设置可用范围。事件与回调中配置 Encrypt Key 和 Verification Token。填写 `integrations/feishu.env`，授权名单填写此应用下的用户 open_id。需预先取得企业 tenant_key。

```dotenv
CHAT_PLATFORM=feishu
CHAT_USERS=ou_first,ou_second
FEISHU_APP_ID=cli_replace
FEISHU_APP_SECRET=替换为应用密钥
FEISHU_TENANT_KEY=替换为企业标识
FEISHU_ENCRYPT_KEY=替换为加密密钥
FEISHU_VERIFY_TOKEN=替换为验证令牌
POOL_URL=http://127.0.0.1:4310
INTEGRATION_TOKEN=仅填写对应入口的令牌
CHAT_RETURN_TEXT=false
```

运行 `node --env-file=integrations/feishu.env integrations/chat.mjs`。选择推送事件至开发者服务器，填写回调地址并完成加密 URL 校验。订阅 `im.message.receive_v1`，使用 2.0 事件结构并发布应用。接收端核对原始报文签名、时间戳、验证令牌、应用及租户。URL 校验只返回 challenge，不创建任务。参见 [接收与解密事件](https://open.feishu.cn/document/server-docs/event-subscription-guide/event-subscription-configure-/encrypt-key-encryption-configuration-case)、[获取应用令牌](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/tenant_access_token) 和 [发送消息](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/create?lang=en-US)。

### 3. 企业微信

创建自建应用，为目标员工设置可见范围，并按企业微信后台要求配置可信出口 IP 和域名。使用应用的接收消息配置，准备 Token 与 43 位 EncodingAESKey。填写 `integrations/wecom.env`，允许名单使用内部成员 UserID。

```dotenv
CHAT_PLATFORM=wecom
CHAT_USERS=alice,bob
WECOM_CORP_ID=wwreplace
WECOM_AGENT_ID=1000002
WECOM_SECRET=替换为该应用Secret
WECOM_TOKEN=替换为接收消息Token
WECOM_AES_KEY=替换为43位EncodingAESKey
POOL_URL=http://127.0.0.1:4310
INTEGRATION_TOKEN=仅填写对应入口的令牌
CHAT_RETURN_TEXT=false
```

运行 `node --env-file=integrations/wecom.env integrations/chat.mjs`。在接收消息配置中填写 HTTPS 地址并保存，平台通过 GET 完成签名与加密 echostr 校验。POST 需要加密 XML，桥接进程核对签名、时间戳、解密后的 CorpID 和 AgentID。只支持自建应用的单层文本消息，不处理通讯录和第三方套件事件。参见 [接收消息](https://developer.work.weixin.qq.com/document/path/90930)、[腾讯回调解密示例](https://github.com/sbzhu/weworkapi_python/blob/master/callback/WXBizMsgCrypt.py) 和 [发送应用消息](https://developer.work.weixin.qq.com/document/path/90236)。

### 4. 试点验收与维护

- 使用授权的测试用户向应用私聊发送 `/claw 仅回复 OK，不调用工具`，在管理台确认只创建一个任务。正常情况下会先收到任务编号，再收到最终状态。使用非授权账号和普通聊天文本检查没有新任务。生产环境测试会调用真实模型并发送应用消息。
- 仅在确认数据允许返回企业消息平台时将 `CHAT_RETURN_TEXT` 设为 `true`。只有成功且无结果警告的任务返回最多 400 个 Unicode 字符的文本预览，部分标记会被替换。若有结果警告，只提示人工核查并附任务 ID。不发送文件。
- 每个应用只运行一个实例。默认数据库为 `data/feishu.db` 或 `data/wecom.db`，可通过 `CHAT_DB` 改成私有绝对路径。初次收到已授权指令时，先写入 SQLite 再响应回调。相同应用、发送人及消息 ID 复用同一个幂等键，即使控制端提交响应丢失也能查询到原任务。任务受理后移除队列中的提示词，回执完成后移除预览，保留去重标识和用户 ID。对数据库和备份实施磁盘加密与留存管理。
- 每个发送者同时最多积压 32 条指令。网关只接受前后五分钟内的签名时间。处理过程采用退避重试，单阶段最多 10 次尝试，约 24 小时后停止轮询。接收端使用飞书 uuid 或企业微信重复消息检查减轻重复发送。第三方接口超时后无法保证只送达一次。日志出现「请人工核查消息」时，按任务 ID 在调度器核实。不要直接换编号重发。
- 本地测试命令为 `node --test test/business*.test.mjs`。测试包含加解密、伪造事件、重复投递、进程重启、工单归属变更和多步推进。实际的企业应用权限、网络出口与第三方版本需在客户环境逐项验证。
