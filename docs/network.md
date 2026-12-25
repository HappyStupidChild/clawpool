# 从第一台 Mac mini 接到多地办公网络

局域网与公网要同时接入，请使用[混合部署](mixed.md)。控制端只需一台。每台 Mac 在本地运行 OpenClaw 和一个 Worker，主动向控制端领取任务。门店、分公司和家庭网络里的 Mac 可以共用一个出口 IP，无需在这些 Mac 上开放任何入站端口。请勿把 OpenClaw Gateway 或桌面共享端口映射到公网。

| 环境 | 建议入口 | 控制端对外端口 |
| --- | --- | --- |
| 同机验证 | `http://127.0.0.1:4310` | 无 |
| 同一办公室 | 内网域名和内部 CA | 仅办公网 TCP 443 |
| 多地办公，已有企业 VPN | VPN 内可解析的私有域名 | 仅 VPN 网段 TCP 443 |
| 异地节点无法接入 VPN | 专用公网域名和自动签发的 HTTPS 证书 | TCP 80 和 443，管理台仍留在本机 |

## 1. 先选定入口

所有命令在仓库或执行机包的根目录执行。假设调度器已有 Docker Compose 和 Node.js 24.2 以上版本，每台执行机已安装相同版本的执行机包、Node.js 24.2 以上版本以及配置好的 OpenClaw。先用一台节点验证网络和权限，再批量开通。已有调度器直接沿用原数据库和 `ops/server.env`，不要重复初始化。演示模式不接受真实节点。

**接入地址填调度器的 Worker 站点根地址。** 例如 `https://workers.example.com`。实际使用时换成企业域名或内网地址，保留端口，去掉路径。不要填写执行机自己的 IP、手机管理入口、应用入口或 OpenClaw Gateway。已有代理升级时，请同步更新控制端和 Worker 路由，确认新的预检路径已生效后再分发执行机包。

### A. 同机验证

