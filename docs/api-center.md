# 应用接入中心 2.0

管理员在「应用中心 → API 管理」为外部平台准备接口。先在[应用接入](apps.md)创建应用，分配调用能力、额度和有效期，再选中具体应用和能力。不同应用可以使用同名能力，交付时务必核对两项 ID。

[电脑界面](images/api-center.png) · [手机界面](images/api-center-mobile.png) · [表单编辑](images/api-center-form.png) · [手机表单](images/api-center-form-mobile.png)

## 先选调用位置

选择实际发出 HTTP 请求的进程所在位置。调度主机上的进程可使用已开放的回环入口。独立 Docker 容器里的 `127.0.0.1` 指向容器自己。内网、专网和云端应分别确认路由、受信任的 HTTPS 证书及[应用专用入口](access.md)。云平台需要能到达的地址，不能直接使用办公室私网 IP。不要把 Worker 入口或管理控制台对外开放给调用方。

页面检查入口配置、应用有效期和授权状态。即使检查通过，也要在调用方单独验证网络、证书和凭据。平台选择会改变交付示例，不会在第三方服务中创建工作流或绑定账号。

1. 先看「平台接入」。下载对应的配置、请求示例或 OpenAPI。交付文件含业务字段、应用标识及地址，应限团队内部使用。
2. 另将应用凭据存进调用方的凭据管理器。示例中的占位符必须替换。切勿把真实令牌写进表单、工作流导出文件、聊天或版本库。
3. 从 `GET /api/v1/apps/{appId}/capabilities` 获取授权能力和当前输入规则。核对应用 ID、能力、额度及是否允许新单。能力专用 OpenAPI 只缩小显示范围，令牌仍拥有应用实际获授的权限。需隔离时请分别签发应用。
4. 对新业务生成唯一且稳定的 `requestId`。记录请求号和回执，遇到超时先查询[应用工单和回执](api.md)，相同业务不要随意换号重发。提交成功表示已受理，执行仍受额度、审批和资源限制。

## 从文本迁移到业务表单

默认使用「仅文本」。先在「业务表单」选择「表单和文本」，从销售周报、合同审阅或市场调研模板开始，改好任务说明和字段，再核对发布。通知调用方切换后，才考虑发布「仅表单」。切换模式也会增加版本号，调用方要重新获取清单。

假设应用 `sales-hub` 的能力 `weekly` 已按销售周报模板发布第 1 版。向 `POST /api/v1/apps/sales-hub/jobs` 提交以下 JSON。示例仅供核对格式，实际字段和版本以绑定清单为准。

```json
{
  "capability": "weekly",
  "requestId": "sales-2026-w51-east",
  "formVersion": 1,
  "input": {
    "week": "2026 年第 51 周",
    "notes": "华东区新增两家客户，一份合同待复核。",
    "format": "管理摘要"
  }
}
```

只传四个顶层字段。`formVersion` 是整数，`input` 的键使用字段 ID。不要同时传 `prompt`。文本请求仍使用 `capability`、`requestId` 和 `prompt`。通用 `/api/v1/jobs` 仅支持文本。仅表单模式会阻止所有文本新单。

每个表单可定义 1 至 12 个字段，至少一个必填。字段 ID 以英文字母开头，后续使用字母、数字或下划线，最多 32 位，忽略大小写判重，避开令牌、密码等保留名。标签最长 48 个 UTF-16 码元。

| 类型 | 定义和输入要求 |
| --- | --- |
| 文本 `text` | `maxLength` 设为 1 至 8000，填写非空文本 |
| 整数 `integer` | `min` 和 `max` 均在正负十亿以内，传 JSON 整数 |
| 下拉选择 `choice` | `options` 提供 1 至 16 个不同选项，每项最多 48 个 UTF-16 码元，按原文传值 |
| 是 / 否 `boolean` | 传 `true` 或 `false`，不加引号 |

管理员接口的 `definition` 使用 `mode`（`optional` 或 `required`）、`instruction` 和 `fields`。字段共用 `id`、`label`、`required`、`type`，另加表格内对应属性。仅文本使用 `{"mode":"text"}`。任务说明最长 2000 个 UTF-16 码元，整个定义最多 12000 字节。调度端把校验后的值按字段顺序编成 JSON，附在说明后，合计最多 16000 个 UTF-16 码元。能力清单不分发管理员的任务说明，执行任务仍会接收说明和业务数据。敏感词检测无法识别所有秘密。请限制目标工具权限，保留高风险操作的审批。

## 各平台怎么填

在 [ClawPool-Apps.zip](https://github.com/HappyStupidChild/clawpool/releases/download/v1.0.0-rc.104/ClawPool-Apps.zip) 中查找 `integrations/`。完整接入步骤见[平台指南](platforms.md)和 [MCP 配置](mcp.md)。

| 调用方 | 表单接入方式 |
| --- | --- |
| Dify | 在 `examples/dify_submit.py` 中传入清单字符串 `catalog`、`expected_app_id`、`capability` 和 `request_id`。`prompt` 留空，`form_version` 填版本字符串，`input_json` 只填字段对象的 JSON 字符串。仅在 `route` 为 `submit` 时把 `body` 作为原始 JSON 发到绑定入口 |
| n8n | 按 `examples/n8n.json` 设置应用专用地址和独立凭据。在业务输入中将 `prompt` 换成数字 `formVersion` 和对象 `input`，保留能力和业务请求号 |
| 扣子 / Coze、HTTP / OpenAPI | 按能力导入 OpenAPI，核对插件对请求体的支持。若不支持表单结构，用 HTTP 节点按上例传递 JSON |
| OpenClaw、远程 MCP | 先查看应用绑定的工具清单。OpenClaw 示例默认只读，提交表单需要管理员显式允许 `clawpool_submit_form` |
| 本机 MCP 适配器 | 配置 `CLAWPOOL_EXPECT_APP_ID` 绑定应用，使用新版 `integrations/mcp.mjs`，将上述四项作为工具参数 |
| Node.js、Python | Node 客户端调用 `submitForm(body)`。Python 用 `Client.from_env().submit_form(capability, request_id, form_version, fields)`。两者都要绑定预期应用 ID |
| LangChain / LangGraph | `examples/langchain_tools.py` 的 `bind_tools` 指定固定能力、请求号和 `form_version`。每个新业务单独生成请求号 |
| 命令行 | 在接入包根目录执行 `node integrations/agent-cli.mjs submit-form --app-id sales-hub < request.json` 会提交真实业务。先核对文件和凭据 |

## 版本变化与失败处理

- `form` 缺失时使用文本。`form.mode` 为 `optional` 时兼容文本和表单，`required` 时只能使用表单。提交前读取当前 `form.version` 和 `form.fields`。
- 授权变更（包括修改授权额度）会使旧表单进入 `stale` 状态。此时暂停表单提交，管理员核对目标和说明后重新发布。仅表单模式仍阻止文本新单。轮换凭据后需替换调用方令牌。
- 提示版本冲突时先查询原请求是否已受理。已受理的同号同内容请求可取回原回执。不同内容不能复用同一已受理请求号。未受理时重新读取清单、核对字段和版本后再决定是否提交。
- 「版本记录」显示最近 20 次发布，可复制旧内容到草稿并重新发布。历史工单保持原内容。复制应用不复制表单，请重新审核后再开启新单。
- 发布管理接口和并发保护见 [API 文档](api.md#管理业务表单)。本版应用接入只做源码静态核查和样例截图，未用真实业务或第三方账号联调。
