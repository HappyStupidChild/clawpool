# 让外部 Agent 和工作流调用 Mac

使用[API 管理](api-center.md)按应用生成调用配置、请求示例及能力专用 OpenAPI 文件。使用表单时还需要获取字段和当前版本。下面的简例使用纯文本。

外部平台只需知道**应用入口、应用令牌、能力 ID**。例如，将 `brief` 发布为「把经批准的资料整理成简报」，管理员决定允许使用的 Mac、OpenClaw 智能体或角色、技能和审批规则。外部平台只提交 `brief` 与正文，底层更换机器不必更改调用方。

| 调用方 | 建议路径 | 随仓库提供 |
| --- | --- | --- |
| 另一套 OpenClaw | 工作区 Skill 和官方 MCP 客户端 | [用户主动调用](#用另一套-openclaw-调用) |
| 支持 MCP 的 Agent 客户端 | MCP 远程入口或本机 stdio | [MCP 接入手册](mcp.md) |
| 扣子 / Coze、支持 OpenAPI 的平台 | 导入 OpenAPI 3.0.3 | [接口文件](../integrations/openapi.json) |
| Dify、自建编排平台 | HTTP Request，配合结构化输入和结果检查 | [提交转换](../integrations/examples/dify_submit.py) · [结果转换](../integrations/examples/dify_result.py) |
| n8n | 导入工作流，绑定 HTTP 凭据 | [手动触发工作流](../integrations/examples/n8n.json) |
| LangChain / LangGraph、内部服务 | 在业务后端绑定工具 | [Python 客户端](../integrations/examples/clawpool.py) · [工具封装](../integrations/examples/langchain_tools.py) |

## 第一次接入

1. 在控制台确认至少一台 Mac 在线、Gateway 正常、目标 Agent 已获本机和中央授权。先在本机做无副作用的试单，再给外部应用开权限。可以在本机演示环境用模拟节点走完整个流程。
2. 管理员进入「应用接入」，为每个外部系统和信任范围单独创建应用，例如 `sales-dify`。设置有效期、每日提交上限、未完成任务上限。初次联调可先限制在一台测试 Mac、一个专用 Agent、一项能力，例如 `brief`。保持逐次审批开启。
3. 将只显示一次的专属令牌存入调用平台的凭据库。**禁止填写管理员令牌、Worker 令牌、Mac 密码或 FileVault 恢复密钥。** 不要把令牌写入模型上下文、工作流正文、请求地址、导出的配置或仓库。应用之间隔离，同一应用的令牌持有人有权读取该应用的任务。多部门共享平台时在后端校验每个用户与工单的归属，分开凭据。
4. 确定由外部平台的服务端能访问的地址，例如 `https://apps.example.com`。控制端 `APP_URL` 指向受信任的应用入口，需另行配置 HTTPS 监听或网关和证书。只向外部开放应用 API 和按需启用的 MCP，避免暴露登录页、管理 API 和 Worker 注册入口。来自云端的应用通常无法访问内网地址，优先使用受控网关或在内网自托管调用方。容器中的 `127.0.0.1` 指向容器自身。不要关闭 TLS 或平台的内网访问保护。
5. 到「应用接入 → 应用详情 → 接入示例」复制绑定入口，例如 `https://apps.example.com/api/v1/apps/sales-dify`。每个连接固定使用独立的应用 ID。先从调用平台[读取能力与额度](#读取能力与额度)。应用允许新单、目标设备可接单且两项额度都有余量时，按[应用试单步骤](apps.md#第四步--跑通一笔试单)发送一笔无副作用的任务。到「应用接入」检查发起方和正文，批准后按任务 ID 查结果。演示环境只会返回模拟结果，现场设备需另行验收。

### 能力边界

| 需求 | 应由管理员预先准备 |
| --- | --- |
| 多台 Mac 上分摊简报 | 在候选设备配置同一角色，如 `writer`，将能力绑定到该角色和设备清单 |
| 仅允许特定 Mac 上的浏览器操作 | 将能力固定到已登录业务系统的指定 Mac 和专用 Agent，限制浏览器配置、域名、账号和操作范围 |
| 执行本地文件转换 | 在受控工作区提前部署并验证相关技能，传入批准的资料编号或文本。接口不传输文件，外部系统路径不会在 Mac 上自动生效 |
| 需要操作 macOS 图形界面 | 选择独占桌面和逐次审批，确认用户已登录且本机已授权必需的系统权限。其他程序和人工远程控制仍可能争用桌面 |

能力描述和技能匹配用于路由。**真正能访问哪些工具、账号和目录由 Mac 上的 OpenClaw、操作系统和沙箱共同决定。** 不应将具有任意命令执行、全盘读写、发信或付款能力的通用智能体直接提供给外部系统。以下五个接口均不提供任意 Shell、远程桌面、电源管理或密码读取。它们接收任务文本，成功时返回文本。把模型输出作为未经信任的数据，禁止直接执行其中的命令或据此扩大权限。

## 读取能力与额度

rc.68 的接入示例会核对能力清单顶层的 `submissionsPaused`。为 `true` 时停止提交新业务，仍可核对原回执。旧版没有此字段时沿用原逻辑，字段存在但类型不对时先核查响应。管理员可先在「应用接入」暂停新单，让调用方完成清单核对，再决定何时恢复。更换旧流程时请同时更新调用平台中已复制的代码或已导入的流程。

使用 RC51 及以上版本。通过 HTTP `GET /api/v1/apps/sales-dify/capabilities`、OpenAPI `listCapabilities` 或 MCP `clawpool_capabilities` 读取同一份能力清单。MCP 调用成功时可取 `structuredContent`。下面的示例中设备有空位，但应用的一个未完成名额已被占用，**请暂停新提交**。

```json
{
  "appId": "sales-dify",
  "demo": false,
  "expiresAt": 1798934400000,
  "capabilities": [
    {"id": "brief", "description": "门店简报", "availability": "ready", "approval": true, "desktop": false, "timeoutSec": 300}
  ],
  "limits": {"dailyLimit": 5, "maxActive": 1, "today": 1, "active": 1},
  "quota": {
    "checkedAt": 1798761600000,
    "dailyResetAt": 1798848000000,
    "dailyRemaining": 4,
    "activeRemaining": 0,
    "blockers": ["active"]
  }
}
```

1. 核对 `demo`、令牌到期时间 `expiresAt` 和目标能力 ID。`availability` 只反映该能力的设备状态。选中能力为 `ready` 时继续检查应用额度。`busy` 或 `unavailable` 时先等待或联系管理员。`approval` 表示需要逐次审批，`desktop` 表示需要独占桌面。
2. 所有能力共享应用顶层的 `limits` 和 `quota`。今日剩余 `dailyRemaining = max(0, dailyLimit - today)`。未完成名额 `activeRemaining = max(0, maxActive - active)`。待审批、排队和执行中的任务均占用名额。`blockers` 仅列出余量为零的项目，两项同时用完时为 `["daily","active"]`，都有余量时为 `[]`。
3. `checkedAt` 是控制端检查时刻，`dailyResetAt` 是下一个 UTC 零点。时间均为 Unix 毫秒。每日重置只恢复当日额度，跨日未完成的任务仍占名额。旧控制端清单若仅缺 `quota`，示例按 `limits` 计算余量，省略检查和重置时间。必填信息缺失、能力重复或额度矛盾时停止自动提交。
4. 应用允许新单、两项余量均为正且目标可用时，才让自动化提交新任务。查询不会预留名额，其他请求可能先用完额度。请以提交响应为准。响应丢失时，使用原应用的有效令牌直接[核对原号回执](apps.md#批量核对回执)，无需等额度恢复或设备空闲。

已有工作流请更新示例。n8n 和 Dify 的提交分支只用于新业务。Node 和 Python 客户端提供只读 `capacity` 方法，在调用方根据能力清单计算 `ready`，无需额外的 HTTP 路由或 MCP 工具。手动 `submit` 仍直接调用任务接口，服务端按原号和原内容识别重复请求。

## HTTP 契约

下表列出兼容入口。新连接请把所有 HTTP 路径的 `/api/v1` 一并替换成 `/api/v1/apps/sales-dify`，并把 `sales-dify` 换成管理员指定的 ID。每次检查清单都要比对响应的 `appId`。若缺失、不匹配、认证失败或绑定接口不存在，停止联调，核对应用、控制端版本和反代。不要退回通用地址重发。

所有调用通过后端发起。使用 `Authorization: Bearer <应用令牌>`。提交采用 `Content-Type: application/json`。不要添加 URL 查询参数。每次提交只允许下列三个字符串字段。

```json
{
  "capability": "brief",
  "requestId": "sales-20261219-001",
  "prompt": "仅回复「应用联调成功」，不调用工具，不访问外部系统。"
}
```

| 方法与路径 | 行为 |
| --- | --- |
| `GET /api/v1/capabilities` | 本应用获准调用的能力、新单开关、可用性、审批要求、额度、到期时间与演示标记 |
| `POST /api/v1/jobs` | 首次受理 HTTP 201，完全相同的重复请求 HTTP 200 并带 `duplicate: true`。从返回 JSON 保存 `id` |
| `POST /api/v1/receipts` | 发送 `{"requestIds":["sales-20261219-001"]}`。按输入顺序核对 1 至 50 个原请求号，先检查 `found` 和 `needsReview`，再取 `id`。RC48 可加 `"includeOutputWarnings":true` [检查成功回执](apps.md#批量检查交付结果) |
| `GET /api/v1/jobs/{id}` | 读取本应用任务的 `status`、`reason`、`output` 和可能存在的 `outputWarning`。时间戳为 Unix 毫秒 |
| `POST /api/v1/jobs/{id}/cancel` | 用户确认后传空对象 `{}`，只取消待审或排队任务，不强制中断运行中的工作 |

能力 ID 和业务请求号均以英文字母或数字开头，允许字母、数字、短横线与下划线，最多 64 个字符。正文 1 至 16000 个 UTF-16 码元。让可信业务系统在提交前生成并保存稳定的 `requestId`。网络超时、响应丢失或进程重启后先[按原号核对回执](apps.md#批量核对回执)。未查到或需核实的请求要停下并交给业务人员。确认有必要重试时，沿用原能力、原请求号和完全相同的正文，包括空格和换行。

| 状态 | 建议动作 |
| --- | --- |
| `pending` | 等待管理员审批，保留任务 ID。超出待审期限会自动取消 |
| `queued`、`running` | 建议每 3 秒或更慢查询一次，限制查询次数。达到调用平台时限后返回任务 ID，之后继续查原任务 |
| `succeeded` | 检查 `outputWarning` 和正文，只有无警告的非空文本才可进入下一步。涉及业务写入时，另核对业务系统回执 |
| `failed`、`cancelled` | 记录原因并结束本次流程，有必要时由业务方核查后另行申请 |
| `review` | 执行结果不确定。立即停止重发，核实实际业务系统和设备日志 |

**任务执行成功后也要检查结果是否完整。** 新版控制端仅在成功任务存在结果警告时返回 `outputWarning`。`truncated` 表示文本被截断，`omitted` 表示附件未传输，`invalid` 表示无效字符已替换，`empty` 表示没有有效正文。任何警告、空白结果或格式异常都应停止自动处理，保留原任务 ID 交给业务人员核查。不要自动重投。重复提交时返回的原任务也适用。

兼容旧版本时还要检查正文末尾的换行和标记 `[结果过长，已截断]`、`[仅返回文本，附件未传输]` 或 `[文本含无效字符，已替换]`。下方 n8n、Dify 和 LangChain 示例会拦截这些结果，返回本地分支 `result_review`，不向后续步骤传递残缺正文。查询控制端时仍会看到原始状态 `succeeded`。在旧平台中重新导入示例或更新原节点后再启用自动处理。

HTTP 400 检查字段与格式，401 检查凭据是否过期、撤销或轮换，403 检查能力和来源，404 检查路径和任务归属，409 检查请求号冲突或任务状态，423 表示已暂停新单，429 核查频率、未完成任务数或每日额度。每日额度按 UTC 零点重置。应用轮换后使用新令牌访问原应用，撤销或过期会取消待审批和排队任务。运行中的任务可能已经产生业务影响。

## 用另一套 OpenClaw 调用

例如，销售团队已有一套 OpenClaw，希望查询公司的 Mac 能力。保留现有 Gateway，按 [OpenClaw MCP 指南](https://docs.openclaw.ai/tools/mcp) 连接 ClawPool 的 `/api/v1/apps/sales-dify/mcp`。以下示例只须在调用方准备，控制端和执行机无需重复安装。

1. 管理员为调用方单独建立一个 ClawPool 应用。仅授权独立执行端，所有能力开启逐次审批。**不要让执行端回连本应用**。调用方不应同时属于可以接这类任务的节点、角色或工作区。只在可信用户会话中使用，禁用机器人互相转发和自动触发。
2. 查看 [MCP 配置片段](../integrations/examples/openclaw/mcp.example.json)，将示例域名换成审核过的应用入口域名，并将路径中的 `your-app` 改为精确应用 ID，仅合并 `mcp.servers.clawpool` 到调用方受保护的配置，保留已有配置。按 [MCP 传输与认证](https://docs.openclaw.ai/cli/mcp/transports) 使用 Streamable HTTP 和 `Bearer ${CLAWPOOL_APP_TOKEN}` 环境引用。变量由管理员的秘密管理工具提供给隔离的 Gateway 进程。不要把实际值写入配置、工作区、启动参数或模型上下文。不要为此服务启用 OAuth。
3. 调用 Agent 只能使用授权的 MCP 工具，不能读取 Gateway 进程环境、密钥文件或配置，禁止任意命令、凭据读取和其他外发工具。若环境隔离无法保证，先停用连接。按 [OpenClaw 工作区技能说明](https://docs.openclaw.ai/tools/skills) 手动将 [clawpool 目录](../integrations/examples/openclaw/clawpool) 放在调用方独立工作区的 `skills/` 下，最终路径为 `<workspace>/skills/clawpool/SKILL.md`。只复制该目录，文件不含凭据或可执行脚本。使用技能许可清单时仅向指定调用方开放。
4. 在新会话的技能选择器中主动选择 `clawpool`，先试「只列出我可用的 Mac 能力」。示例默认仅向调用方展示 `clawpool_capabilities`、`clawpool_receipts` 和 `clawpool_get`。确需派单时由管理员在 `toolFilter.include` 中手动追加 `clawpool_submit`，使用稳定的业务请求号并在 ClawPool 单独审批。若目标客户端版本缺少受控 MCP 支持，请勿尝试通过模型执行 shell 命令替代。

[工作区 Skill](../integrations/examples/openclaw/clawpool/SKILL.md) 要求用户主动确认完整正文和稳定业务请求号。申请时再查 `clawpool_capabilities`，确认目标为 `ready`、`approval` 为 `true` 且两项额度均有余量。遇到超时，请用户单独发起 `clawpool_receipts` 原号查询，找到任务 ID 后再用 `clawpool_get` 查进度。

Skill 提供操作指引，`toolFilter` 约束该客户端的工具可见性。应用令牌本身仍具有所授权能力的提交权限。管理员必须用独立账号和应用范围隔离调用端与执行端，避免任务循环。回环测试仅检查示例配置、MCP 服务发现和权限流程，未修改或连接现有 OpenClaw。

## n8n

1. 下载 [n8n.json](../integrations/examples/n8n.json)，按 [n8n 导入说明](https://docs.n8n.io/workflows/export-import/)导入 JSON。模板默认停用，只允许手动触发。需要支持示例节点版本的 n8n，尤其是 HTTP Request 4.4。
2. 在「应用绑定」Code 节点第一行将 `https://apps.example.invalid/api/v1/apps/your-app` 换成实际 HTTPS 绑定前缀，末尾不加斜杠。保留三个 HTTP Request 节点的 URL 表达式。应用 ID 和地址只能由管理员配置。创建一个 [Header Auth 凭据](https://docs.n8n.io/integrations/builtin/credentials/httprequest/)，名称填 `Authorization`，值填 `Bearer`、一个空格和令牌，三个节点共用此凭据。确认禁用重定向和自动重试。
3. 对于纯文本，在「业务输入」核对 `capability`、`requestId` 和 `prompt`。默认仅处理一笔记录。生产使用时将请求号绑定到业务事件 ID，勿使用每次重试都会变化的执行编号。输入由可信节点构造，不把整个外部请求直接转交给 HTTP 节点。
4. 手动运行，观察「发现授权能力 → 检查额度和目标 → 目标可接单」。清单缺少正确的 `appId`、能力未授权、已暂停新单、设备未就绪、额度已满或清单异常时，流程走到「未提交，检查能力清单」，查看 `route: stop` 和 `reason`。仅在 `route` 为 `submit` 且 `availability` 为 `ready` 时，才把原始业务输入交给「提交一次」。旧模板请重新导入并重新绑定凭据。
5. 已受理任务若需要审批会直接返回 ID。排队或执行中的任务经 [Wait 节点](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.wait/)间隔 3 秒查询，最多 20 次。到达上限保留原任务快照，流程结束后仍须检查任务状态。
6. 从「返回状态和任务 ID」Code 节点接出后续流程。它先核对原任务、业务号和能力，再拦截结果警告。仅 `succeeded` 进入正常处理，`result_review` 交人工核查。不要直接从 HTTP 节点取正文。审批较久时用另一条计划流程和业务数据库中的任务 ID 继续查询。提交响应丢失时另用 `POST /api/v1/receipts` 核对原号，勿重跑整条流程。发布前检查执行日志保留策略，不要分享含真实凭据的工作流导出物。

## Dify

下列示例使用文本。表单请按[业务字段映射](api-center.md#各平台怎么填)提供 `form_version` 和 `input_json`，并置空 `prompt`。

使用 [HTTP Request 节点](https://docs.dify.ai/en/cloud/use-dify/nodes/http-request)执行网络请求，在 Bearer 认证项引用 Secret 类型变量。若选择 Bearer 类型，只传令牌本体。只把业务数据传给 [Code 节点](https://docs.dify.ai/en/cloud/use-dify/nodes/code)。下列两个 Python 转换器都只使用标准库，输入输出字段均设为 String。

1. 固定应用前缀，例如 `/api/v1/apps/sales-dify`。查询、提交、取回和回执使用同一前缀。HTTP GET `/api/v1/apps/sales-dify/capabilities`，确认响应为 200。将完整响应体字符串映射为 `catalog`，保留顶层字段。从可信工作流配置取得 `capability` 和 `request_id`，将用户文本映射为 `prompt`。
2. 将 [dify_submit.py](../integrations/examples/dify_submit.py) 复制到 Code 节点。第五个字符串输入 `expected_app_id` 设为固定的 `sales-dify` 或你的实际应用 ID。缺失或不匹配的清单会停止提交。声明输出 `route`、`reason`、`body`。用条件分支仅允许 `route` 等于 `submit` 时继续。设备未就绪、额度用完或清单异常时返回 `route: stop` 和空 `body`，向业务方展示 `reason` 并结束。输入格式错误导致节点异常时也应停止。
3. HTTP POST 提交任务。将上一步 `body` 作为完整的原始请求体，并设置 JSON 内容类型。不要再次用引号包裹，也不要直接在 JSON 字面量里拼接用户文本。检查 200 或 201。
4. 将 [dify_result.py](../integrations/examples/dify_result.py) 复制到第二个 Code 节点。输入 `response` 绑定提交或查询响应体，同时提供原始 `capability`、`request_id`。声明输出 `job_id`、`status`、`reason` 和 `output`。
5. 在第二个 Code 节点后按 `status` 分支。`result_review` 只展示任务 ID 和 `reason`，`succeeded` 才可读取 `output`。记录任务 ID 与业务请求号的对应关系。异步轮询可由业务后台进行，也可另建查询工作流，用管理员配置的固定域名及原 UUID 请求 GET 详情。仅处理本业务授权的任务。不要在沙箱中保存令牌或使用无限循环等待。

请用[上方能力清单样例](#读取能力与额度)单独测试第一个 Code 节点，确认即使设备为 `ready`，名额用完时也不会触发 POST。若实际提交后未收到响应，另用 HTTP Request 调用 `POST /api/v1/apps/sales-dify/receipts` 查询原号，不把查询接回提交节点。

## 扣子 / Coze 和 OpenAPI

1. 在已配置 `APP_URL` 的控制端从 `/api/v1/apps/sales-dify/openapi.json` 取得绑定接口文件，将 `sales-dify` 换成你的应用 ID。仓库的 [OpenAPI 文件](../integrations/openapi.json) 使用通用入口。检查 `servers[0].url`，将全部示例域名替换为企业应用入口。不要包含令牌、路径前缀或内网设备 IP。
2. 支持该功能的版本可按 [Coze 官方插件导入指南](https://www.coze.com/open/docs/guides/plugin_import) 导入 JSON。该指南要求使用域名。服务鉴权选择令牌方式，确认最终只发送一个 Bearer 前缀。不同区域和产品版本的编辑器可能不同，无法导入时使用同一份 HTTP 契约配置可用的服务端工具。
3. 仅选所需工具。先用 `listCapabilities` [核对设备与应用额度](#读取能力与额度)，再给 `submitJob` 绑定稳定的业务请求号。用 `lookupReceipts` 核对原始请求号，用 `getJob` 按返回的任务 UUID 查询。若不允许外部撤回，请勿将 `cancelJob` 配置为模型可用工具，同时在企业访问网关限制该路由。启用前核查导入结果、域名和插件的访问范围，避免将组织凭据用于公开插件。

## Python、LangChain 与 LangGraph

在可信后端使用 Python 3.9+。使用 `Client.from_env()` 时注入 `CLAWPOOL_EXPECT_APP_ID`，直接构造客户端时使用 `Client(url, token, expected_app_id="sales-dify")`。先由秘密管理工具向进程注入 `CLAWPOOL_APP_TOKEN`，将 `CLAWPOOL_URL` 设为管理员核对的 HTTPS 根地址。内网证书需预先验证 CA 并加入信任链。仅本机开发可用回环 HTTP。示例从标准输入读取正文，避免把敏感内容写入命令行。

```sh
cd integrations/examples
export CLAWPOOL_EXPECT_APP_ID=sales-dify
python3 clawpool.py capabilities --app-id sales-dify
python3 clawpool.py capacity --capability brief
```

`capacity` 只读。退出码 0 表示取得检查结果，**请读取 JSON 的布尔值 `ready`**。为 `false` 时展示 `reason` 并停止新提交。目标未授权、响应异常或额度不一致时退出 1。脚本也可直接使用 [Python 客户端](../integrations/examples/clawpool.py)。

```python
from clawpool import Client

check = Client.from_env().capacity("brief")
if not check["ready"]:
    raise SystemExit(check["reason"])
```

确认环境、审批方式和业务授权正确后，保存本次业务请求号与完整正文。以下试单只运行一次，`printf '%s'` 不追加换行。

```sh
printf '%s' '仅回复「应用联调成功」，不调用工具，不访问外部系统。' | python3 clawpool.py submit --capability brief --request-id py-pilot-001
```

若响应丢失，跳过 `capacity` 和 `submit`，直接查原号。即使最后一个未完成名额被这次试单占用，也可以查询。

```sh
python3 clawpool.py receipts --request-id py-pilot-001
```

确认 `found` 为真且 `needsReview` 为假后，取回执中的 `id`。已保存提交响应的用户可直接用其中的 `id`。

```sh
JOB_ID="替换为本次任务 UUID"
python3 clawpool.py wait --id "$JOB_ID" --seconds 60
python3 clawpool.py get --id "$JOB_ID"
python3 clawpool.py result --id "$JOB_ID"
```

`result` 只查询一次，任务成功且文本非空、无警告时向标准输出写入 UTF-8 原文，不追加换行或创建文件。其他情况标准输出为空，提示写入标准错误。请先检查退出码，禁止把正文交给命令解释器。

Python CLI 调用成功返回 0，调用失败返回 1，任务失败、已取消或执行结果不确定返回 2，`wait` 或 `result` 查询时仍未完成返回 3，成功但有结果警告返回 4。`get`、`wait` 和重复提交的 JSON 仍保留警告供核查。撤回待审批或排队任务可使用 `python3 clawpool.py cancel --id "$JOB_ID"`，主动撤回成功返回 0。每次查询只读，不会自动重提。

已有 [LangChain Tools](https://docs.langchain.com/oss/python/langchain/tools) 环境的服务可复用 [langchain_tools.py](../integrations/examples/langchain_tools.py)。将该文件和 `clawpool.py` 放在同一模块搜索路径，每笔业务独立创建工具组。给模型的输入仅有任务正文或当前业务的任务 ID，固定的能力和请求号由可信后端传入。

```python
from langchain_tools import bind_tools

tools = bind_tools(
    capability="brief", request_id="sales-20261219-001",
    include_capacity=True, include_receipt=True,
)
# 把 tools 传给现有 Agent，也可以包装成 LangGraph 的工具节点。
from langgraph.prebuilt import ToolNode
mac_tools = ToolNode(tools)
```

默认工具为 `submit_mac_task(prompt)` 和 `get_mac_task(job_id)`。上面两个可选开关分别添加 `check_mac_capacity()` 和 `check_mac_receipt()`。前者检查绑定能力，后者只查绑定业务的原号。两者都不需要模型传入参数。添加工具不会自动限制提交，请在可信后端用 `ready` 判断新业务是否继续。恢复旧请求时只走回执或原任务查询分支。

Python 客户端批量查询用 `Client.from_env().receipts(["pilot-001","pilot-002"], include_output_warnings=True)`，读取返回的 `items` 数组。原请求号需区分大小写，不得重复或含令牌特征。

在 [LangGraph 工作流](https://docs.langchain.com/oss/python/langgraph/workflows-agents) 中将工单 ID 和任务 ID 保存到持久化状态。恢复执行时用同一业务 ID 重新绑定工具。调用前由业务服务审核授权，查询和提交使用不同步骤，尤其不要把自动重试策略套在有副作用的业务动作上。

## 离线验收

接入包用户可用上方样例检查工作流，或按[应用试单步骤](apps.md#第四步--跑通一笔试单)连接本机演示控制端。建议先把未完成任务上限设为 1。让第一次试单停在审批中，核对第二笔新业务被拦下，第一笔仍可用原号查到。撤回首单后，未完成名额恢复，当日用量保持不变。

自动化测试需要完整源码和 Python 3.9+，在仓库根目录执行 `node --test test/platforms.test.mjs test/agent-client.test.mjs`。测试使用模拟输入运行 n8n 节点、Dify 转换器与 LangChain 工具，检查新旧清单、额度、异常响应和结果警告，并用本机回环接口验证客户端。测试未连接厂商生产平台。正式投产前还应在目标平台验证凭据注入、证书、审批等待、超时、断连查回执、任务归属、警告拦截以及撤销后的行为。
