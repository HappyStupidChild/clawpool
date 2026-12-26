# 开机、解锁和登录

一台调度器可以管理不同办公室的 Mac。每台 Mac 仍只有一条 Worker 连接。**关机后 Worker 无法响应，请在关机前准备好开机和解锁方式。** 调度器、网络网关和备用开机通道应独立供电。不要用尚未演练过的方案关停唯一的恢复通道。

| 状态 | 可用入口 | 如何确认 |
| --- | --- | --- |
| Mac 在线，准备维护 | 节点管理 → 设备 → 电源与安全 | 先暂停并排空，确认桌面无未保存工作。按 [Mac 电源授权](power.md) 开启所需权限 |
| 已知下次开机时间 | 在线时提交一次性定时唤醒或开机 | 核对执行机读回的计划、时区及当时供电状况 |
| 运行中突然停电 | 在线时为受支持的 Mac 配置断电恢复 | 复核 AC 设置。恢复供电后仍要验证加密盘和用户会话 |
| 已关机，仍通电 | [NanoMDM 与 Apple LOM](lom.md) | 现场另有在线 LOM 控制机，满足机型、以太网、IPv6、证书和 MDM 条件 |
| 设备专用插座已断电 | Home Assistant 送电 | 必须先在 Mac 上确认接电启动选项和安全断电流程 |
| 停留在 FileVault 解锁界面 | 已核验的 SSH 连接或现场解锁 | 确认目标主机身份，使用获授权账户 |
| 已解锁但桌面尚未登录 | 由有权限的用户登录 | 用户级 LaunchAgent 启动后检查心跳、Gateway 与 Agent 试单 |

## 开机服务

管理员从「电源与安全」复制节点指纹，并到现场按资产记录核实。指纹由 Worker 报告，仅用于防止配置串机。外部服务的 HTTPS 根地址、目标映射和 API 凭据只能写入**调度器**的私有配置，保留 `ops/server.env` 权限 600。下面是示例，域名、令牌、指纹和实体必须全部换成现场值。变更后排空任务，重启一个控制端进程。容器部署时按原有部署方式重建服务并保留数据库卷。

```dotenv
HA_URL=https://ha.example.com
HA_TOKEN=replace-with-a-dedicated-home-assistant-token
POWER_TARGETS='{"mini-01":{"provider":"homeassistant","fingerprint":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","entity":"switch.mini_01"}}'
```

