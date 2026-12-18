# 任务接口与 Paperclip 桥接

[管理操作、角色和数据范围](operations.md) · [多入口调度与工单回写](business.md)

所有写入使用 JSON 请求体。控制端认证头为 `Authorization: Bearer <token>`。远程访问使用内网 HTTPS。管理令牌可读取所有任务和结果，仅在可信操作端使用。下表中的 ID 均为接口返回的标识。

| 方法与路径 | 权限 | 用途 |
| --- | --- | --- |
| GET /healthz | 无 | 进程在线检查 |
| GET /api/state | 已登录用户，各角色内容不同 | 节点、任务统计、最近的任务与事件 |
| POST /api/nodes/:id/settings | 管理员 | 设备名、部门、分组、Agent 限定和自动降载 |
| POST /api/nodes/:id/remote 或 connect | 管理员 | 绑定或解绑 RustDesk ID，记录原因并返回连接入口 |
| POST /api/policies | 管理员 | 配置全局或分组的调度约束 |
| POST /api/commands | 管理员、运维员 | 提交受控运维申请，参数为 nodes、kind 和 args |
| POST /api/commands/:id/approve、reject、resolve | 管理员 | 批准、拒绝、核查结果后结案 |
| POST /api/commands/:id/cancel | 管理员或提交者 | 撤销未执行的操作 |
| POST /api/users、/api/users/:id/revoke | 管理员 | 发放个人身份、撤销授权 |
| POST /api/workflows、/api/workflows/:id/cancel | 管理员、运维员 | 创建和取消工作流 |
| GET /api/knowledge?q=关键词 | 有资料权限的用户 | 检索授权范围内的资料 |
| GET /api/files/:id、POST /api/files | 有资料权限的用户 | 下载和上传文件 |
| GET /api/audit?after=0 | 管理员 | 按 seq 游标读取审计 |
| GET /api/report | 管理员、运维员、只读用户 | 按 Agent 汇总的用量与费用 |
| POST /api/invitations | 管理员 | 批量签发接入码，见[接入文档](network.md) |
| POST /api/enroll | 一次性接入码 | 提交 id 和 code 兑换节点令牌 |
| POST /api/nodes/:id/revoke | 管理员 | 注销已排空的动态节点或撤销未使用的接入码，请求体为 {} |
| POST /api/nodes/:id/capacity | 管理员、运维员 | 设置 limit 为 1 至本机并发数之间的整数，或 null 恢复本机上限 |
| POST /api/jobs | 管理员、运维员、授权员工 | 新建任务，返回 id |
| GET /api/jobs/:id | 管理员、运维员、本人任务的员工 | 查询状态和文本输出 |
| POST /api/jobs/:id/cancel | 管理员、运维员、本人任务的员工 | 取消排队任务，请求体为 {} |
| POST /api/jobs/:id/retry | 管理员、运维员 | 人工重试失败或待核查任务，请求体为 {} |
| POST /api/nodes/:id/pause 或 /resume | 管理员、运维员 | 暂停或恢复接单，请求体为 {} |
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

`agent` 和 `prompt` 必填。可选字段包括 `skill`（需实际启用且可用）、`desktop`（同一台机器标记为 true 的任务互斥）、`pin`（固定节点）、`tag`（能力标签）、`priority`（0 至 9）、`timeoutSec`（30 至 3600，默认 300）、`maxAttempts`（1 至 3）。如任务允许重复执行，可在 maxAttempts 大于 1 时显式设置 `safeToReplay:true` 开启失联重派。默认关闭。标识符及请求号为 1 到 64 个英文字母、数字、短横线或下划线，首位必须为字母或数字。正文最多 16000 个 UTF-16 码元。任务状态为 queued、running、succeeded、failed、review 或 cancelled。轮询间隔建议至少 2 秒。

## 可选的 Paperclip 工单接入

多入口或多节点请直接使用 [INTEGRATIONS 配置](business.md)。下面保留旧版单一固定节点配置，适用于一个可信的业务流程。控制端默认关闭外部集成。先在对应 Mac 配好受限 Agent，尤其要限制可读写目录、联网和命令执行。令牌持有者可以给该 Agent 下达指令并读取这个集成入口的全部任务。请勿直接把入口暴露给员工或第三方客户。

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

完成时结果写入进程标准输出，可能保存在 Paperclip 运行日志中。默认不修改工单。可按[回写配置](business.md)启用 `PAPERCLIP_WRITEBACK=document`，签出并向原工单保存结果文档。等待超过约六分钟会退出，集群任务可能仍在排队或运行，需在 ClawPool 核查。测试用的是本地协议替身，首次接入须先用无敏感内容的工单联调。
