# 从第一台 Mac mini 接到多地办公网络

局域网与公网要同时接入，请使用[混合部署](mixed.md)。控制端只需一台。每台 Mac 在本地运行 OpenClaw 和一个 Worker，主动向控制端领取任务。门店、分公司和家庭网络里的 Mac 可以共用一个出口 IP，无需在这些 Mac 上开放任何入站端口。请勿把 OpenClaw Gateway 或桌面共享端口映射到公网。

| 环境 | 建议入口 | 控制端对外端口 |
| --- | --- | --- |
| 同机验证 | `http://127.0.0.1:4310` | 无 |
| 同一办公室 | 内网域名和内部 CA | 仅办公网 TCP 443 |
| 多地办公，已有企业 VPN | VPN 内可解析的私有域名 | 仅 VPN 网段 TCP 443 |
| 异地节点无法接入 VPN | 专用公网域名和自动签发的 HTTPS 证书 | TCP 80 和 443，管理台仍留在本机 |

## 1. 先选定入口

所有命令在仓库根目录执行。假设调度器已有 Docker Compose 和 Node.js 24.2 以上版本，每台执行机已安装相同版本的执行机包、Node.js 24.2 以上版本以及配置好的 OpenClaw。先用一台节点验证网络和权限，再批量开通。已有调度器直接沿用原数据库和 `ops/server.env`，不要重复初始化。演示模式不接受真实节点。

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

[公网代理规则](../ops/Caddyfile.wan)仅转发四个 HTTPS POST 路径，分别用于一次性接入、心跳、领取和回传。页面、管理 API、指标、集成接口以及健康检查均不公开。TCP 80 用于证书验证及 HTTP 跳转，节点始终直接使用 HTTPS。**请在外部网络进行下列无凭据验证。** 两次探测依次应返回 404 和 401，其他结果需要先排查代理路由和证书。

```sh
curl -sS -o /dev/null -w '%{http_code}\n' https://workers.example.com/api/state
curl -sS -o /dev/null -w '%{http_code}\n' -H 'Content-Type: application/json' \
  -d '{}' https://workers.example.com/api/worker/claim
```

管理员在调度器本机访问 [管理台](http://127.0.0.1:4310)。远程管理可通过已有的受控 SSH 路径，在管理员电脑运行以下命令，将地址换为真实管理主机，并核对 SSH 主机指纹。保持终端打开，浏览器访问 [隧道中的管理台](http://127.0.0.1:14310)。关闭终端即断开隧道。

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:14310:127.0.0.1:4310 admin@management.example.com
```

建议使用最新受支持的 Docker 版本，并在主机及网络边界核实 4310 不能被外部访问。参考 [Docker 端口发布说明](https://docs.docker.com/engine/network/port-publishing/)、[Caddy 自动 HTTPS](https://caddyserver.com/docs/automatic-https) 和 [SSH 本地端口转发](https://man.openbsd.org/ssh.1)。

## 2. 批量签发一次性接入码

用 `ops/server.env` 中的 `ADMIN_TOKEN` 登录管理台。进入「接入设备」，一次填写 1 到 100 个互不重复的 ID，例如 `mini-01` 和 `mini-02`。已在 `WORKER_TOKENS` 中静态配置的节点不需要再次登记。

每台设备收到独立的 32 位接入码，绑定大小写一致的 ID，30 分钟内可兑换一次。请通过企业密钥分发系统仅向对应设备交付它的接入码。不要把管理员凭据、整批接入码或其他机器的配置传到执行机。自动化部署可从管理网络调用 `POST /api/invitations`，使用管理员 Bearer 令牌并提交 `{"ids":["mini-01","mini-02"]}`。返回的 `invitations` 数组包含每台设备的 `id`、`code` 和毫秒时间戳 `expiresAt`。

## 3. 在执行机兑换和启动

在运行 OpenClaw 的普通用户下核实实际 Agent ID。以下命令以公网入口为例。粘贴本机接入码时终端隐藏输入，按回车完成。换成同机地址也可以在一台电脑上验证。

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
| 接入码已过期或输入错误 | 核对 ID 大小写和 30 分钟有效期。未注册的节点可重新签发，旧码随即失效 |
| 网络中断，设备显示已登记但配置丢失 | 确认旧 Worker 不再执行，管理员暂停、排空并注销动态节点，再用新的节点 ID 签发。不要复制其他节点令牌 |
| 提示配置文件已存在 | 核对能否直接使用本机已有配置。不要随意覆盖或删除生产凭据 |
| HTTPS 校验失败 | 检查系统时间、DNS、证书域名和根证书指纹。不要禁用 TLS 校验 |
| 同一办公室访问公网域名失败 | 检查路由器是否支持 NAT 回环。也可用内网 DNS 将相同域名解析到代理的内网地址 |
| 公网访问管理台返回 404 | 这是预期结果。请从控制端本机或 SSH 隧道进入 |
