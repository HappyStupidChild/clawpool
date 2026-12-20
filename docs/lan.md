# 用局域网 IP 接入 Mac mini

适合办公室内可以互相访问的设备。调度器使用 Node.js 24.2+ 和本机的 `openssl`，无需 Docker 和域名。示例中调度器的固定地址是 `192.168.1.50`，请替换为实际地址。可以在「系统设置 → 网络」中查看当前连接的 IP，再由网络管理员保留该地址。

| 访问者 | 入口 | 用途 |
| --- | --- | --- |
| 调度器本机上的管理员 | `http://127.0.0.1:4310` | 管理台、派单及审核 |
| 其他 Mac 上的执行机 | `https://192.168.1.50:9443` | 预检、兑换接入码、心跳、领取任务与回传结果 |

原生部署还可按需[开启手机管理和应用接入](access.md)，默认分别使用 9445 和 9444，启用时改用文档中的双击启动器加载额外配置。不要把 9443 发给手机浏览器或应用平台。

只允许受信任的内网节点访问调度器的 TCP 9443。不要将管理和内网接入端口或 OpenClaw Gateway 转发到公网。执行机只需主动连接调度器。若 Mac 位于不同办公网络，请参考 [异地接入](network.md)。

## 一、启动调度器

在调度器上的 ClawPool 项目根目录执行。前两条命令只需初始化一次。脚本只接受 10.x、172.16 至 172.31 和 192.168.x 网段中的标准 IPv4 地址，不会修改网络设置、钥匙串或防火墙。

```sh
node ops/init.mjs https://192.168.1.50:9443
node ops/lan.mjs 192.168.1.50
node --env-file=ops/server.env --env-file=ops/lan/listener.env server.mjs
```

已有 `ops/server.env` 时跳过第一条，保留现有凭据和数据库。确认文件中的 `WORKER_URL` 与上面的执行机入口一致。若之前通过容器运行，请先安排数据库迁移，原生进程默认使用项目内的 `data/` 目录。不要同时启动两个调度器。

打开 [本机管理台](http://127.0.0.1:4310)，使用 `ops/server.env` 里的 `ADMIN_TOKEN` 登录。关闭服务终端会停止调度器，后续启动只需运行第三条命令。

## 二、分发执行机并登记

1. 向每台 Mac 分发干净的执行机包和 **调度器的 `ops/lan/root.crt` 公有根证书**。用源代码部署时可在已提交最新版本的仓库执行 `node ops/pack-worker.mjs`，分发 `dist/ClawPool-Worker.zip`。禁止分发调度器目录、数据库、`server.env` 和 `server.key`。
2. 将证书放到每台执行机解压后的 `ops/root.crt`。在解压目录运行下方命令，通过另一条可信渠道与调度器生成证书时打印的 SHA-256 指纹逐字核对。无需在系统中安装根证书。

   ```sh
   openssl x509 -in ops/root.crt -noout -fingerprint -sha256
   ```

3. 在目标 Mac 上先确认能连接调度器。下方命令仅发送空对象，不会占用接入码。应返回 `service` 为 `ClawPool`、`purpose` 为 `worker` 的 JSON 和控制端版本。

   ```sh
   curl --fail --silent --show-error --cacert ops/root.crt -H 'Content-Type: application/json' \
     -d '{}' https://192.168.1.50:9443/api/worker/hello
   ```

4. 在调度器管理台点击「接入设备」，选择「局域网或 VPN」，填写执行机可达的根地址 `https://192.168.1.50:9443`，勾选「使用内部 CA」。填写节点 ID，例如 `mini-01` 和 `mini-02`。每台 Mac 使用一个 Worker，可指定多个本机已有的智能体及整机并发上限。配置不同的设备分批接入。
5. 点击「预览并核对」，先移除已登记、静态配置和已退役的 ID。若设备还有有效码，只有确实需要重新发码时才勾选替换。确认签发后，将每台设备的单行配置及接入码分别交给该机操作员，30 分钟内兑换。如本批还有未确认兑换的接入码，点击关闭、按 Esc、检查设备或准备测试任务时会显示离开提醒。数字包含被筛选隐藏的设备。取消后需重新显示接入码。确认离开不会撤销已签发的码，关闭后不能再查看。刷新、退出或切换页面前请先完成交付。详见[批量接入和排查](network.md)。
6. 按[执行机快速入门](worker-quickstart.md)双击「接入或启动执行机.command」，粘贴本机单行配置，核对地址、证书指纹和授权，单独输入 `yes`。等待 OpenClaw、Gateway、指定智能体和网络预检通过后再粘贴接入码。仅验证环境时用 `node ops/onboard.mjs --check`，不会读取接入码或登记。

   若使用命令行直接兑换，以下为手工示例，跳过双击向导的预检。将 `main` 换成本机实际可用的 Agent ID，多项用英文逗号分隔。后续启动仅需最后一行。

   ```sh
   openclaw agents list
   node ops/enroll.mjs --url https://192.168.1.50:9443 --id mini-01 --agents main --slots 2 --ca ops/root.crt
   NODE_EXTRA_CA_CERTS="$PWD/ops/root.crt" node --env-file=ops/mini-01.env worker.mjs
   ```

打开「接入设备 → 接入批次」，确认节点已回传心跳，并逐台核对智能体、标签和并发设置。确认设备在线、可接单后，再发送一个不含敏感数据、无需外部操作的测试任务。真实任务可能产生模型费用。

## 三、排查和证书轮换

- 调度器若提示 `EADDRNOTAVAIL`，请检查机器是否拥有指定的内网 IP。若提示 `EADDRINUSE`，请检查 4310 或 9443 是否已被占用。
- 若预检未通过，检查调度器及执行机版本，核对是否访问了 9443 端口。访问预检接口需使用 POST 和空 JSON 对象，直接用浏览器打开该网址会返回 404。
- 在执行机运行 `curl --cacert ops/root.crt -i https://192.168.1.50:9443/api/state`，正确的工作入口会返回 **HTTP 404**。此端口不提供管理页面。握手失败请检查双方时间、IP、证书有效期和指纹，不要关闭 TLS 校验。
- 服务器证书有效期 90 天，且只适用于签发时的 IP。可运行 `openssl x509 -in ops/lan/server.crt -noout -enddate` 查看过期时间。脚本在签发后删除临时 CA 签名密钥，不会自动续期或覆盖已有的 `ops/lan`。
- 到期前或 IP 变更时，先暂停所有节点并等待在途任务结束。停止调度器，将旧 `ops/lan` 转移到受保护且不纳入版本控制的备份目录。重新运行第二条命令，核对并分发新根证书，重启服务和所有 Worker。IP 变更时同步更新 `ops/server.env` 中的 `WORKER_URL` 和各节点配置中的 `POOL_URL`。保留原有数据库与节点凭据即可继续使用。
