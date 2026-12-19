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

## 先验证入口，再签发接入码

在内网和异地各选一台执行机，使用对应命令发送空对象。内网先通过另一条可信渠道核对根证书指纹。以下命令不会登记设备，不需要任何令牌或接入码。

```sh
# 内网或 VPN
curl --fail --silent --show-error --cacert ops/root.crt -H 'Content-Type: application/json' \
  -d '{}' https://10.1.2.3:9443/api/worker/hello

# 公网
curl --fail --silent --show-error -H 'Content-Type: application/json' \
  -d '{}' https://workers.example.com/api/worker/hello
```

两侧均应返回 HTTP 200 和包含 `"service":"ClawPool"`、`"purpose":"worker"`、`"version"` 的 JSON。版本应与调度器一致。核对地址和证书，预检只验证入口，不能单凭相同的版本号判断两侧属于同一调度器。

- 从两个网段分别访问 `GET /api/state`，均应为 404。向 `/api/worker/claim` 发送不带令牌的空 JSON POST，应为 401。不要跳过证书校验。旧部署升级时同步更新控制端及 `ops/Caddyfile.mixed`，保留 `default_sni` 设置，以便按 IP 访问的执行机取得内网证书。
- 在同一管理台选择「接入设备」，按两个入口分别建批，填写互不重复的 ID。内网选「局域网或 VPN」并启用内部 CA，公网选「跨网 HTTPS」并使用系统信任的证书。地址填上表中的站点根地址，不带 `/api/worker/hello`。点击「预览并核对」，移除冲突节点，确认是否需要替换有效码后再签发。详见[批量接入说明](network.md)。
- 各台 Mac 双击「接入或启动执行机.command」，粘贴本机单行配置，完成只读预检后再输入对应接入码。管理员从「接入批次」核对两台设备的实际配置和上线状态，并确认两台都出现在同一个设备列表。分别完成固定节点试单，再验证暂停其中一台后的自动调度。
- 设备更换网络时可在本机使用[配置执行机](worker-management.md)切换同一调度器的 HTTPS 地址。同一台机器无需在不同入口重复登记。
- 两个入口都只提供预检、接入、心跳、领取和回传五个 Worker POST 接口。员工及管理人员需通过企业 VPN 内的受控 HTTPS 入口或[本机隧道](network.md)使用网页，各人使用独立角色令牌。RustDesk 和企业消息回调有独立的配置与授权。
