# 部署 ClawPool

自 rc.116 起，新登记设备在 macOS 允许定位后默认每小时更新参考地址，将保留三位小数的坐标发送给 Apple 地图。在接入页面选择仅手动查址，或在 `ops/onboard.mjs` 确认时输入 `yes-manual`。直接调用 `ops/enroll.mjs` 可指定 `--address-hours 0`。升级保留原设置。详见[执行机升级与超时处理](../docs/worker-updates.md)。

**第一次下载，找不到 `ops/server.env`？** GitHub 和安装包只提供[控制端字段示例](server.env.example)和[执行机字段示例](worker.env.example)。两份示例的密钥都留空，只供核对字段。请勿把示例改名为运行配置，也不要把真实令牌填进示例。

- 新控制端在项目根目录运行一次 `node ops/init.mjs https://pool.example.com`。先换成实际的 HTTPS Worker 接入地址。仅同机试用可运行 `node ops/init.mjs http://127.0.0.1:4310`。脚本随机生成管理员令牌和快照密钥，写入权限为 600 的 `ops/server.env`，已有文件不会被覆盖。
- 新执行机在管理台取得一次性接入码后，使用「接入或启动执行机.command」或 `node ops/enroll.mjs --url https://pool.example.com --id mini-01`，按提示单独输入接入码。替换实际地址和节点 ID，登记后只在本机生成 `ops/mini-01.env`。内部 CA 需核对指纹并添加 `--ca ops/root.crt`。已分发本机专属配置的节点无需再登记。
- 真实的 `*.env`、密钥、数据库与备份不得提交到 GitHub、贴到工单或打进安装包。执行机不能持有 `ops/server.env`。已有控制端请沿用原来的配置，丢失时先核对受保护的备份。

单台调度器保存 SQLite 数据。每台 Mac 上的工作进程主动连接调度器，再调用该机已配置好的 OpenClaw。工作节点无需开放入站端口。请在受信任的内网或 VPN 内部署，限定来源地址。以下命令从仓库根目录执行，使用 Node.js 24.2 或更高版本。

## 1. 选择一个入口并生成凭据

| 场景 | 入口示例 | 网络要求 |
| --- | --- | --- |
| 同机联调 | `http://127.0.0.1:4310` | 管理端和 Worker 都在本机 |
| 多台 Mac | `https://pool.example.com` | 替换为指向调度器私网地址的真实内网域名 |

如果已按上方步骤初始化，请跳过此命令。首次部署也可在调度器上指定节点 ID，同时生成管理员密钥及两份独立的节点配置。

```sh
node ops/init.mjs https://pool.example.com mini-01 mini-02
```

同机联调可改用 `node ops/init.mjs http://127.0.0.1:4310 mini-01`。脚本以私有权限创建文件，遇到重名会停止。已有部署扩容见下文。不要将这些文件上传 GitHub 或贴入工单。

- `ops/server.env` 包含登录控制台的 `ADMIN_TOKEN`、静态节点令牌和新版初始化生成的 `SNAPSHOT_KEY`，已注册动态节点的凭据摘要保存在数据库中，仅保存在调度器。Docker 管理员可读取容器环境变量。
- 通过企业密钥分发渠道将 `ops/mini-01.env` 单独交给 mini-01，将 `ops/mini-02.env` 单独交给 mini-02。每台机器只保留自己的配置。
- 核对每台机器的 `openclaw agents list`。将配置中的 `AGENTS=main` 换成该机可用的 Agent ID，多个用逗号分隔。可按能力填写 `TAGS=research,web`。默认 `SLOTS=2`，共享同一桌面的 GUI 操作建议从 1 开始。详见 [Worker 说明](../docs/worker.md)。

## 2. 选择一种启动方式