在控制端运行以下命令，浏览器访问 [本机管理台](http://127.0.0.1:4310)。执行机与控制端同机时可共用此地址。其他 Mac 上的 127.0.0.1 指向它们各自的本机。

```sh
node ops/init.mjs http://127.0.0.1:4310
docker compose -f ops/compose.yaml up -d --build
curl --fail http://127.0.0.1:4310/healthz
```

### B. 内网或企业 VPN

给调度器分配稳定的内网地址，在企业 DNS 中建立对应记录。异地设备先连 VPN，确认该域名在 VPN 内解析正确，且访问策略允许到控制端的 TCP 443。下例中的地址需替换成控制端实际拥有的 IPv4 地址。模板在该地址提供管理台及完整 API，请在防火墙中限制访问来源。

```sh
export CLAWPOOL_DOMAIN=pool.example.com
export CLAWPOOL_BIND_IP=10.1.2.3
node ops/init.mjs "https://$CLAWPOOL_DOMAIN"
docker compose -f ops/compose.yaml -f ops/tls.yaml up -d --build
docker compose -f ops/compose.yaml -f ops/tls.yaml ps
```

Caddy 正常启动后，只复制下面的**公有根证书**。用企业可信渠道发给各台 Mac，在另一条可信渠道核对 SHA-256 指纹。CA 私钥仅保存在控制端。

```sh
docker compose -f ops/compose.yaml -f ops/tls.yaml cp caddy:/data/caddy/pki/authorities/local/root.crt ops/root.crt
openssl x509 -in ops/root.crt -noout -fingerprint -sha256
curl --fail --cacert ops/root.crt "https://$CLAWPOOL_DOMAIN/healthz"
```

控制端位于运营商 NAT 后面，且没有可控的入站端口时，优先使用已有 VPN 或带公网 IP 的受管服务器。仅修改 DNS 不能让外部节点连进 NAT。控制端及执行机都在可互通的 VPN 中时，无需路由器入站转发。

### C. 多地直连公网

1. 选用企业控制的真实域名，例如 `workers.example.com`。设置 A 记录指向服务器公网地址。仅在 IPv6 路径和防火墙都配置正确时添加 AAAA 记录。
2. 在防火墙开放到 Caddy 的 TCP 80、443。控制端在可控路由器后面时，将这两个端口转发到它的固定内网 IP。不要转发 4310。可在企业网关对工作接口增加速率限制，尤其关注接入接口，确保不影响证书验证。若已有反向代理占用这两个端口，请先由网络管理员合并代理规则。
3. 以公网模板启动。它和内网的 `ops/tls.yaml` 二选一。启动后检查自动签发证书的结果。证书签发期间请勿反复删除卷或反复重建部署。

```sh
export CLAWPOOL_DOMAIN=workers.example.com
node ops/init.mjs "https://$CLAWPOOL_DOMAIN"
docker compose -f ops/compose.yaml -f ops/wan.yaml up -d --build
docker compose -f ops/compose.yaml -f ops/wan.yaml ps
docker compose -f ops/compose.yaml -f ops/wan.yaml logs --tail=50 caddy
```

[公网代理规则](../ops/Caddyfile.wan)仅转发五个 HTTPS POST 路径，分别用于预检、一次性接入、心跳、领取和回传。页面、管理 API、指标、应用接口、集成接口和 `/healthz` 均不公开。TCP 80 用于证书验证及 HTTP 跳转，节点始终直接使用 HTTPS。**请在外部网络进行下列无凭据验证。** 第一条命令应返回 HTTP 200 和包含 `"service":"ClawPool"`、`"purpose":"worker"`、`"version"` 的 JSON，后两条依次应返回 404 和 401。

```sh
curl --fail --silent --show-error -H 'Content-Type: application/json' \
  -d '{}' https://workers.example.com/api/worker/hello
curl -sS -o /dev/null -w '%{http_code}\n' https://workers.example.com/api/state
curl -sS -o /dev/null -w '%{http_code}\n' -H 'Content-Type: application/json' \
  -d '{}' https://workers.example.com/api/worker/claim
```

预检只发送空对象，不需要接入码或令牌，不会注册节点或执行任务。内网 CA 部署使用 `--cacert ops/root.crt` 并换成对应的内网地址。上面 B 方案的完整 API 在无凭据访问 `/api/state` 时应返回 401，专用 Worker 入口返回 404。即使预检成功，也请通过可信渠道核对目标地址、证书和版本。

管理员在调度器本机访问 [管理台](http://127.0.0.1:4310)。远程管理可通过已有的受控 SSH 路径，在管理员电脑运行以下命令，将地址换为真实管理主机，并核对 SSH 主机指纹。保持终端打开，浏览器访问 [隧道中的管理台](http://127.0.0.1:14310)。关闭终端即断开隧道。

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:14310:127.0.0.1:4310 admin@management.example.com
```

建议使用最新受支持的 Docker 版本，并在主机及网络边界核实 4310 不能被外部访问。参考 [Docker 端口发布说明](https://docs.docker.com/engine/network/port-publishing/)、[Caddy 自动 HTTPS](https://caddyserver.com/docs/automatic-https) 和 [SSH 本地端口转发](https://man.openbsd.org/ssh.1)。

## 2. 批量签发一次性接入码

1. 用 `ops/server.env` 中的 `ADMIN_TOKEN` 登录管理台，选择「接入设备」。每批共用入口和证书方式，每台 Mac 只需一个 Worker。默认「连接后勾选」，无需预先知道这些 Mac 的智能体、标签或并发。
2. 输入 1 到 100 个节点 ID，或用「批量编号」生成 `mini-01` 到 `mini-30`。ID 长度上限为 64，以英文字母或数字开头，可包含下划线和短横线。去重时忽略大小写，兑换时须与签发的大小写完全一致。可逐台填写设备名称，例如「上海 · 客服 01」。名称最长 64 个字符，允许重名和留空。勾选时请同时核对节点 ID。
3. 点击「预览并核对」。此步不会签发或更换任何码。移除已登记、原设备占用、静态配置及已退役的 ID，再次预览。新节点和过期码可以签发。覆盖仍然有效的码需要额外确认，确认签发后旧码立即失效。
4. 确认签发后，分开交付每台设备的单行接入配置和独立的 32 位接入码。接入码仅展示一次，有效期 30 分钟，每台只能兑换一次。使用企业密钥分发系统，勿向执行机发送管理员凭据、整批接入码或其他设备的配置。关闭窗口后，可在「接入批次」查看新批次进度和配置差异，无法从历史中取回明文码。

5. 在 RC63 或更新的执行机控制台导入配置，核对本机建议并授权接单范围。启动 Worker 后，管理员在「接入跟踪」点「勾选接单设置」可直接打开这台 Mac 上报的成员清单。也可稍后从「节点管理 → 设备详情」进入。清单不完整、过期或设备离线时，先按提示检查设备。按中文名称、ID 或模型筛选，点「选中匹配且已允许的成员」只追加匹配的本机授权成员，已勾选的其他项会保留。注意筛选外的已选数量，重名成员请核对 ID。最后选择整机共享并发，确认前即便设备在线也不会接单。
6. 提交前系统会重新读取登记和授权清单。成员、名称或授权已变化时请关闭后重新勾选。若提交结果未返回，系统会再次读取保存的成员和并发目标，不会自动重发。可在「设备详情 → 接入配置」核对实际结果。
7. 查看「调度生效范围」和并发目标。待授权成员已在本机清单中，已托管的项目可通过「扩展接单授权」处理，其余在原机「执行机控制台.command」确认。未上报的指定成员需核对该 Mac 的 OpenClaw 清单和设备指定名单。分组、集群限制和动态降载仍会影响实际并发。登记后才新增的智能体需单独加入指定名单。

**预设配置**　已知部署配置或使用旧 Worker 时，可在签发前切换至「预设配置」。同批共用智能体 ID、标签和默认并发，无需连接后再确认，已有权限满足即可接单。如已有设备上报智能体，在接入表单中展开「从已有设备选择智能体 ID」可按中文名和 ID 勾选，也能手动填写其他 ID。这里只会填入接入配置。目标 Mac 上的实际清单和本机授权仍须在该机核对。

### 接入后在哪里查看和修改

管理员打开「设备详情 → 接入配置」，对照三列信息。

- **签发预期**保留当时填写的智能体 ID、能力标签和本机默认并发。已调整过的设备优先显示「当前预期」。展开「查看原签发预期」可核对原记录，点「接入批次」可按设备 ID 查看历史。
- **最近心跳**显示执行机本次上报的智能体、标签和并发。名称取自当前 OpenClaw 探测结果。设备离线时请留意上报时间。
- **调度生效范围**显示控制端再按单机、分组、集群策略、智能体暂停状态和自动降载计算的结果。点「编辑设备设置」「调整并发」「集群与分组策略」修改，核对保存后的结果。中文名旁括号内的 ID 用于派单。单个智能体可在「管理智能体」里调整。

修改执行机本机授权、标签或并发前，先在控制端暂停接单并等待运行中的任务结束，在目标 Mac 上打开「执行机控制台.command」，保存并重载后再核对新心跳。控制端入口显示当前公布的地址，签发记录未保存原地址和证书。已登记的执行机要迁移到同一调度端的新入口，使用「配置执行机.command」。核对通过后再恢复接单。

### 处理接入差异

设备新增智能体后出现「智能体与签发预期不同」，表示当前 Worker 上报的接单成员 ID 与登记时预设的名单不同。显示名变化或列表顺序变化不会触发提醒。

1. 在「设备详情 → 接入配置」点击提示旁的「更新预期」。也可在接入批次中点击「核对接入差异」。
2. 先查看该 Mac 上新增和移出的 ID。若从 `main` 增至 `main、qc` 符合计划，只勾选「智能体」并确认。标签和默认并发各自核对，未勾选的差异会继续提醒。签发时没有预设的设备，开通后可用「设置核对预期」一次确认全部三项。
3. 若上报有误，请从原机「执行机控制台.command」核对 Worker 授权和配置。要限制实际接单成员或并发，请使用设备设置和调度策略。更新预期不会更改派单权限，无法解除暂停、策略限制或其他异常。
4. 确认后仅本次登记生效。无需重发接入码，原批次和同批其他设备保持不变。可点「恢复签发预期」撤销本次登记上的全部调整。后续再发生变化会重新提示。

只有正式环境管理员可操作。设备需要在线，提交时会重新核对登记、上报和预期版本，数据变化请刷新后再确认。

### 自动化签发

只在管理网络中使用管理员 Bearer 令牌，按顺序调用两个接口。保留 ID 顺序，核验预览返回的 `items` 后，使用响应中的 `revision`。以下是两台新设备的示例请求体。

`POST /api/invitations/preview`

```json
{"ids":["mini-01","mini-02"],"expected":{"agents":["main","research"],"tags":["web"],"slots":2}}
```

`POST /api/invitations`

```json
{"ids":["mini-01","mini-02"],"expected":{"agents":["main","research"],"tags":["web"],"slots":2},"revision":"替换为预览返回值","confirm":true,"replace":false}
```

可选的 `expected` 用于核对设备首次上线及后续心跳，不会写入远端配置或授予权限。若填写，两个请求须保持一致。预览里有 `active` 时，仅在确认覆盖这些有效接入码后使用 `replace:true`。遇到 `registered`、`bound`、`static` 或 `retired` 时先剔除冲突项并重新预览。HTTP 409 时重新读取状态并核对，勿自动重试签发。旧客户端仅传 `ids` 的兼容接口没有预览保护，可能直接替换有效码。

签发成功的响应含 `batchId` 和 `invitations`。每项有 `id`、`code`、毫秒时间戳 `expiresAt` 和本次签发标识 `inviteId`。禁止记录整个响应。升级前尚未兑换的有效码保留原到期时间，可继续使用。旧码没有历史批次，可从管理员的 `/api/state` 查看待登记状态。

### 换班后核对进度

「接入设备 → 接入批次」按最新签发顺序显示批次。输入完整节点 ID 可查这台 Mac 的所有批次。进入批次后可以按状态和部分 ID 过滤，点击「刷新进度」更新。列表只记录签发人、时间、目标 ID、设备名称、配置预期和非凭据的关联标识，设备状态按查询时的回传计算。接入码不可找回。

| 状态 | 处理方式 |
| --- | --- |
| 待登记、已过期 | 检查是否已交给对应执行机。仅在需要时重新签发 |
| 等首次心跳 | 在原机检查配置是否保存、Worker 窗口是否仍在运行。若仅丢失了登记响应，按下方指引核对后处理 |
| 已离线 | 检查设备电源、网络和 Worker 进程，核对最后心跳时间 |
| 需核对 | 检查本机实际授权的智能体、标签和并发，或根据原因排查网关、回传积压、暂停及调度策略 |
| 已就绪 | 当前接入检查通过。接入正式业务前还需完成[投产检查和试单](acceptance.md) |
| 已失效 | 本次登记已被替换、撤销或经灾备隔离。请查询较新的批次 |

从 `WORKER_TOKENS` 移除旧静态节点后，只要仍有设备绑定记录，签发预览就会提示「原设备占用」。请为新 Mac 分配新 ID。反过来，将同名静态节点加入配置并启动调度器时，尚未兑换的动态码会被撤销，以后移除静态配置也不会恢复旧码。

## 3. 在执行机兑换和启动

在运行 OpenClaw 的普通用户下，双击「接入或启动执行机.command」，粘贴本机的单行接入配置。核对地址、证书、ID 和权限，单独输入 `yes` 执行只读预检，检查 OpenClaw、Gateway、指定智能体及 Worker 入口。通过后才粘贴本机接入码。已有本机配置时直接输入原节点 ID 启动。

只想先验收环境时，运行 `node ops/onboard.mjs --check` 并按提示粘贴单行配置。此模式在读取接入码之前结束。若已有企业自动化，可直接使用以下手工命令，`ops/enroll.mjs` 直接兑换，不包含前述预检。

```sh
node --version
openclaw gateway status
openclaw agents list
node ops/enroll.mjs --url https://workers.example.com --id mini-01 --agents main,research --tags web --slots 2
node --env-file=ops/mini-01.env worker.mjs
```

**如果使用内网 CA**，改用以下两行。兑换时和启动时均需指定已核对指纹的根证书。使用公网受信任证书时不要附加内部 CA。

```sh
node ops/enroll.mjs --url https://pool.example.com --id mini-01 --agents main,research --tags web --slots 2 --ca ops/root.crt
NODE_EXTRA_CA_CERTS="$PWD/ops/root.crt" node --env-file=ops/mini-01.env worker.mjs
```

无人值守部署可让企业密钥工具通过标准输入管道提供本机单行接入码。若使用已挂载的私有临时文件，使用如下重定向，完成后由密钥系统回收临时文件。不要把明文码写入命令行、日志或仓库。

```sh
node ops/enroll.mjs --url https://workers.example.com --id mini-02 --agents main --slots 2 < /run/secrets/mini-02-code
```

兑换只生成 `ops/<id>.env`，权限为 600，遇到同名文件会停止。Worker 运行并汇报心跳后节点才会显示在线。先派发一个无副作用的固定节点任务，确认结果、路由和费用。需要登录自启时参考[部署说明](../ops/README.md)。更多并发及权限设置见 [Worker 指南](worker.md)。

## 4. 常见问题

| 现象 | 处理 |
| --- | --- |
| 预检未识别入口 | 核对 HTTPS 根地址和端口。用空对象 POST 到 `/api/worker/hello`，检查是否收到预期 JSON。演示环境返回 403。旧版控制端或遗漏预检路径的反向代理需要先升级 |
| 签发中断，无法确定结果 | 先看「接入批次」和最新登记状态。确认尚未兑换且确需替换时，再重新预览和签发 |
| 接入码已过期或输入错误 | 核对 ID 大小写和 30 分钟有效期。未注册的节点可重新签发，旧码随即失效 |
| 网络中断，设备显示已登记但配置丢失 | 先找 `ops/<节点ID>.env`。若从未上线且确实未保存配置，管理员核实后选择「撤销未上线登记」，再重新签发。已上线的动态节点需要先暂停、排空并按设备管理流程处理。不要复制其他节点令牌 |
| 提示配置文件已存在 | 核对能否直接使用本机已有配置。不要随意覆盖或删除生产凭据 |
| HTTPS 校验失败 | 检查系统时间、DNS、证书域名和根证书指纹。不要禁用 TLS 校验 |
| 同一办公室访问公网域名失败 | 检查路由器是否支持 NAT 回环。也可用内网 DNS 将相同域名解析到代理的内网地址 |
| 公网访问管理台返回 404 | 这是预期结果。请从控制端本机或 SSH 隧道进入 |
