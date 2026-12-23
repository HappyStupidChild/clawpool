# PostgreSQL 调度主备

| 场景 | 部署 | 能力 |
| --- | --- | --- |
| 已有小集群 | [原单机部署](docker-stack.md) | 一个调度端和本地 SQLite，可搭配加密快照与异机副本 |
| 同机演练 | [企业版 Compose](../enterprise/compose.yaml) | 两个独立调度进程、PostgreSQL、Caddy，验证进程接管和数据库重连 |
| 分机部署 | [每台调度端](../enterprise/member.yaml)与[独立入口](../enterprise/edge.yaml) | 不同主机共享一个 PostgreSQL 主库。需自行提供可信 VPN、数据库高可用和稳定入口 |

管理员登录后打开「管理中心 → 调度主备」。仅主备实例显示这项功能。[手机界面](images/availability-mobile.png)

![主备状态和切换历史](images/availability.png)

## 工作原理与边界

- 每套集群只使用一个可写的 PostgreSQL 数据源。独立连接通过[会话级咨询锁](https://www.postgresql.org/docs/16/explicit-locking.html#ADVISORY-LOCKS)选出主节点。每次取得锁，任期递增。每批写入核对任期、节点、后端进程、配置、版本和前一提交号。候选节点版本或认证配置不一致时拒绝接管。同一集群的调度实例不能重名。
- PostgreSQL 的 cp_ha_cluster、cp_ha_page、cp_ha_term 和 cp_ha_member 保存共享状态、数据页、任期和报到记录。主节点使用独立的 SQLite 工作副本执行现有业务 SQL。任务表不能直接用 PostgreSQL SQL 查询。主备工作副本上限 2 GiB，主备模式需另留足重建、WAL、加密快照和演练空间。大规模导入按整库大小预留额外内存。
- 调度端根据 [SQLite WAL 帧头](https://www.sqlite.org/fileformat.html#the_write_ahead_log)和[检查点](https://www.sqlite.org/pragma.html#pragma_wal_checkpoint)提取变更页。共享库按批提交头记录、数据页和截断结果。重新加载时检查页序、大小、校验和、整体摘要、完整性和外键。工作目录仅供本进程使用，禁止第三方程序写入或执行检查点。
- 租约、指令和回执须等共享事务提交后才响应。连接失败或提交结果不明时终止本任期，由守护进程重新连接。若提交成功但响应在传输中丢失，仍须通过原请求号或操作历史核对。对于订单、邮件、财务等外部写入，沿用[待核查与业务编号](delivery.md)，不要盲目重试。
- 待机进程约每秒尝试一次。连接空闲超时 15 秒，冻结后由 PostgreSQL 回收失去活动的连接。节点恢复耗时还取决于库大小、校验、网络、代理健康检查与客户端退避。接管保留原有任务及租约，过期后仍按业务策略处理。
- 管理页显示近期报到、提交耗时和任期历史。手动切换前停止新业务，排空任务、运维和演练。核对目标名称后确认，指定节点优先接管 10 秒。若指定节点不可用，其他符合条件的节点可继续选主。以新主节点健康检查、Worker 最近心跳和原任务回执为准。

## 单机演练

以下命令在项目根目录执行。准备 Node.js 24.24 或更新的受支持版本、Docker Compose、可用的 PostgreSQL 16 和 Caddy 2 镜像。首次构建要能访问 npm 仓库。请使用独立目录和测试设备。

```sh
node enterprise/setup.mjs
docker build -f enterprise/Dockerfile -t clawpool-ha:local .
docker compose -f enterprise/compose.yaml run --rm init
docker compose -f enterprise/compose.yaml up -d alpha bravo edge
docker compose -f enterprise/compose.yaml ps
```

配置工具生成本地私有的 enterprise/member.env 和 enterprise/database.env，已存在时拒绝覆盖。数据库初始化工具只运行一次，重复运行不会清空或覆盖状态。后续启动直接使用 up。若使用预装依赖离线构建，在干净副本执行 npm ci --prefix enterprise --omit=dev --ignore-scripts，构建时增加 --build-arg DEPENDENCIES=prepared。基础镜像仍须提前备好。

- 浏览器打开 [本机管理台](http://127.0.0.1:14310)，使用 member.env 的 ADMIN_TOKEN 登录。首次选主完成后刷新，检查两台调度端的报到状态。演练的调度网络默认隔离，外部模型、网络通知和在线版本目录可能不可达。
- 默认 Worker 入口为 https://localhost:19443。仅允许接入和 Worker 协议路径，无法用这个地址登录管理台。若要让其他机器使用，启动前设置 HA_WORKER_NAME 为入口实际 IP 或 DNS，HA_WORKER_BIND 为入口私网地址，按需设置 HA_WORKER_PORT。在 member.env 配置相同的 WORKER_URL。保持端口与地址一致。
- 使用下方命令导出公开根证书，按[执行机指南](worker-quickstart.md)核对指纹后分发。保留 Caddy 数据卷及独立备份，避免 Worker 不再信任重建后的入口。
- 两个实例各自保存本机快照。切换后管理页列出当前主节点可见的文件。另行设置并验证独立备份，不能依赖单个 Docker 数据卷。

```sh
docker compose -f enterprise/compose.yaml cp edge:/data/caddy/pki/authorities/local/root.crt enterprise/root.crt
openssl x509 -in enterprise/root.crt -noout -fingerprint -sha256
```

## 分机部署

1. 在两台主机上使用同一个已验证的企业镜像。数据库单独部署，建议 PostgreSQL 16。为 ClawPool 建专用库和非超级用户，允许该用户创建、读写本库 public 架构的表。要求 fsync 和持久提交，使用专用数据库连接或固定会话连接。禁止事务级、语句级连接池。数据库主备需同步复制并隔离旧主，禁止为同一集群暴露两个可写数据库。数据库若退回旧时间点，先隔离 Worker 与旧入口，按灾备流程核对业务结果。
2. 准备一份 member.env，两端集群名、调度令牌、Worker 和集成授权、外部入口、备份密钥、值班配置保持一致。PGHOST 填证书匹配的数据库域名，设置 PGPORT、PGUSER、PGDATABASE、PGPASSWORD 或容器内的 PGPASSWORD_FILE。将数据库 CA 放到 enterprise/pg-root.crt，确保容器用户可读。分机配置校验证书。禁止把密钥、业务配置、工作库、证书私钥提交到仓库。
3. 在每台控制主机分别设置 HA_NODE 与 HA_BIND，例如 controller-a 和该机 VPN 地址。4310 只接受入口主机通过加密私网访问，不能向公网开放。仅在全新集群的第一台执行初始化命令，随后在两台主机分别启动 member。备用节点只连接共享库，不监听控制端口。
4. 在独立入口主机设置 HA_A、HA_B，例如两台调度服务器的 VPN 地址加 :4310。设置 HA_WORKER_NAME、HA_WORKER_BIND 指向该入口，启动 edge。通过入口主机本地端口 14310 或受控隧道访问管理台。正式环境需为入口和数据库分别安排冗余与监测。单个 Caddy 实例、单个数据库和同一台物理机故障仍可能导致整个服务不可用。

```sh
# 新集群首次初始化，仅一台执行
docker compose -f enterprise/member.yaml run --rm member node enterprise/init.mjs --empty
# 各调度端
docker compose -f enterprise/member.yaml up -d member
# 入口主机
docker compose -f enterprise/edge.yaml up -d edge
```

## 迁移、升级与恢复

从现有 SQLite 导入时，在初始化步骤使用下方命令替代 --empty。先停止新派单和外部入口，排空任务及操作，制作并验证备份。停止旧调度器并禁用其自动启动。只允许导入完整、已停机且没有 -wal、-shm 或 -journal 伴随文件的副本（不要手动删除日志）。迁移保留设备身份和授权，务必保护副本并同步原调度端令牌、固定 Worker 映射、备份密钥、业务配置和受信任入口。不要让旧实例重新上线。

```sh
docker compose -f enterprise/member.yaml run --rm -v "$PWD/stopped:/source:ro" member node enterprise/init.mjs --from-stopped /source/clawpool.db
```

升级时先在独立环境演练，停止旧节点和上游入口，确认无活动任务。新镜像需显式推进共享库允许的版本。使用与原集群相同的 member.env 和可写的加密备份目录。下列参数依次是旧版号和集群名。升级工具会在持锁期间校验数据、执行快照和回读验证，再更新版本限制。仅支持版本号递增的 1.0.0 候选版。两台控制主机使用同一新版镜像再启动，核对节点、任务、报到时间和新任期。不要直接修改 PostgreSQL 表来跳过版本或身份限制。

```sh
docker compose -f enterprise/member.yaml run --rm member node enterprise/upgrade.mjs --from "$OLD_VERSION" "$CLUSTER_NAME"
```

变更集群身份配置或降级时，在隔离的同版本演练环境核对兼容性并计划停机迁移。灾难性丢库按[加密快照恢复](recovery.md)操作，恢复后的设备与授权重新核对。不得把工作目录下的临时文件当成共享库备份。

## 验收

源码版可运行下面的独立测试。使用专用临时项目、容器和数据卷，不读取现有调度端数据库。浏览器测试需要已安装项目 QA 依赖。

```sh
node --test test/ha-pages.test.mjs
node qa/postgres.mjs
CLAWPOOL_TEST_HA_IMAGE=clawpool-ha:local node qa/ha-compose.mjs --browser
CLAWPOOL_TEST_HA_IMAGE=clawpool-ha:local node qa/ha-compose.mjs --browser --webkit
```

测试覆盖两进程抢占、主进程退出、旧主冻结后恢复、数据库重启、事务中断、损坏页拒绝、100 个合成节点、原任务回执、值班跟踪与授权确认、计划切换后继续巡检。Compose 演练使用真实 Worker 与固定输出的隔离 CLI。未使用生产模型、跨物理机断电或实际 PostgreSQL 主库切换。
