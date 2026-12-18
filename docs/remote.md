# 应急远程桌面

ClawPool 通过开源 [RustDesk 客户端](https://github.com/rustdesk/rustdesk) 和 [RustDesk Server OSS](https://github.com/rustdesk/rustdesk-server) 提供远程桌面入口。每台 Mac 的 RustDesk ID 由管理员核对后绑定。控制台无需保存 RustDesk 密码、系统密码或中继私钥。客户端和中继是独立部署的服务。

Worker 离线时仍可向 RustDesk 发起连接。前提是 Mac 已开机、网络可用、RustDesk 服务正常，且访问已获授权。关机、断网或 FileVault 等待本地解锁时，需要现场或已有的设备管理能力。

## 在企业网络部署中继

优先使用企业 VPN 上的稳定主机。以下配置独立于 ClawPool 控制端。示例中的域名和本机监听地址必须替换为两个客户端都能访问的真实地址。使用原生桌面客户端时只需下列端口，限制来源为受管网络。不要将数据库、控制台或 Mac 的桌面共享端口映射到公网。

| 组件 | 端口 | 目的 |
| --- | --- | --- |
| hbbs | TCP 21115、TCP 和 UDP 21116 | 注册、连接协调 |
| hbbr | TCP 21117 | 无法直连时中继 |

```sh
export RUSTDESK_HOST=remote.example.com
export RUSTDESK_BIND=10.1.2.3
docker compose -f ops/rustdesk.yaml config --quiet
docker compose -f ops/rustdesk.yaml up -d hbbs
docker compose -f ops/rustdesk.yaml cp hbbs:/root/id_ed25519.pub ops/remote-server.pub
docker compose -f ops/rustdesk.yaml up -d
docker compose -f ops/rustdesk.yaml ps
```

若公钥尚未生成，先查看 hbbs 日志，待文件存在后重试复制。首次配置后请保护并备份 identity 卷。仅向授权的管理员分发 `id_ed25519.pub` 公钥内容，通过独立渠道核验。禁止分发私钥。模板锁定 [1.1.16](https://github.com/rustdesk/rustdesk-server/releases/tag/1.1.16) 多架构镜像摘要，更新前请在隔离环境验证。参阅 [RustDesk 自托管部署](https://rustdesk.com/docs/en/self-host/rustdesk-server-oss/docker/)。

## 配置两端

1. 在管理员电脑和目标 Mac 安装已审核的客户端。在两端设置相同的 ID 服务器、Key 和中继服务器。ID 服务器填 `remote.example.com`，中继填 `remote.example.com:21117`，Key 填核对过的公钥。OSS 部署无需填写 Pro API。参阅[客户端配置](https://rustdesk.com/docs/en/self-host/client-configuration/)。
2. 由目标 Mac 的授权用户按 [macOS 指南](https://rustdesk.com/docs/en/client/mac/) 允许必要的屏幕录制、辅助功能，按需启用输入监控。优先使用临时授权并关闭不需要的剪贴板和文件传输。需要无人值守时，在企业审批和凭据管理制度下单独配置客户端，使用每台设备独立的访问凭据。
3. 管理员进入 **节点管理 → 设备详情 → 运行状态 → RustDesk 远程桌面**。核对实际设备名、指纹及对端客户端 ID 后绑定。只接受 6 至 16 位数字。无需在 Worker 设置 `WORKER_MANAGED`。
4. 先暂停可能操作桌面的任务，等待排空。输入维护原因后申请连接，确认显示的 ID，再按链接打开 RustDesk。若浏览器禁止应用链接，手动在客户端输入同一 ID。授权和断开操作均在 RustDesk 中完成。
5. 维护完成后断开连接、复查客户端记录、检查 Gateway 健康与模型试单，再恢复接单。设备转交时同时解除绑定并撤销客户端权限。

## 审计范围

ClawPool 记录谁给哪个节点绑定或解绑、谁在何时申请连接以及申请原因。点击链接前已经记录申请。它无法证明会话实际建立、时长或会话内操作，也不能阻止拥有 RustDesk 凭据的人直接连接。解除绑定或撤销 ClawPool 用户不会终止现有远程会话。需在 RustDesk 与设备侧单独落实授权和审计。
