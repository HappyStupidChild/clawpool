# 应急远程桌面

ClawPool 通过开源 [RustDesk 客户端](https://github.com/rustdesk/rustdesk) 和 [RustDesk Server OSS](https://github.com/rustdesk/rustdesk-server) 提供远程桌面入口。每台 Mac 的 RustDesk ID 由管理员核对后绑定。控制台无需保存 RustDesk 密码、系统密码或中继私钥。客户端和中继是独立部署的服务。

Worker 离线时仍可向 RustDesk 发起连接。前提是 Mac 已开机、网络可用、RustDesk 服务正常，且访问已获授权。关机、断网或 FileVault 等待本地解锁时，需要现场或已有的设备管理能力。

## 受管 Mac 的无人值守连接

对已获设备负责人授权、由企业专人管理的 Mac，可配置 RustDesk 原生固定密码验证。这样在后续连接时，被控端无需每次点击接受。临时协助、共用电脑或未经批准的设备请继续使用逐次确认。两种模式都需要目标 Mac 的 RustDesk 可用、ID 和服务器正确、macOS 权限已配置。

1. **被控端首次设置**　在 Apple 芯片私有安装包中选择远程协助。首次初始化时，按提示输入「授权 节点ID」选择固定密码验证。回车保留逐次确认。已有 RustDesk 配置的设备不会被安装包覆盖。
2. **被控端授权**　在 RustDesk 的「设置 → 安全 → 密码」中选择「设置固定密码」，给每台 Mac 设置独立的高强度密码。核对「只允许密码访问」和「使用固定密码」。不要复用开机密码。已安装的设备也可以直接在此设置，无需重新登记 Worker。需要重启后恢复远控时，请在 RustDesk 按提示安装其系统服务，单独检查屏幕录制和辅助功能。ClawPool 登录项只负责 Worker。
3. **管理端首次连接**　管理员核对设备 ID 后在「节点管理 → 设备详情 → 运行状态 → RustDesk 远程桌面」点「连接 · 例行巡检」。仅在公司受管且不与他人共用的管理账号下，在 RustDesk 客户端输入该机的固定密码并选择「记住密码」。密码不经控制台、安装包、链接或命令行传递。
4. **此后连接**　从相同的客户端和用户账号点击「连接 · 例行巡检」，控制台将按“例行巡检”登记原因，核对最新绑定并尝试打开 RustDesk。其他用途选择「填写其他原因」。如果浏览器阻止自动唤起，可点备用链接。外部应用确认、双重认证和设备安全策略仍然生效。看到客户端运行中不代表已完成预授权。
5. **授权撤销**　先在 RustDesk 断开会话，在被控端改回「只允许点击访问」并清除或更换固定密码。清除管理端已保存的连接凭据，按需解除 ClawPool 绑定。知道固定密码且能访问 RustDesk 的人可能直接连接设备，请同时限制管理终端、网络访问和凭据保管范围。

参考 [RustDesk 验证模式](https://rustdesk.com/docs/en/self-host/client-configuration/advanced-settings/#approve-mode)、[macOS 权限说明](https://rustdesk.com/docs/en/client/mac/) 与 [1.5.5 客户端链接处理](https://github.com/rustdesk/rustdesk/blob/1.5.5/flutter/lib/common.dart#L2404-L2542)。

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
3. 管理员进入 **节点管理 → 设备详情 → 运行状态 → RustDesk 远程桌面**。核对实际设备名、指纹及对端客户端 ID 后绑定。只接受 6 至 16 位数字。无需在 Worker 设置 `WORKER_MANAGED`。如果编辑期间设备指纹或绑定已经变化，保存或解绑会被拒绝。请关闭弹窗，刷新设备并核对新的绑定后再操作。
4. 先暂停可能操作桌面的任务，等待排空。核对目标 ID。例行巡检可按一次按钮发起。其他任务请填写实际维护原因并按链接打开 RustDesk。若浏览器禁止应用链接，手动在客户端输入同一 ID。授权和断开操作均在 RustDesk 中完成。
5. 维护完成后断开连接、复查客户端记录、检查 Gateway 健康与模型试单，再恢复接单。设备转交时同时解除绑定并撤销客户端权限。

## 审计范围

ClawPool 记录谁给哪个节点绑定或解绑、谁在何时申请连接以及申请原因。点击链接前已经记录申请。它无法证明会话实际建立、时长或会话内操作，也不能阻止拥有 RustDesk 凭据的人直接连接。解除绑定或撤销 ClawPool 用户不会终止现有远程会话。需在 RustDesk 与设备侧单独落实授权和审计。