`ops/compose.yaml` 只启动调度器 `pool`。完整局域网方案按职责拆成 6 个 Compose 项目，共 10 个容器，详见[项目与容器对照表](../docs/docker-stack.md#项目与容器对照表)。只想让其他 Mac 接入并保留本机管理台时，请使用[独立的 Worker 入口](../docs/docker-stack.md#让同一局域网的-mac-接入本机调度器)（TCP 9443）。下方 `ops/tls.yaml` 会在 `clawpool` 项目内另加一个 Caddy，对内网提供包含管理台的 HTTPS 服务（TCP 443），上述统计未计入这个可选容器。

**本机或已有 HTTPS 反向代理**

在有 Docker Compose 的主机运行下列命令。外部代理的上游使用同主机上的 `http://127.0.0.1:4310`，保留 Authorization 请求头。

```sh
docker compose -f ops/compose.yaml up -d --build
curl --fail http://127.0.0.1:4310/healthz
```

没有 Docker 时可直接运行 `node --env-file=ops/server.env server.mjs`。两种方式默认都只发布本机回环地址。Docker 部署将 Compose 卷 `database`（默认卷名 `clawpool_database`）挂载到 `/app/data`。直接运行 Node.js 默认使用项目的 `data/`，两者数据相互独立。

**用附带的 Caddy 在内网启用 HTTPS**

将以下两个值替换为调度器的内网 IPv4 地址和域名。服务器应具备该地址，所有节点应能解析该域名。对外仅发布该地址的 TCP 443，调度器仍可从服务器回环地址访问。

```sh
export CLAWPOOL_BIND_IP=10.1.2.3
export CLAWPOOL_DOMAIN=pool.example.com
docker compose -f ops/compose.yaml -f ops/tls.yaml up -d --build
docker compose -f ops/compose.yaml -f ops/tls.yaml ps
docker compose -f ops/compose.yaml -f ops/tls.yaml cp caddy:/data/caddy/pki/authorities/local/root.crt ops/root.crt
openssl x509 -in ops/root.crt -noout -fingerprint -sha256
curl --fail --cacert ops/root.crt "https://$CLAWPOOL_DOMAIN/healthz"
```

等 Caddy 启动并签发证书后再复制文件。仅将公有根证书 `root.crt` 分发给节点，独立核对 SHA-256 指纹。管理端浏览器可由 IT 统一下发信任设置，也可沿用已有企业证书及反向代理。保管好 `caddy_data` 卷中的 CA 私钥，切勿将其分发给客户端。不要禁用证书校验。以下 Worker 示例以这套内部 CA 为例，使用公有 CA 时省略 `NODE_EXTRA_CA_CERTS`，不要为该入口放置本机根证书文件。

## 3. 先在一台 Mac 上验证

将自己的节点配置与根证书放入本机 `ops/`。切换到配置 OpenClaw 的普通用户，确认 Node 与 OpenClaw 均在 PATH 上。

```sh
node --version
openclaw agents list
chmod 600 ops/mini-01.env
NODE_EXTRA_CA_CERTS="$PWD/ops/root.crt" node --env-file=ops/mini-01.env worker.mjs
```

在调度器上打开[本机控制台](http://127.0.0.1:4310)或管理台专用 HTTPS 入口登录。Worker 专用 9443 入口不提供管理台。检查节点在线状态、Agent、标签及并发数。新建一个固定在 mini-01 的无副作用任务，例如「只回复 OK」。这会实际调用模型并可能产生费用。确认任务结束后再接入其他节点。需要转为后台运行时请先退出前台 Worker，避免同一个 ID 运行多个进程。

## 4. 可选的 macOS 登录自启

请在已配置 OpenClaw 的普通用户下操作。先退出前台 Worker，再从固定安装目录运行以下命令。推荐 `~/ClawPool/节点ID/`，新装登录服务会拦截桌面、文稿和下载目录。控制端源码可以留在开发目录。登录服务每个用户只需一份，密钥从本机私有配置读取。

```sh
node ops/worker-service.mjs check mini-01 &&
  node ops/worker-service.mjs install mini-01
node ops/worker-service.mjs status mini-01
```

`check` 先从前台连接，再用临时登录服务预演。若只有后台访问内网失败，检查 macOS「系统设置 → 隐私与安全性 → 本地网络」中的 Node 或对应应用。使用内部 CA 时请独立确认 `ops/root.crt` 的指纹。安装后在控制端等新心跳，确认设备在线。仅有进程或启动项不能证明已连接。

本服务在该用户登录后启动，退出登录会停止。需要重载时，先暂停接单并等任务和结果补传完成，再运行 `node ops/worker-service.mjs repair mini-01`。迁移时先在原目录执行 `node ops/worker-service.mjs uninstall mini-01`，它会保留节点登记和凭据。详见 [macOS 接入与迁移](../docs/worker-quickstart.md)。

## 5. 扩容、监控、备份

- **管理台登记的设备**。在「节点管理 → 接入设备」签发一次性接入码。按[执行机接入指南](../docs/worker-quickstart.md)操作，不需要修改 `WORKER_TOKENS` 或重启调度端。
- **静态配置扩容或换密钥**。使用 `openssl rand -hex 32` 为每台新节点生成独立随机令牌。将 ID 和令牌写入调度器 `WORKER_TOKENS` 的 JSON 对象，在新的节点配置中同步填写 `WORKER_ID`、`WORKER_TOKEN` 和其他选项，设置权限 600。下线节点时删除对应的令牌。配置改变后需重启原生调度器，或用部署时相同的 Compose 文件执行 `up -d --force-recreate pool`。先暂停派单并等待在途任务完成。
- **监控**。单独生成 `METRICS_TOKEN`，添加到 `ops/server.env` 后重启调度器。同机运行的 Prometheus 可使用 [prometheus.yml](prometheus.yml) 中的任务配置，将令牌值单独写到其可读的私有文件。若 Prometheus 运行在其他主机或容器，请改用内网 HTTPS 域名和受信任的证书。
- **备份**。管理员可在[调度端备份](../docs/managed-backups.md)设置时间和开关、校验或删除快照。若采用停机复制方式，在维护窗口内暂停所有节点并排空任务，停止调度器后备份整个 SQLite 数据目录，包含可能存在的 WAL 和 SHM 文件。另行加密保管凭据及 Caddy 卷。恢复时保留数据库目录对容器内 node 用户的写权限。避免运行 `docker compose down -v`，它会移除持久卷。不要让多个调度器实例同时写入这个库。

参考 [Docker Compose 服务配置](https://docs.docker.com/reference/compose-file/services/)、[Caddy 内部证书](https://caddyserver.com/docs/running)、[Node.js 环境变量](https://nodejs.org/api/cli.html#node_extra_ca_certsfile) 和 [Apple 登录代理](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/CreatingLaunchdJobs.html)。
