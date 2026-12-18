# 内网、VPN 和公网同时接入

所有入口都连接同一个控制端和同一份队列。设备数量不按网络划分。执行机只需要能主动访问一个可信 HTTPS 入口。管理员网页默认留在调度器本机。

**已有企业 VPN 或内外网均可访问的域名时**，优先沿用[单域名部署](network.md)。各网段按企业 DNS 解析到可达的反向代理，不需要修改任务或注册协议。下面的双入口模板适合办公室使用内网 IP，异地使用公网域名的情况。

## 首次启动

先确定调度器所用主机、内网固定地址、域名 DNS 和可用的公网转发。示例域名和 IP 均为占位。路由器后的主机将 `CLAWPOOL_EDGE_IP` 设为本机接收转发的内网地址。仅对外转发 80 和 443。9443 仅允许受信任内网或 VPN 访问。没有入站条件的办公室可把控制端放在可达主机，或使用 VPN。

```sh
export CLAWPOOL_DOMAIN=workers.example.com
export CLAWPOOL_PRIVATE_IP=10.1.2.3
export CLAWPOOL_EDGE_IP=10.1.2.3
node ops/init.mjs "https://$CLAWPOOL_DOMAIN"
docker compose -f ops/compose.yaml -f ops/mixed.yaml config --quiet
docker compose -f ops/compose.yaml -f ops/mixed.yaml up -d --build
docker compose -f ops/compose.yaml -f ops/mixed.yaml logs --tail=40 mixed
docker compose -f ops/compose.yaml -f ops/mixed.yaml cp mixed:/data/caddy/pki/authorities/local/root.crt ops/root.crt
openssl x509 -in ops/root.crt -noout -fingerprint -sha256
```

已有 `ops/server.env` 时跳过初始化。使用本项目的任一种代理模板即可，避免多个模板抢占同一端口。使用原生进程的现有部署请先做可恢复快照并安排数据库迁移，Docker 卷与本地数据目录相互独立。禁止同时运行两套控制端。

| 使用者 | 地址示例 | 配置 |
| --- | --- | --- |
| 管理员 | `http://127.0.0.1:4310` | 调度器本机浏览器登录 |
| 内网或 VPN 设备 | `https://10.1.2.3:9443` | 拷贝公有根证书到执行机 `ops/root.crt`，独立核验指纹，选择内部 CA |
| 异地设备 | `https://workers.example.com` | 使用公网受信任证书，选择公有证书模式 |

## 验证

- 从两个网段分别访问 `GET /api/state`，都应为 404。向 `/api/worker/claim` 发送不带令牌的空 JSON POST，应为 401。内网验证用 `curl --cacert ops/root.crt`，不要跳过证书校验。
- 在控制端分别签发接入码，确认两个入口的新机器出现在同一个设备列表。对两台机器分别完成固定节点试单，再验证暂停其中一台后的自动调度。
- 设备更换网络时可在本机使用[配置执行机](worker-management.md)切换同一调度器的 HTTPS 地址。同一台机器无需在不同入口重复登记。
- 公网模板只提供四个 Worker 接口。员工及管理人员需通过企业 VPN 内的受控 HTTPS 入口或[本机隧道](network.md)使用网页，各人使用独立角色令牌。RustDesk 和企业消息回调有独立的配置与授权。
