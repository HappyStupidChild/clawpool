# 控制端加密快照与灾备恢复

本工具保护 ClawPool 的 SQLite 控制库，包括队列、任务结果、上传文件、知识资料、成员记录、运维审批与审计。它使用 SQLite 在线备份 API 获取一致副本，支持正在写入的 WAL 数据库。备份不会自动接管故障主机。按下面的步骤在隔离环境完成验证，再决定是否切换服务。

## 配置自动快照

新控制端通过 `ops/init.mjs` 初始化时已生成专用密钥和快照目录配置。请立即将 `SNAPSHOT_KEY` 在机外单独托管。未设置 `SNAPSHOT_DIR` 的旧部署默认关闭。以下示例适用于项目根目录中的原生控制端。先在企业密钥管理系统中生成并妥善保存 32 字节随机密钥，也可在可信终端使用 `openssl rand -hex 32` 生成。不要将命令输出发到聊天、工单或版本库中。

| 环境变量 | 示例或范围 |
| --- | --- |
| `SNAPSHOT_DIR` | `data/snapshots`。使用专用本机加密磁盘目录，由运行账户持有，权限 700。缺省时关闭自动快照 |
| `SNAPSHOT_KEY` | 必填，64 个十六进制字符。不要使用密码、管理员令牌或模型密钥 |
| `SNAPSHOT_MINUTES` | 间隔 1 至 10080 分钟，默认 60 |
| `SNAPSHOT_KEEP` | 每个密钥在当前目录中保留最近 1 至 3650 份，默认 14 |

可用企业密钥系统注入变量，或在受保护的控制端生成仅供本机使用的配置。下面的示例只适合首次配置，已有密钥时跳过。生成后请立即把密钥另存到独立的密钥保管系统。没有对应密钥无法恢复。

```sh
node --input-type=module <<'JS'
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
const config = ['SNAPSHOT_DIR=data/snapshots','SNAPSHOT_MINUTES=60','SNAPSHOT_KEEP=14',
  'SNAPSHOT_KEY='+randomBytes(32).toString('hex')].join('\n')+'\n';
writeFileSync('ops/backup.env',config,{flag:'wx',mode:0o600});
JS
```

维护窗口内按原部署方式加载这份配置。普通本机部署可用下方命令。已启用局域网专用入口时，保留原来的 `--env-file=ops/lan/listener.env`。不要同时运行两份控制端。

```sh
node --env-file=ops/server.env --env-file=ops/backup.env server.mjs
```

容器部署需将同样四项变量注入 pool 容器，使用可写持久卷中的目录，例如 `/app/data/snapshots`。Docker 管理员可能读取环境变量。请限制主机和容器管理权限。

- 服务启动时先执行一次，之后按间隔运行。上一次未完成时跳过当前周期。可通过控制台事件或服务错误日志核实备份结果。另设外部告警，监测最新可用快照的时间。
- 临时数据库保存在专用目录的权限 700 随机子目录中，完整性检查通过后才用 AES-256-GCM 加密并发布 `.cps` 文件。最终快照权限 600。仅在新文件成功发布后滚动清理同一密钥的过期副本。更换密钥不会自动清理旧密钥的快照。使用支持硬链接和 fsync 的本地文件系统。
- 除保留的加密副本外，需要留足约两份数据库大小的临时空间。停电或强制终止可能留下含明文的 `.clawpool-*`、`.verify-*` 临时目录。**只复制已完成的 `.cps` 文件到机外**。不要同步整个数据目录。确认没有备份或校验进程后，再由管理员检查和清理残留。
- 同机快照无法抵御整机损坏或管理员账户被接管。应将加密副本通过受保护通道定期传到异地、独立权限、带保留锁的对象存储；将对应密钥和版本记录放在另一处。备份工具本身不上传任何数据。按业务要求抽检异地副本并定期做恢复演练。

## 手动快照和校验

使用新版初始化程序时，以下备份、验证及恢复命令中的 `--env-file=ops/backup.env` 改为 `--env-file=ops/server.env`。手动备份使用只读连接访问明确指定的源库。下方命令使用默认数据库路径，设置过 `DB_PATH` 时改为实际源路径。快照开始时间用 UTC 表示。校验会在私有快照目录中创建临时明文副本，通过认证后检查数据库结构、SQLite 完整性和外键，再删除临时副本。只能使用可信来源的数据库与快照。

