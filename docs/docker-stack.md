# 按组部署 Docker 服务

下面是单机方案。新增[调度主备](availability.md)独立使用 clawpool-ha 项目，默认占用本机 14310 和 19443。不要让两套调度端同时处理相同的 Worker。

在控制端源码或[私有 npm 包](npm-package.md)解出的项目根目录执行。使用 Node.js 24.2+、本机 Docker Engine 和支持 `config --no-env-resolution`、`up --wait`、环境变量 secrets 的 Compose 插件。可先用 `docker compose version` 确认。远程部署请登录实际 Docker 主机执行，脚本通过该主机的 Unix socket 和本地端口检查服务。

**每个集群只运行一个调度器。** 已有原生控制端时，请勿再启动 `pool`。各 Mac 继续在 macOS 上运行 [Worker 和本机 OpenClaw](worker-quickstart.md)，以便使用各自的智能体、桌面和系统权限。

## 项目与容器对照表

Docker Desktop 按 Compose 项目分组。**完整局域网部署有 6 个项目、10 个容器，只有 1 个调度器。** 展开一个项目即可查看它的服务、日志和运行状态。监控、模型网关和远程桌面各自独立，维护这些服务时调度器可以继续运行。只在本机使用控制台时，启动 `pool` 即可。

| Docker Desktop 项目 | 服务 | 用途 | Compose 文件 | `docker:stack` 组名 |
| --- | --- | --- | --- | --- |
| `clawpool` | `pool` | 唯一调度器，提供管理台、API 和任务调度，默认地址为 [127.0.0.1:4310](http://127.0.0.1:4310) | [ops/compose.yaml](../ops/compose.yaml) | `pool` |
| `clawpool-worker-lan` | `edge` | Caddy 在调度端私网地址的 9443 端口提供 Worker 专用 HTTPS 入口，不开放管理台 | [ops/worker-lan.yaml](../ops/worker-lan.yaml) | [单独用 Compose 管理](#让同一局域网的-mac-接入本机调度器) |
| `clawpool-connectors` | `redis`、`temporal` | 为 BullMQ 提供 Redis，运行 Temporal 开发服务器。两项按需启用 | [connectors/compose.yaml](../connectors/compose.yaml) | `redis`、`temporal` |
| `clawpool-monitor` | `prometheus`、`grafana` | 采集调度指标，提供 [Grafana 看板](http://127.0.0.1:3000) | [observability/compose.yaml](../observability/compose.yaml) | `monitor` |
| `clawpool-gateway` | `litellm`、`db` | LiteLLM 模型网关和专用 PostgreSQL。调度器另用自己的 SQLite 数据卷 | [gateway.yaml](../observability/gateway.yaml) 或 [gateway-local.yaml](../observability/gateway-local.yaml) | `up gateway` 使用前者，`status gateway` 自动识别两种挂载 |
| `clawpool-remote` | `hbbs`、`hbbr` | RustDesk 的设备注册与连接中继 | [ops/rustdesk.yaml](../ops/rustdesk.yaml) | `remote` |

**启动顺序与依赖**　先启动 `pool`，再启动需要的局域网入口和监控，两者默认接入 `clawpool_default` 网络。停止 `pool` 会中断调度，即使其他项目仍在运行。维护时沿用原项目名和容器名，避免通过 `-p` 或 `COMPOSE_PROJECT_NAME` 意外切换网络和数据卷，导致体检或离线导出找不到原容器。保留调度数据、内部 CA 和 RustDesk 身份密钥所在的卷，日常启停请勿使用 `down -v`。

**查看运行状态**　在调度端项目根目录执行。最后一条仅适用于已配置局域网入口的环境。

```sh
docker compose ls --all
docker ps -a --filter name=clawpool --format 'table {{.Names}}\t{{.Status}}'
npm run docker:stack -- status pool
docker compose --env-file ops/worker-lan.env -f ops/worker-lan.yaml ps
```

- `docker:stack` 的组名与 Docker Desktop 的项目名有区别。`redis` 和 `temporal` 共用一个项目，`edge` 单独用 Compose 管理。`check` 只解析脚本支持的模板，`status` 每次检查一个组。`up` 可能重建容器，详见[命令范围](#命令范围)。
- 两个网关模板共用项目名和数据库卷，按实际配置选用一个。尚未接入上游模型时，按[本机网关说明](../observability/README.md)检查 `gateway-local.yaml`。运行 `npm run docker:stack -- status gateway` 时会从容器挂载识别当前模板。空模型模板不要求填写上游密钥，健康只表示网关与数据库就绪。值班助手的模型接入在后台单独配置。
- 10 个容器的计数包含 Redis 和 Temporal。macOS 上的 Worker、OpenClaw、RustDesk 客户端、自动体检及单独运行的 Node.js 连接器均在此计数之外。管理台的 11 项体检还会检查宿主机服务，不能按容器数判断是否漏装。

## 调度端自动体检与登录恢复

在调度 Mac 的 Docker Desktop 设置中打开登录时启动。已运行的容器使用 `unless-stopped`，手动停止或移除的容器需要按服务组再次启动。磁盘解锁和登录前，依赖用户会话的服务无法恢复。各执行机请分别按[执行机指南](worker-quickstart.md)设置自启。

在调度端运行 `npm run doctor` 查看本次检查，并核实 Docker Desktop 登录时启动的设置。为避免后台等待 macOS 访问授权，定时体检不读取 Docker Desktop 的偏好设置，只核对体检启动项、运行状态和容器的重启策略。单项超时不影响其他项目。单轮只读采集限时 15 秒，超时保留最近一次完整报告，下个周期重试。使用 macOS 普通登录用户运行 `node ops/local-watch.mjs install`，每 60 秒更新一次。管理员可在「节点管理」查看 11 项体检和报告时间。按全套服务检查，仅部署部分组件时请按实际选择判断提示。登录自启只负责启动和退出后的恢复，体检不会擅自重启容器或更改授权。自动续签由 Caddy 负责，管理员可从[证书管理](#证书管理与手动续签)提交受限操作。

- `node ops/local-watch.mjs check` 只在终端显示结果，`publish` 更新摘要并处理已确认的证书请求与到期恢复，`uninstall` 移除定时体检及摘要。
- 控制端只读挂载 `ops/.status`，无需向容器提供宿主机 Docker socket。旧版升级时请先更新控制端镜像和 Compose 配置，再重新创建控制端容器。报告达到 3 分钟即标记过期。

### 体检或证书报告异常

「Worker 证书」监测的是调度机 Worker 入口。报告不可用时无法据此判断 Caddy 是否续签失败。先看「节点管理 → 调度端自动体检」中的采集时间，再打开「证书管理」核对入口和最新成功记录。[电脑示例](images/certificate-monitor.png) · [手机示例](images/certificate-monitor-mobile.png)

1. **未找到体检文件或报告已过期**　在调度 Mac 的部署目录运行 `node ops/local-watch.mjs check`。核对登录启动项、Docker Desktop 和控制端对 `ops/.status` 的只读挂载。未安装体检任务时，以当前登录用户运行 `node ops/local-watch.mjs install`，等待一个采集周期后刷新。单独运行 `check` 不会发布报告。
2. **文件不可读、文件异常或时间异常**　检查 `ops/.status/report.json` 是否为普通文件，容器用户是否可读，组和其他用户是否禁止写入。核对宿主机和容器时间。请勿直接修改报告。
3. **报告格式不兼容**　从 rc.68 开始，体检采集器与控制端依据 `clawpool-diagnostics-v1` 校验数据。不同软件版本使用同一格式时仍可读取。rc.68 控制端也支持 rc.67 的旧格式。首次从 rc.67 升级，先切换控制端镜像，再更新调度机体检程序。若旧控制端已读到新版报告，请先完成控制端更新。
4. **证书信息不完整**　核对 Worker 专用入口、Caddy 状态和下次采集结果。无需为恢复体检而重签接入码、更换根证书或升级每台 Worker。

报告恢复后若仍显示「续签失败」，再按[续签与处置](#续签与处置)检查最近事件。

## 从零启动单个控制端

先检查，再按需要下载和构建。第一条命令无需启动 Docker Engine，也不需要提供部署密钥。

```sh
npm run docker:stack -- check
npm run docker:stack -- pull pool
npm run docker:stack -- build pool
```

首次在本机试用时创建一次配置。已有 `ops/server.env` 时跳过第一行。多台 Mac 接入时，将示例地址换成节点可访问的 HTTPS 根地址，按[控制端部署](../ops/README.md)配置相应入口。填写地址不会自动部署证书或反向代理。

```sh
node ops/init.mjs http://127.0.0.1:4310
npm run docker:stack -- up pool
npm run docker:stack -- status pool
```

打开[本机控制台](http://127.0.0.1:4310)，使用 `ops/server.env` 中的管理员令牌登录。进入「节点管理」接入设备。控制端仅向宿主机回环地址发布管理端口，数据库与快照位于 Docker 命名卷。原生部署的本地数据库不会自动迁入此卷。生产变更前请先暂停接单、备份数据并验证[恢复步骤](recovery.md)。

## 已有镜像时离线启动控制端

需要区分同版本的不同构建时，可在准备好 `ops/server.env` 后，从项目根目录的干净 Git 提交构建带编号的镜像。使用下面的 `offline pool` 启动它，普通 `up pool` 会再次构建。

```sh
docker compose -f ops/compose.yaml build --build-arg CLAWPOOL_SOURCE_REVISION="$(git rev-parse HEAD)" pool
```

管理员在「管理中心 → 管理概览」或「版本与升级」查看源码编号，与 `git rev-parse HEAD` 的前 9 位比对。它由构建者提供，无法反映未提交的文件。未标注时只显示版本号。

默认的 `up pool` 会构建镜像，即使基础镜像已缓存，构建器仍可能访问镜像仓库获取元数据。内网断开或镜像仓库不可用时，已在当前 Docker 主机构建好本次发布镜像的管理员可以使用以下命令。只下载过 Node 基础镜像时，请先在联网环境中完成 `build pool`。

```sh
npm run docker:stack -- offline pool
npm run docker:stack -- status pool
```

脚本先用临时只读容器核对本机 `clawpool-pool` 镜像的包名、包版本和控制端协议版本。该容器关闭网络，不注入部署凭据、不挂载数据库，检查后自动删除。镜像缺失或版本不匹配时，原控制端保持不变。版本相同仍可能有未发布的源码差异，本地修改后请重新构建可信镜像。

检查通过后，Compose 以 `--no-build --pull never` 启动控制端并执行与普通启动相同的健康检查、认证与版本核验。离线模式仅跳过镜像构建和下载，运行中的模型调用、外部通知及远程节点仍需各自的网络连接。

## 让同一局域网的 Mac 接入本机调度器

保留上面启动的 `pool` 和仅本机可用的 [管理台](http://127.0.0.1:4310)。独立的 `ops/worker-lan.yaml` 通过默认网络 `clawpool_default` 连接调度器。Caddy 只在指定私网地址发布 TCP 9443，按 `ops/Caddyfile.worker-lan` 放行登记、握手、心跳、领任务和交付结果。请在防火墙中仅允许受信任设备访问此端口。

**在调度端设置地址。** 在运行 Docker 的 Mac 上打开「系统设置 → 网络」，查看与执行机互通的活动网口。建议给该网口保留固定租约。在项目根目录下创建 `ops/worker-lan.env`，只写一行 `CLAWPOOL_PRIVATE_IP=<调度端私网IPv4>`，将整个尖括号部分换为实际地址。请勿填写待接入 Mac 的 IP、示例地址或通配监听地址。确认 9443 未被其他入口占用后执行以下命令。

```sh
unset CLAWPOOL_PRIVATE_IP POOL_NETWORK
docker compose --env-file ops/worker-lan.env -f ops/worker-lan.yaml up -d
```

**在调度端验证入口。** 等 Caddy 完成首次签发，再导出公有根证书。已有证书时复用原文件。检查只接受 RFC 1918 私网 IPv4，会核对 TLS、Worker 握手版本及管理页面和 `/api/state` 的 404 响应。无需提供管理员令牌或接入码。

```sh
test -e ops/worker-lan-root.crt || docker compose --env-file ops/worker-lan.env -f ops/worker-lan.yaml cp edge:/data/caddy/pki/authorities/local/root.crt ops/worker-lan-root.crt
node ops/check-worker-lan.mjs "$(node --env-file=ops/worker-lan.env -p 'process.env.CLAWPOOL_PRIVATE_IP')" ops/worker-lan-root.crt
```

核验通过后，把检查输出的 `https://<调度端私网IPv4>:9443` 写入 `ops/server.env` 的 `WORKER_URL`，保留其余设置。等运行中的任务结束，在维护时间应用配置。以下命令复用本机已构建的同版本镜像和数据库卷。

```sh
npm run docker:stack -- offline pool
npm run docker:stack -- status pool
```

**在目标 Mac 验收。** 在管理台「节点管理 → 接入设备」设置节点 ID 和显示名称，核对局域网地址与内部 CA。通过可信渠道发送 `ClawPool-Worker.zip`、单行配置和 `ops/worker-lan-root.crt`。将证书放到解压目录的 `ops/root.crt`，通过独立渠道核对上述 SHA-256 指纹。不要分发 `server.env`、私钥或证书卷。保留 Caddy 的命名卷，避免已接入设备失去信任。

在目标 Mac 的执行机目录运行 `node ops/onboard.mjs --check`，确认跨机连接正常，再单独传递一次性接入码。按[执行机接入指南](worker-quickstart.md)完成登记并核对心跳。使用默认的「连接后勾选」模式时，等待执行机上报清单，再在管理台勾选参与调度的智能体并确认共享并发上限。新地址只影响向导生成的配置，已登记的本机 Worker 可继续使用回环地址。

## 证书管理与手动续签

管理员在电脑导航栏选择 **证书管理**，在手机打开 **更多 → 证书管理**，也可从「节点管理 → 调度端自动体检」进入。[本机控制台直达](http://127.0.0.1:4310/#certificates)适用于调度 Mac。实际监测目标是本机 `clawpool-worker-lan` 的 `edge`，即 Worker 专用的 9443 端口。原生 HTTPS 监听器的证书单独列出，外部反向代理由其管理员管理。

### 证书与设备接入

设备通过各自的 Worker 凭据认证。访问同一 HTTPS 入口时共用该入口的服务端证书，无需逐台签发或续签。在「证书与设备接入」中，点击设备名跳转到「接入配置」，核对最近心跳和该机的接入方式。也可在「节点管理 → 筛选与排序 → 接入方式」筛选同类设备。

| 分组 | 如何理解 |
| --- | --- |
| 私网 9443 · 心跳上报并匹配入口 | Worker 上报私网 HTTPS，最近请求与调度端公布的私网 9443 入口匹配 |
| 私网 9443 · 仅按请求推断 | 未收到明确的接入类型，根据请求及代理信息判断，需到本机复核 |
| 本机回环 HTTP | 不使用 TLS，不依赖此叶证书 |
| 其他 HTTPS | 对应实际入口的证书，不能仅凭接入类型判断与 9443 共用 |
| 接入方式待确认 | 等待新心跳，核对 Worker 的本机配置或更新程序 |

分组说明最近一次接入情况，不校验设备实际收到的证书指纹。代理可能改写请求信息，离线设备只保留上次记录。请在执行机控制台使用「检测调度端」验证实际入口。不同主机、域名或代理可能使用不同证书，不能因接入方式同为 HTTPS 就合并计算。

### 续签与处置

先核对报告时间和当前入口。历史列表可点「仅看失败」，排查后切回全部记录，确认后续是否成功。若已有待处理的请求，请核对截止时间，等最新报告返回后再决定是否手动续签。

**默认自动续签**　原始 [Caddyfile](../ops/Caddyfile.worker-lan) 使用 `tls internal`。[Caddy 内部签发器](https://caddyserver.com/docs/caddyfile/directives/tls)默认签发 12 小时的叶证书。通常在剩余约 4 小时时进入续签窗口，页面按有效期的三分之二估算下一次时间。实际结果以验证通过的服务端证书与 Caddy 日志为准。根证书不变时，正常换发叶证书无需重新登记 Worker。

| 管理员操作 | 执行与核验 |
| --- | --- |
| 关闭自动续签 | 二次确认后暂停 1 小时，继续使用原证书。叶证书或根证书剩余不足 2 小时、报告失效或无法确认入口时禁止暂停。到时恢复自动管理，重启入口也使用默认自动设置 |
| 提前开启 | 在暂停期间重新打开开关，调度端恢复 Caddy 的正常策略并验证 TLS 连接 |
| 立即续签 | 修复存储或网络故障后点击，尝试换发叶证书并恢复自动管理。核对同一根证书、IP、更新后的叶证书和实际运行模式。两次请求至少间隔 5 分钟 |

**执行条件**　使用当前版本的调度端源码和镜像，配置 `WORKER_URL` 为该入口的私网 HTTPS 地址，保留原有 `ops/worker-lan.env`、`ops/worker-lan-root.crt` 和证书卷。确保调度 Mac 的每分钟体检任务已启用。缺少时使用普通登录用户执行 `node ops/local-watch.mjs install`。宿主机核对本地 Docker、容器、挂载、配置和运行时策略。定制配置或无法核验的入口仅供查看，管理页不会覆盖它们。容器管理端口保持在容器内，调度器没有宿主机 Docker socket。

**确认结果**　管理员提交后，页面依次显示排队、执行和回传结果。等待执行及领取后的处理各限 2 分钟。请求超时或确认时报告发生变化，请先核对新报告，避免重复提交。在「操作日志 → 审计记录」按 `certificate-actions` 筛选操作。体检服务只执行固定的三种请求和到期恢复，不接受命令文本或任意地址。

**排查告警**

- 「最近一次续签成功」表示当前叶证书与续签日志相符。「续签模式待核对」表示调度 Mac 尚未确认 Caddy 的实时控制设置。此时暂停及手动续签不可用，已有的 Caddy 自动续签可继续运行。不要仅因这一提示重新签发证书或重置根证书。
- rc.88 至 rc.100 的文件传输路由改变了专用入口模板，旧体检脚本仍校验先前的模板摘要。请将调度 Mac 的体检脚本和项目更新至同一修复版本，核对挂载的 `ops/Caddyfile.worker-lan`，再等一个体检周期。仅更新调度容器无法替换宿主机脚本。自定义的入口须由维护人独立核实，平台不会覆盖。
- 主动切换续签模式或手动换证时，Caddy 热重载可能使个别连接短暂中断。先核实新心跳和操作回执，避免重复提交。日常自动续签无需点击「立即续签」。

- 「调度端运行正常」但 Docker 与体检脚本版本不同，通常是宿主机先更新源码，容器仍运行原镜像。核对版本与升级记录，完成部署后等下一轮体检。体检另行比对运行中的 4310 和 9443 两个握手版本，核对证书并要求专用入口的首页和管理状态接口都返回 404。若两个入口版本不同，检查 Caddy 是否转至正确的调度端。签发接入包时仍要求脚本版本与调度端一致。
- 报告超过 3 分钟或控制台断线时，页面会标记数据失效并停用操作。使用 `node ops/local-watch.mjs check` 只读核对体检、调度服务和局域网入口。刷新按钮仅重新读取最近报告。
- 找不到当前叶证书的续签日志时，先核对是否刚首次签发或日志已轮转。采集器从容器近 14 天的最后 1000 行日志提取对应 IP 的事件，与同一入口上次的摘要合并，保留最多 32 条。日志缺失不能证明续签成功或失败。
- 最新续签失败、叶证书或中间证书剩余不超过 1 小时、根证书剩余不超过 30 天、连接或信任异常时，查看集群概览和证书页。先在 Docker Desktop 的 `clawpool-worker-lan → edge → Logs` 核对错误，检查系统时间、私网地址、磁盘空间及证书卷权限。请勿删除卷或跳过证书校验。根证书过期或需要更换时，应安排信任轮换。
- 开发验收可执行 `node qa/caddy-control.mjs`。该脚本需要本机已缓存 `caddy:2-alpine`，在临时容器和独立卷上验证暂停、到时恢复、重启、失败回退和换证，不触碰运行中的入口。

## 命令范围

也可直接运行 `node ops/docker-stack.mjs` 加相同参数。以下命令复用仓库内的 Compose 项目名和端口，适用于默认部署。使用自定义项目名、额外 Compose 文件、Caddy 或其他入口覆盖配置的环境，请继续用[原部署命令](../ops/README.md)管理对应项目。

| 参数 | 执行动作 |
| --- | --- |
| `check` 或 `check 组名` | 用占位值执行 Compose 配置解析，检查镜像引用、构建目录、固定端口、可写持久卷和只读配置文件。不会加载部署环境文件、下载镜像或测试运行状态 |
| `pull all` 或 `pull 组名` | 从模板提取镜像，用 Docker 拉取并输出本机镜像 ID。控制端拉取 Dockerfile 中的 Node 基础镜像。全量下载含 LiteLLM，需预留磁盘和带宽 |
| `build pool` | 按仓库 Dockerfile 构建本机 `clawpool-pool` 镜像。其他组使用上游已发布的镜像 |
| `up 组名` | 读取该组部署配置，启动或更新该组并等待检查通过。控制端会按当前源码构建。不会自动启动其他组 |
| `offline pool` | 验证本机控制端镜像后直接启动，不构建、不拉取。只适用于控制端 |
| `status 组名` | 只读核查容器、发布端口、健康检查和下表中的服务响应。可独立重复执行 |

`up` 和 `status` 必须指定单个组。Docker 无法连接、服务缺失、端口不符、健康状态异常或探测失败时以非零状态退出。检查会拒绝模板以外的额外发布端口。仅在容器内声明、未发布到宿主机的端口不计入检查。启动失败可能已有部分容器在运行，脚本不会自动清除容器和数据卷。可用原 Compose 命令的 `ps`、`logs` 在受控终端排查，避免公开配置或日志中的密钥。

| 组 | 服务与使用前提 | 运行时检查 |
| --- | --- | --- |
| `pool` | [控制端](../ops/compose.yaml)，先生成 `ops/server.env` | 本机 `/healthz` 和容器内认证的 `/api/readiness`，核对控制端版本、非演示模式并显示登记数与自动检查结论。管理员令牌留在容器内 |
| `redis` | [Redis](../connectors/compose.yaml)，仅限可信开发主机 | 宿主机 6379 可连接，容器内 Redis 返回 `PONG` |
| `temporal` | [Temporal 1.11.0 开发服务器](https://hub.docker.com/r/temporalio/temporal/tags)，通过命名卷保存工作流历史，仅供本机开发测试 | 宿主机 7233 和 UI 端口 8233 可连接，容器内 CLI 能查询 `default` 命名空间 |
| `monitor` | [Prometheus 与 Grafana](../observability/compose.yaml)，需要正在运行的 Docker 控制端 | Grafana 的 `/api/health` 数据库状态正常。Prometheus 容器内执行即时查询，要求 ClawPool 采集成功且 45 秒内有槽位指标 |
| `gateway` | [LiteLLM 与 PostgreSQL](../observability/gateway.yaml)，需配置上游密钥 | 数据库容器健康，网关 [readiness](https://docs.litellm.ai/docs/proxy/health) 同时报告 `healthy` 和 `connected`。不调用付费模型 |
| `remote` | [RustDesk Server OSS](../ops/rustdesk.yaml)，需显式指定本机 IPv4 和客户端可达地址 | 先启动 hbbs，再启动 hbbr。核查本机 TCP 21115、21116、21117 和 UDP 21116 端口映射。公网可达性、UDP 通信和远控授权会话须从客户端验证 |

`status pool` 返回成功表示控制端及其认证 API 可用。即使所有容器都在运行，尚未接入 Mac 或 Worker 版本与控制端不一致时，设备自动检查仍会显示未通过。请在「节点管理 → 接入诊断」核对各机最近一次心跳的版本。若有版本差异，按[执行机升级说明](worker-quickstart.md)更新对应的 Mac。上线前请完成[投产验收](acceptance.md)，用真实节点试单并核查工作结果。

## 选择需要的附加服务

**连接器**可选 Redis 或 Temporal。按[连接器说明](../connectors/README.md)准备受限集成和连接器环境文件。两个开发服务仅绑定本机，没有配置访问控制。以下两组命令任选其一，在独立终端启动对应的 Node.js 连接器。

```sh
npm run docker:stack -- up redis
npm --prefix connectors run bull:worker
```

```sh
npm run docker:stack -- up temporal
npm --prefix connectors run temporal:worker
```

企业已有托管服务时直接使用其地址和认证。服务检查不会向队列写入业务任务，需另行提交样例并查收结果。

**更新附加服务**请预留短暂维护时间。每次显式执行 `up monitor` 都会重新创建 Prometheus 和 Grafana，使通过文件挂载的配置和采集令牌重新加载。已有 Grafana 管理员密码仍需在 Grafana 中修改。`up gateway` 先等待数据库就绪，再重新创建 LiteLLM 加载配置，不强制重建数据库。两组均保留命名数据卷。仅查询运行状态时请用 `status`。

**监控**首次部署运行以下初始化命令。将生成的 `observability/monitor.env` 里的 `METRICS_TOKEN` 与 `ops/server.env` 对齐，每个文件中只保留一份。详见[监控凭据与网络配置](../observability/README.md)。若新增或修改了控制端令牌，在维护时间执行 `up pool` 使其生效。

```sh
node --env-file=ops/server.env observability/setup.mjs monitor
```

```sh
npm run docker:stack -- up monitor
npm run docker:stack -- status monitor
```

**模型网关**首次执行 `node observability/setup.mjs gateway`，在本机编辑 `observability/gateway.env` 填写上游密钥，再启动。按[网关说明](../observability/README.md)为节点签发专用虚拟密钥并配置 OpenClaw。网关健康检查无法证明上游模型额度或权限可用。

```sh
npm run docker:stack -- up gateway
npm run docker:stack -- status gateway
```

**远程协助**请将示例地址换成授权网络中本机实际 IPv4 和客户端可达的 DNS 名称。只在获准的网络开放所需端口，按[远程协助](remote.md)核验并分发服务端公钥。客户端仍需单独安装、配置和授权。

```sh
export RUSTDESK_HOST=remote.example.com
export RUSTDESK_BIND=10.1.2.3
npm run docker:stack -- up remote
npm run docker:stack -- status remote
docker compose -f ops/rustdesk.yaml cp hbbs:/root/id_ed25519.pub ops/remote-server.pub
```

暂停时按该组原 Compose 命令运行 `stop`，例如 `docker compose -f ops/compose.yaml stop pool`。监控和网关需保留对应的 `--env-file`，远程协助需保留以上地址变量。不要删除数据库、监控数据或远程服务身份卷。

## 面向内网的离线安装包

**给另一台 Mac 的执行机包**适用于 Apple 芯片、Node.js 24.2+ 和已配置智能体的 OpenClaw。每个包绑定节点 ID、调度器私网地址和内部 CA。智能体和共享并发由执行机本地授权和接入后的调度设置共同决定。默认不打开运维写权限。RustDesk 保持独立的签名应用，首次运行可选择安装，已安装时不替换。首次初始化默认逐次确认。经批准的企业设备可在本机明确选择[无人值守连接](remote.md#受管-mac-的无人值守连接)，独立固定密码只在 RustDesk 内设置。已有客户端配置请在 RustDesk 设置中核对。安装向导提供系统权限页面入口，无法代替机主同意。

管理员在 Git 源码目录预备一次材料，使用上述 9443 入口和 [RustDesk 服务](remote.md)。把 RUSTDESK_BIND 和 RUSTDESK_HOST 写入私有的 ops/rustdesk.env，二者均为同一个调度端私网 IPv4。导出服务公钥至 ops/remote-server.pub。准备 [RustDesk 1.5.5 ARM64 原版镜像](https://github.com/rustdesk/rustdesk/releases/tag/1.5.5)，置于 dist/RustDesk/rustdesk-1.5.5-aarch64.dmg。按[源码指南](opensource.md)检出 RustDesk，再获取它锁定的 hbb_common。也可用第二个参数指定已在本地的 hbb_common Git 仓库。

```sh
git -C upstream/src/rustdesk submodule update --init libs/hbb_common
node ops/bundle-mac.mjs mini-01
```

从已提交的源码构建。只把 dist 下对应的设备 ZIP 交给目标机，另行核对 SHA-256 和 CA 指纹。在目标机上解压，双击「开始安装.command」逐项确认。首次接入码从控制台另行签发。单独执行 `./开始安装.command --check` 仅验包。系统公证检查可能需要联网。请勿转发已登记的目录。该私有 ZIP 附 RustDesk 许可及对应版本的主项目和 hbb_common 源码。面向组织外分发前，还需核对完整的对应源码、依赖、版权和其他许可要求。

**给调度端的镜像包**适用于已运行上述全部服务的 Docker 主机。执行 `node ops/offline-images.mjs export` 生成 dist/ClawPool-Docker-Offline。执行 `node ops/offline-images.mjs verify` 核对 9 个镜像、摘要和 6 个项目的 Compose 覆盖文件。RustDesk 的 `hbbs` 和 `hbbr` 共用一个镜像，所以 9 个镜像可运行表中的 10 个容器。恢复时使用同架构 Docker 和同版控制端源码，按离线目录内 README 操作。该目录不含数据库卷、真实环境文件、证书和桌面应用，不能代替业务备份。两类私有安装包均不得发布到公共 Release。
