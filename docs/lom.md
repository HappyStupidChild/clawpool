# 通过 NanoMDM 和 Apple LOM 远程开机

这条链路适用于支持 Apple 无人值守管理（Lights Out Management，LOM）的 Mac。目标关机时 Worker 无法接单，ClawPool 会把单个开机请求提交给企业已有的 [NanoMDM](https://github.com/micromdm/nanomdm)。NanoMDM 通过 APNs 通知一台保持在线的 Mac 控制机，由控制机在目标所在的本地网络发送 LOM 开机命令。

## 先确认设备与网络

1. 逐台核对 [Apple 支持的机型和以太网要求](https://support.apple.com/zh-cn/guide/deployment/dep580cf25bc/web)。例如，Apple 列出的 2020、2023 和 2024 年 Mac mini 需要配备 10Gb 以太网卡。不要只凭芯片型号推断。普通千兆网口的这些机型不在上述清单内。
2. 准备另一台符合条件的 Mac 作为控制机，保持开机和联网。控制机和目标机须运行 macOS 11 或更高版本、注册到同一个设备管理服务，且通过以太网处在同一支持 IPv6 的本地子网。远端控制台可以异地部署，LOM 控制机仍需留在目标所在网络。目标机须通电。
3. 由 MDM 管理员按 Apple 指南配置 APNs、设备通道、`DeviceLockAndRemovePasscode` 权限、双方的身份与 CA 信任及 `com.apple.lom` 描述文件。证书和私钥由原有的企业设备管理设施保管，无需交给 Worker。
4. 在目标机在线期间，先经 MDM 完成 [LOMSetupRequest](https://github.com/apple/device-management/blob/release/mdm/commands/lom.setuprequest.yaml)，记录返回的主、次 IPv6 地址列表及目标设备证书中的 DNS 名称。分别确认目标机与控制机身份。ClawPool 无法替代初次注册、证书签发和这次准备工作。

## 只在调度器配置

以下示例使用保留域名和虚构数据。把配置加入受保护的控制端环境，例如权限为 600 的 `ops/server.env`。不要把密钥放到 Worker 目录、前端代码、终端历史或仓库。

```ini
NANOMDM_URL=https://mdm.example.com
NANOMDM_KEY=replace-with-your-private-nanomdm-api-key
POWER_TARGETS='{"mac-01":{"provider":"nanomdm","fingerprint":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","controller":"00006030-0012000000000000","dns":"mac-01.lom.example.com","ipv6":["fe80::d00:1"],"secondaryIpv6":[]}}'
```

| 字段 | 应填写的值 |
| --- | --- |
| `NANOMDM_URL` | NanoMDM 的 HTTPS 根地址，允许显式端口。由受信任的 TLS 反向代理暴露 `/v1/enqueue/`，不填写路径、查询参数或 URL 用户名 |
| `NANOMDM_KEY` | NanoMDM API 密钥。建议选用独立高熵密钥并限制调度器到代理的网络访问。该凭据本身可能具备比开机更广的管理权限 |
| `mac-01` | ClawPool 管理台中已经登记的目标节点 ID |
| `fingerprint` | 由管理员核对过的该节点完整 64 位十六进制设备指纹，供本地绑定校验，不传入 MDM |
| `controller` | **在线控制机**的 NanoMDM 设备注册 ID，仅限一台。不要填关机目标的 ID、ClawPool 节点名或逗号分隔的列表 |
| `dns` | **目标设备** LOM 身份证书对应的 DNS 名称。与公网控制端域名、Worker 名称相互独立 |
| `ipv6` | 目标机的 `PrimaryIPv6AddressList`，至少一个地址，也可用单个字符串 |
| `secondaryIpv6` | 目标机的 `SecondaryIPv6AddressList`。没有次接口时可省略，系统仍在命令中提交空数组 |

主、次地址各最多 32 个，不得重复。使用 LOM 返回的 IPv6 字面值，省略网卡区域后缀。DNS 名称、设备身份或网络拓扑变化后，重新核验配置。先排空业务再重启或重建控制端，按企业变更规范用一台测试机验证。

## 如何判断是否开机成功

- 调度器仅能发出单目标的 `PowerON`，不能通过此接口传入其他 Apple 命令或自定义 XML。每次调用生成独立的 `CommandUUID` 与 `DeviceRequestUUID`。参考 [Apple 命令定义](https://github.com/apple/device-management/blob/release/mdm/commands/lom.devicerequest.yaml)。
- 调度器按 [NanoMDM Enqueue API](https://github.com/micromdm/nanomdm/blob/main/docs/operations-guide.md#enqueue) 发送一次 PUT 请求。只有 HTTP 200、命令类型和 UUID 匹配、控制机有明确的推送结果且没有错误时，才判定为已入队并提交推送。接口拒绝跳转，超时 10 秒。参考 [NanoMDM 返回字段](https://github.com/micromdm/nanomdm/blob/main/api/types.go) 和 [状态码实现](https://github.com/micromdm/nanomdm/blob/main/api/api.go)。
- **已入队不代表目标已开机。** 在 MDM 中按命令 UUID 查找控制机的 LOM 执行回执，再检查该机电源状态和 Worker 心跳。若启用了 FileVault 或登录后启动 Worker，机器通电后可能仍需本地解锁或登录。
- 若超时、推送失败或返回结果异常，命令可能已经写入队列。先查 MDM 日志与设备状态，再决定是否另行提交。适配器不自动重试，不把上游原始错误、密钥或 XML 返回给前端。

项目内测试仅模拟 NanoMDM 接口，验证命令构造、输入约束、失败处理和防重试。上线前还需现场验证真实受管设备、证书、APNs 与网络条件。