```sh
node --env-file=ops/backup.env ops/recovery.mjs backup data/clawpool.db
node --env-file=ops/backup.env ops/recovery.mjs verify 'data/snapshots/替换为实际文件名.cps'
```

## 恢复到新目录

1. **先隔离原控制端并停止所有生产入口**。停止 Worker、IM 桥接、Paperclip、外部队列消费者和自动化投递，确认没有第二台调度器或仍在执行外发操作的客户端。保留原有磁盘和审计证据。仅做演练时让恢复环境与真实节点、消息和模型隔离。
2. 准备机外快照、对应的密钥和匹配的代码版本。复核快照来源与日期。将下面的文件名替换为实际路径。目标的父目录必须存在，目标目录本身必须不存在。即使目标是空目录，脚本也会拒绝覆盖。

   ```sh
   node --env-file=ops/backup.env ops/recovery.mjs restore 'data/snapshots/替换为实际文件名.cps' data/recovered-01
   ```

3. 新库位于 `data/recovered-01/clawpool.db`，原库与快照保持原样。准备新的私有配置 `ops/recovered.env`，指定新的 `ADMIN_TOKEN`，设置 `WORKER_TOKENS='{}'`。暂时不要启用集成令牌、远程入口或消息桥。确保当前进程没有从外部继承生产用密钥。使用空闲回环端口进行检查。

   ```sh
   HOST=127.0.0.1 PORT=44310 DB_PATH=data/recovered-01/clawpool.db \
     node --env-file=ops/recovered.env server.mjs
   ```

4. 使用新管理员凭据登录，检查恢复事件、知识资料、任务编号与审计记录。核对快照之后可能发生的权限变更、退役记录、外部付款、已发送消息或工单。**快照之后提交的任务和去重记录可能丢失**，外部队列重新投递前必须先对账。
5. 按新的权限表重新授权操作员和员工，使用新的成员 ID。重新签发动态设备接入码。原动态节点可沿用原 ID，退役 ID 仍被禁止。先验证一台测试节点的身份、部门、Agent 授权和实际 OpenClaw 配置，确认没有待核查的在途操作，再手动恢复该节点接单。
6. 正式切换时，将服务的 `DB_PATH` 明确指向已验证的新库。轮换静态节点、管理端、指标与集成令牌，核对设备指纹和网络入口后逐步开通。重新启用快照并验证第一份新备份，再恢复外部入口。不要把恢复前的服务和恢复后的服务同时接入生产节点。

### 恢复时自动执行的保护措施

| 项目 | 处理 |
| --- | --- |
| 已有和新接入节点 | 统一暂停接单。恢复库中的 SQLite 触发器让之后首次登记的设备也先暂停，逐台人工恢复即可 |
| 排队任务和在途任务 | 排队任务取消，在途任务改为待核查并清空租约，原结果回传被拒绝。即使曾启用失联重派，也不会自动重做 |
| 工作流 | 正在运行和待核查的流程取消，不再创建后续步骤 |
| 运维指令 | 待审批和排队的指令取消，执行中的指令转待核查，不会自动重新下发 |
| 本地身份 | 动态节点凭据、一次性接入码和历史成员令牌失效。清空旧设备指纹、当前实例、采样和远程连接标识。保留岗位、部门、策略与退役限制，恢复前应重新复核 |
| 数据库外的配置 | 仍需独立保管并重新授权。快照不包括 `*.env`、TLS 证书、节点本地 OpenClaw 工作区、独立 IM 队列、Redis、Temporal、LiteLLM 或 Grafana 数据 |

运行 `node --test test/recovery.test.mjs` 可以在项目内临时目录对模拟数据执行真实备份、加密校验和恢复。测试不会读取生产数据库。参考 [SQLite 在线备份](https://www.sqlite.org/backup.html)、[Node.js SQLite](https://nodejs.org/api/sqlite.html) 和 [Node.js 认证加密接口](https://nodejs.org/api/crypto.html)。