- 逐台核对插座标签，不能连接多台设备或网络、存储基础设施。为 Home Assistant 设置独立账户，使用防火墙、受控代理和最小授权。调度器凭据不能放到 Worker 或 Agent 的环境中。配置多个节点或混用 [NanoMDM](lom.md) 时合并到同一个 `POWER_TARGETS` JSON 对象，每台只选一种。
- 对于 2024 年或以后推出的 Mac mini，Apple 说明 macOS Tahoe 26.5 起提供「系统设置 → 能源 → 接入电源时启动 → 始终」。请在本机确认。「断电恢复」状态仅反映 AC `autorestart`，无法据此判断是否已选「始终」。[Apple 机型和接电说明](https://support.apple.com/zh-cn/125517)
- 离线只表示没有心跳。请先从独立渠道查明原因。在「远程开机」输入设备 ID 后，服务检查设备已离线、无在途任务和运维锁，并防止两分钟内重复提交。Home Assistant 必须报告该实体已关闭至少 30 秒。控制端仅调用 [REST API](https://developers.home-assistant.io/docs/api/rest/) 的查询和 [switch.turn_on](https://www.home-assistant.io/actions/switch.turn_on)，不提供切断电源或强制重置。插座已供电时需要 LOM、事先登记的开机计划或现场开机。
- 外部受理仅能证明请求已提交。先核对供电、MDM 回执、设备实况和心跳，再恢复接单。接口超时不自动重试。调度器与外部服务应同步时钟。

## 用 Bitwarden 分开保管凭据

1. 使用企业自己的 [Bitwarden](https://github.com/bitwarden/server) 服务或已有组织保险库。用官方客户端为每台设备建立独立记录，分别保存授权登录账号及密码、FileVault 个人恢复密钥和应急远程访问凭据。企业已由 MDM 托管恢复密钥时，优先沿用既有保管与轮换机制，恢复项留空。不同用途分开授权，安排备用管理员和离线恢复手段。
2. 在控制端环境中设置 `BITWARDEN_URL=https://vault.example.com`，只填写 HTTPS 根地址。重启控制端后进入「电源与安全 → 管理关联」。在已认证的 Bitwarden 网页中打开条目，只复制链接中标识该项目的 UUID。参见 [Bitwarden 条目链接](https://bitwarden.com/help/link-to-an-item/)。不要复制完整链接、密码或恢复密钥。留空并保存可解除对应关联。若编辑期间设备或关联发生变化，保存会被拒绝。请关闭弹窗并刷新页面，再核对三个用途的最新关联。
3. 点击「前往保险库」并核对跳转域名。查看和使用密码、批准跨部门访问、MFA、撤销和轮换均由保险库负责。ClawPool 记录管理员请求链接的事件，不能证明用户实际看过某项秘密。不要向任务、聊天、脚本参数、日志或 SSH 命令中添加密码。远程桌面继续按 [RustDesk 独立授权](remote.md) 使用。
4. 更换管理员或设备时检查保险库共享权限、撤销原授权并按制度轮换。注销动态设备或离线恢复数据库会清除 ClawPool 关联，不会删除保险库内的项目。服务地址变更时先确认域名和条目 ID 指向同一组织。

## FileVault 人工远程解锁

[Apple 平台安全指南](https://support.apple.com/zh-cn/guide/security/sec8447f5049/web) 说明，搭载 Apple 芯片、运行 macOS 26 或以上的 Mac，在重启前启用了「远程登录」且网络可用时，可以通过 SSH 解锁 FileVault。请在有人值守的维护窗口验证冷启动和重新启动两种情形。仅在用户登录后建立的 VPN 或 Wi-Fi 不一定能在预启动阶段使用。远程管理应经过独立的可信内网或站点 VPN，不要直接把 SSH 暴露到公网。

1. 在目标 Mac 事先限制「远程登录」的授权用户。由管理员在自己受管的 SSH 客户端中配置一个固定别名，如 `mini01-preboot`。确认地址、用户名、路由和可独立核实的启动阶段主机密钥。受管客户端须预先信任正确的密钥，遇到不匹配立即停止并在现场核实。不要关闭主机密钥检查。
2. 只在控制端环境中保存别名与设备指纹。示例为虚构数据。

   ```dotenv
   UNLOCK_TARGETS='{"mini-01":{"fingerprint":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","alias":"mini01-preboot"}}'
   ```

3. 管理员打开设备的解锁指引，核对别名，将固定 SSH 命令复制到自己的受管终端。仅在 SSH 已验证目标主机并发出交互提示时输入获授权账户的密码。ClawPool 不代理 SSH，不传递密码。Apple 的 `man 7 apple_ssh_and_filevault` 说明此阶段采用密码认证，解锁后 SSH 会短暂断开，系统再挂载数据卷并启动后续服务。请验证设备状态，勿反复尝试。
4. 解锁数据卷后，还要检查用户桌面和启动项。本项目的 Worker 自启使用用户级 LaunchAgent，依赖用户登录。启用 FileVault 时 [macOS 不允许自动登录](https://support.apple.com/zh-cn/102316)。如现场没有启动阶段网络、已核验的主机密钥或合适用户，请安排现场解锁和登录。

**验收标准**　逐台记录开机方式、现场恢复联系人、时间与实际结果。至少验证一次正常重启、离线开机、人工解锁、登录、Gateway 就绪、指定 Agent 试单和暂停恢复。不要通过拔掉正在工作的 Mac 电源来测试。
