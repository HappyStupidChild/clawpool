# 手机管理与第三方应用的独立 HTTPS 入口

手机控制台的[远程管理](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.115/docs/remote-center.md)通过原管理入口访问。选择设备后，使用功能下拉框切换清单。执行机继续通过已有心跳上报，无需为管理清单开放新端口。

手机入口沿用控制台的角色和来源检查。管理员可管理设备配置、版本核验、升级批次、备份、证书操作申请、工作流模板和交接资料。手机入口不接收 Worker 领单或证书服务的执行回执。

设备文件共享增加 Worker 专用 POST /api/worker/drive，单次请求体上限 7 MiB。rc.113 起按 4 MiB 分块传输，单文件默认上限 10 GiB。旧 Worker 仍限 5 MiB。局域网、外网或混合部署需一同更新相应 Caddy 配置。管理端使用 POST /api/drive/device，不向 Worker 入口暴露该接口。参见[设备共享目录](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.115/docs/drive.md#设备共享目录与跨设备复制)。

一台调度器可以同时提供管理、手机、应用和 Worker 入口。管理页面和任务仍使用同一数据库。原生模式默认不开通手机和应用的额外端口。下面以调度器固定内网 IP `192.168.1.50` 为例，请替换为实际地址。

| 使用者 | 示例地址 | 能访问什么 |
| --- | --- | --- |
| 调度器本机 | `http://127.0.0.1:4310` | 本机管理、完整服务路由，须限制为回环 |
| 受管手机、平板或电脑 | `https://192.168.1.50:9445/` | 控制台登录页、静态资源和受身份与角色限制的管理 API |
| 企业 Agent 平台 | `https://192.168.1.50:9444` | 应用 API 和 `/mcp`。OpenAPI 描述可直接读取，业务数据须有应用令牌 |
| 各台 Mac 的 Worker | `https://192.168.1.50:9443` | 设备登记、心跳、领任务和回传 |

**手机入口具备真实运维能力。** 仅允许可信内网、管理网段或企业 VPN 访问。手机令牌与电脑令牌使用相同的角色权限，建议为每位用户单独发放最低权限的个人令牌。不要把主管理员令牌放入链接、二维码、聊天记录或浏览器收藏。不要将手机管理端口、4310 或 OpenClaw Gateway 端口直接映射至互联网。

## 在控制台确认接入地址

管理员在「节点管理 → 接入地址」或顶部放大镜搜索「接入地址」。首次使用还可在引导页点「查看接入地址」。三种地址各有复制按钮，只复制站点根地址。

- **Mac 执行机**使用 Worker 入口。优先显示配置的 `WORKER_URL`。未填写时可使用原生 HTTPS 监听的具体地址。通配绑定地址无法直接发给其他 Mac。
- **手机与电脑**使用原生手机管理入口，连接获准的内网或企业 VPN，核验证书后用个人令牌登录。管理代理的外部域名请另行向部署人员核对。
- **外部 Agent**使用应用入口。优先显示 `APP_URL`，其次为原生应用 HTTPS 入口。远程 MCP 从「应用接入 → 接入示例」复制绑定地址，在根地址后加 `/api/v1/apps/{appId}/mcp`。通用 `/mcp` 用于兼容旧连接。

复制应用地址后，在[接入示例](apps.md#第三步--在调用平台接入)选择实际发请求的位置。工作流运行在独立 Docker 容器时，`127.0.0.1` 指向该容器。应从运行工作流的环境确认 HTTPS 入口可达。需要先核对清单时，可选择「签发后先暂停新单」。

地址来自当前控制端配置。列表中出现地址不表示调用方网络或证书已通过验证。向导在预览前检查与已知管理和应用入口的冲突，保留自定义端口。出现冲突时请用执行机所在网络可达的 Worker 地址，不要向其他设备分发回环地址。

## 扫码打开手机控制台

1. 管理员先按[下方步骤](#在-mac-上双击启用)启用手机入口并向受管终端部署经过核验的证书。电脑上打开「节点管理 → 接入地址 → 扫码打开手机控制台」，也可在顶部搜索「二维码」。
2. 手机连入获准的内网或 VPN。用相机扫码，先核对屏幕上的 HTTPS 地址与端口，再打开登录页。出现证书警告时停止登录，按[证书核验](#证书核验)排查。
3. 用管理员单独交付的个人令牌登录。员工从「工作台 → 我的工作」开始，管理员可以查看「概览 → 待处理」。二维码不授予权限。更换网络或调度器地址后请重新确认入口。

二维码在本地浏览器中生成，仅编码原生手机入口的 HTTPS 根地址。实现基于 [Nayuki QR Code generator v1.8.0](https://github.com/nayuki/QR-Code-generator/blob/v1.8.0/typescript-javascript/qrcodegen.ts)，[项目内源码和 MIT 许可](https://github.com/HappyStupidChild/clawpool/blob/main/web/qrcode.js)随控制端分发。无须手机安装额外的 ClawPool 软件。请使用本机显示的二维码，文档截图使用测试地址。

未启用时可以点「如何启用手机访问」。如果控制台离线、使用本机演示或回环地址、证书已过期、尚未生效或与地址不匹配，则不展示二维码。仅用代理域名部署时，请向 IT 获取管理网址并单独核验。

## 在 Mac 上双击启用

1. 在调度器上先按[局域网接入指南](https://github.com/HappyStupidChild/clawpool/blob/main/docs/lan.md)完成第一次初始化。确认现有 Worker 接入正常，记录内网 IP，保管好私钥与管理凭据。
2. 双击 **配置远程入口.command**。选择 `1` 仅开手机管理、`2` 仅开应用、`3` 两者都开或 `0` 两者都关。核对显示的地址、证书指纹和有效期。输入「保存」后写入调度器 `ops/lan/access.env`。其他输入取消。该工具不修改已有证书、网络、防火墙或系统信任设置。
3. 在维护窗口暂停派单并排空任务，用 Control+C 停止旧调度器，然后重新双击 **启动局域网控制台.command**。已有部署缺少 `access.env` 时仍按原有方式启动。只启动一个调度器。
4. 管理员在调度器本机打开 `http://127.0.0.1:4310`，进入「用户权限 → 添加用户」。为每人填写独立 ID，按需选择角色。员工须指定部门及允许派单的岗位或智能体 ID。可在「修改范围」中预览影响并调整授权。只读用户无法派单，只有主管理员可以签发个人管理员令牌。选择「创建并显示令牌」，通过受信渠道交付仅显示一次的个人令牌。手机上请使用个人令牌，主管理员令牌留在调度器上。
5. 手机连接获准访问调度器的 Wi-Fi 或 VPN，先完成下方证书核验，再打开控制端终端打印的**手机管理地址**。看到登录页后用个人令牌登录，核对设备和权限。可派单的用户先运行一条无副作用的小任务。手机上的 `127.0.0.1` 指向手机自身。
6. 如启用了应用入口，管理员在「应用接入」创建应用。把应用根地址、应用 ID 和独立应用令牌分别配置到调用平台，参考 [MCP、命令行与应用接入](mcp.md)。外部平台须有到该网段的受信路由，云服务无法直接连接办公室私有 IP。

手机上打开「节点管理」，点[筛选与排序](https://github.com/HappyStupidChild/clawpool/blob/main/docs/operations.md#筛选和核对多台-mac)按部门、标签、智能体、OpenClaw 或 Worker 版本缩小范围。点「查看已选」核对本页外的设备。勾选设备后点[维护检查](https://github.com/HappyStupidChild/clawpool/blob/main/docs/operations.md#维护检查)，可预览整批暂停后的接手情况并跟踪排空进度。只有管理员和运维员可用。手机断网后先重新检查，再决定下一步。

管理员和运维员在「更多 → 用量统计 → 部门预算」可以查月度费用、Token 用量和缺口。点「查看月报」定位具体智能体。设置额度和预警比例需管理员权限。[设置部门月预算](https://github.com/HappyStupidChild/clawpool/blob/main/docs/ledger.md#设置部门月预算)

可以在手机浏览器里将页面添加到主屏幕。iPhone 可参考 [Apple 的 Safari 主屏幕指南](https://support.apple.com/zh-cn/guide/iphone/iphea86e5236/ios)。主屏幕图标只是访问入口，断网或调度器停止时不能继续管理。

## 换手机或丢失个人令牌

旧设备仍在手边时，先在原页面退出登录。若个人令牌遗失或旧设备已不受控，请联系管理员核验身份并换发。换发对该账号的手机、电脑和所有已使用旧令牌的调用同时生效。管理员在「用户权限」选择「换发令牌」，确认用户 ID 后，用受控方式向本人交付新令牌。关闭令牌窗口、离开页面或切到后台都会清除显示。切换应用前请先保存。

新手机连接受信网络，打开原手机管理地址，按下方步骤重新核验服务器证书，再用个人令牌登录。在「我的任务」核对历史和定时计划。换发不会取消在途工作，也不负责清除旧设备已有的本地数据。离职、调岗和断网回查参见[账号交接指南](https://github.com/HappyStupidChild/clawpool/blob/main/docs/operations.md#换发个人令牌与停用账号)。

## 手机和电脑接续派单

在手机上打开「新建任务」，输入指令，点「存草稿 → 确认保存」。在电脑登录同一台调度器的同一账号，从「新建任务 → 我的草稿」继续编辑。保存不产生任务。原设备保留的旧版本无法覆盖另一端的新内容。参见[换设备继续编辑草稿](https://github.com/HappyStupidChild/clawpool/blob/main/docs/dispatch.md#换设备继续编辑草稿)。

## 手机关注任务

提交后点回执的「关注任务」。让手机进入后台，回到电脑登录同一账号。在「我的任务」或「任务队列」点「我的关注 → 新动态」。手机恢复连接后会同步已读状态。每人最多关注 30 项自己的手动任务或单次定时运行。若只想清除部分提醒，先搜索标题或目标，再确认提示的数量。

[手机画面](https://github.com/HappyStupidChild/clawpool/blob/main/docs/images/following-mobile.png) · [跨设备关注任务](https://github.com/HappyStupidChild/clawpool/blob/main/docs/dispatch.md#跨设备关注任务)

管理员从顶部「查找」进入[到期巡检](apps.md#到期巡检)。应用令牌的[手机提醒](https://github.com/HappyStupidChild/clawpool/blob/main/docs/notifications.md#应用令牌到期提醒)须本人单独开启，默认关闭。移动管理入口应允许同源 `GET` 和 `POST /api/expiry-notifications`。接入设备和调用应用的入口不提供此接口。

管理员可在「应用接入」或「运维审批」点「审批提醒」，选择接收[新待审申请的通用提示](https://github.com/HappyStupidChild/clawpool/blob/main/docs/notifications.md#管理员审批提醒)。审批仍须在控制台登录后手动操作。

如需离开网页后接收本人关注的任务提醒，在「我的关注 → 手机提醒」先测试，再选择「仅异常」或「全部结果」。默认关闭。需管理员在调度器绑定企业自建 ntfy，手机另行订阅本人主题。请参阅[手机提醒配置与送达核对](https://github.com/HappyStupidChild/clawpool/blob/main/docs/notifications.md)。

## 手机快速查找

用个人账号登录手机管理地址。点顶部放大镜，在「功能与资源」输入「接入设备」、`MCP` 或岗位 ID，点结果进入相应页面。员工选中获授权的岗位后会预填新任务的目标，仍需填写指令并手动提交。

切到「任务」输入任务号或原派单目标，点「查询」。员工只能查自己的任务。管理员还可选择「应用请求号」，按完整原号找业务请求。结果可在键盘上方滚动，点列表下方的按钮翻页。离开页面切到后台后请重新查找。[查看角色范围与查找示例](https://github.com/HappyStupidChild/clawpool/blob/main/docs/dispatch.md#快速查找)

## 手机查看授权覆盖

用个人管理员令牌登录受管手机入口，点「节点管理 → 授权覆盖」。竖屏可点「筛选」指定员工、应用、岗位或智能体。点「选择设备」，搜索并勾选拟维护的 Mac。核对隐藏的已选项后，点「移出影响评估 → 失去覆盖」。点每项的「实际预检」可查看当前真实设备。评估不会暂停接单或删除设备。需要暂停时点「去维护检查」，再次核对所选 Mac 和在途任务，勾选确认后点「暂停并跟踪」。维护完成后在节点管理恢复接单。断线或切到后台后，返回页面确认同步已恢复并核对快照时间。管理员以外的账号没有跨账号查询入口。

[查看手机界面](https://github.com/HappyStupidChild/clawpool/blob/main/docs/images/coverage-mobile.png) · [如何判断影响](https://github.com/HappyStupidChild/clawpool/blob/main/docs/operations.md#授权覆盖)

## 手机查看接入诊断

用管理员或运维员的个人令牌登录，点底部「节点管理 → 接入诊断」。输入设备 ID，或点「未报到」「版本不同」「近期拒绝」。展开「如何排查」核对最近接受的心跳与被拒实例的区别。屏幕切到后台或连接中断时会收起明细，重新同步后再继续核对。新版通过同一管理入口提供 `/connections.js` 和 `/connections.css`。详见[接入诊断](https://github.com/HappyStupidChild/clawpool/blob/main/docs/operations.md#接入诊断)。

## 手机查看离线巡检

管理员和运维员点「节点管理 → 接入诊断 → 离线巡检」，也可在顶部查找「离线巡检」。点「持续离线」或「反复中断」筛选，再按设备、部门或资源池搜索。点「中断记录」按时间从新到旧翻看，每页最多 10 次。点「任务影响」核对受影响的派单。

调度器按[全局离线告警阈值](https://github.com/HappyStupidChild/clawpool/blob/main/docs/notifications.md#设备离线提醒)记录中断，默认 2 分钟，重启后也会等待同样时长再新增记录。暂停接单或运维期间暂时隐藏持续中的中断。持续离线和近 24 小时恢复的记录合计至少两次，计入「反复中断」。未报到或短暂掉线请回「接入诊断」查看。恢复心跳后还要通过「接单诊断」确认 OpenClaw 能否接单。

「离线提醒」默认关闭。已绑定企业 ntfy 的账号可点「发送测试」，在手机核对收件后重新打开「离线提醒」，勾选「接收手机提醒」并点「保存设置」。开启时也会检查当前仍离线的设备。未绑定的账号仍可巡检。

移动管理入口应允许同源 `GET /outage-history.js`、`GET /api/state` 和 `GET /api/nodes/{id}/outages`，保留翻页参数 `before`，并允许 `GET` 和 `POST /api/outage-notifications`。Worker 和应用入口不提供这些管理接口。

[巡检界面](https://github.com/HappyStupidChild/clawpool/blob/main/docs/images/outages-mobile.png) · [中断记录](https://github.com/HappyStupidChild/clawpool/blob/main/docs/images/outage-history-mobile.png) · [离线提醒](https://github.com/HappyStupidChild/clawpool/blob/main/docs/images/outage-notices-mobile.png) · [配置手机提醒](https://github.com/HappyStupidChild/clawpool/blob/main/docs/notifications.md#设备离线提醒)

## 手机核对执行记录

管理员和运维员打开「任务队列 → 执行记录」。点「筛选」输入实际设备和智能体 ID，也可从「节点管理」打开设备，选中一个智能体，再点「执行记录」。点「执行轨迹」可定位到该行对应的尝试。「任务详情」显示整条任务的当前状态。

切回前台或断网恢复后，请核对「截至」时间并按需刷新。需要交班时用「复制筛选链接」，链接不含搜索词和页码，仍可能包含内部设备及智能体 ID。请仅发给有权限的同事。[核查与演练步骤](https://github.com/HappyStupidChild/clawpool/blob/main/docs/operations.md#按设备和智能体查执行记录)

## 手机查看个人任务进度

用受管手机访问管理员提供的控制台地址（例如 `https://调度器地址:9445`），核对证书后用**员工个人令牌**登录。进入「我的任务 → 任务进度」，按「需关注」筛选，点「任务详情」核对本次排队和尝试记录。需要协助时用「复制任务 ID」，不要转发个人令牌或包含业务内容的整屏截图。

切到后台时会收起进度结果和已打开的任务内容。回到前台后确认页面显示的时间，必要时点「刷新进度」。已修改但尚未查询的筛选条件需点「查询」。网络中断时请重新查询原任务，避免重复提交。[个人任务操作指南](https://github.com/HappyStupidChild/clawpool/blob/main/docs/dispatch.md#查看个人任务进度)

## 手机核对应用回执

管理员打开「应用接入」，选择一个应用，再点「核对回执」。粘贴 1 至 50 个原业务请求号并确认查询。点击「未查到」核对应用和编号，点「需核实」确认是否已产生业务影响。离开页面或切到后台会清空本次查询。没有回执时不要自动重发。查完整记录可从该应用点「查看任务」，按原请求号精确筛选。详见[演练与操作步骤](apps.md#批量核对回执)。

## 手机处理应用审批

管理员在「应用接入 → 审批中心」查看待审请求。可按剩余时间和独占桌面要求筛选，打开单条请求核对原文与授权范围。切到后台会隐藏审核内容，返回后须重新核对。提交时断线可查询审批结果。审批后在「应用接入 → [应用工单](apps.md#应用工单)」查原请求号，或从应用详情点「本应用工单」。两个来源同号时核对应用 ID。点「我的审批」可复查本人做过决定的工单。详见[审批步骤](apps.md#应用审批中心)。

## 手机查看排队原因

使用管理员或运维员账号，在受管手机浏览器里打开 `https://192.168.1.50:9445/#queue`，请替换成真实调度器地址。也可从「更多 → 排队诊断」进入。手机上的 `127.0.0.1` 指手机自身。演示地址只供运行演示的电脑使用。

点「资源繁忙」或具体原因，再点「查看诊断」。展开候选 Mac，逐个查看智能体的占用、上限和可用位置。切回前台或网络恢复后先核对快照时间，必要时点「重新检查」。如果任务已离队，直接查看原任务详情。见[排队诊断](https://github.com/HappyStupidChild/clawpool/blob/main/docs/operations.md#排队诊断)。

## 手机核对运维批次

管理员或运维员进入「更多 → 运维审批」。点状态数字看待核查或临近到期的申请，打开详情核对设备、参数和处理记录。也可从单台设备的「运维记录」点「同批次」查看其他 Mac。提交中断先点「查询回执」，换设备后用原账号从「查回执」输入保留的请求号。已有批次点「查看本批次」逐台核对。审批中断时重读详情，不要重复批准。详见[运维流程](https://github.com/HappyStupidChild/clawpool/blob/main/docs/operations.md#运维流程)。

## 手机追踪多步工作流

管理员和运维员从「更多 → 工作流」搜索流程或任一步任务 ID。打开「步骤轨迹」核对实际接单的 Mac 和智能体。启动响应丢失时，在原页签点「查询回执」，或用本人账号「凭请求号查回」。确认情况前避免重复启动。取消只停止后续派发，正在执行的任务仍可能完成。详见[工作流操作](https://github.com/HappyStupidChild/clawpool/blob/main/docs/business.md#多步工作流)。

## 手机查看智能体

管理员或运维员在「更多 → 智能体目录」选择「岗位」，先找「仅一台可承接」的岗位，再点「查看成员」。点「筛选」可限定部门、资源池、Mac、技能或独占桌面。点「派单」会打开固定到对应 Mac 和智能体的草稿，请核对要求后再提交。仅管理员可修改并发与角色。断网、回到前台或结果过期后，先确认刷新成功。详见[智能体目录](https://github.com/HappyStupidChild/clawpool/blob/main/docs/operations.md#智能体目录)。

## 手机接入设备

管理员打开「接入设备」，可为同类 Mac 批量编号、预览冲突并逐台复制接入配置。配置与单独显示的一次性接入码分开交付。请在「接入设备 → 接入批次」检查进度。手机管理端口通常为 `9445`，它不能用来登记执行机。执行机应使用管理员确认的 Worker 入口。详见[接入步骤](https://github.com/HappyStupidChild/clawpool/blob/main/docs/network.md)。

### 手机接入待办

管理员在「集群概览 → 接入待办」点数字，或在「查找」搜「接入待办」。概览最多展示 3 台设备，没有待办时隐藏。打开列表后可按节点 ID 的一部分搜索，点「查看批次」查这台设备的历次签发。接入码只在签发时显示一次。演示环境不提供接入待办。

| 状态 | 建议操作 |
| --- | --- |
| 等首次心跳 | 已登记。点「接入诊断」，核对原机 Worker、入口和网络。原机配置仍在时使用同一 ID 启动。仅在原登记确实无法继续时点「撤销登记」，输入完整节点 ID 确认，原机令牌随即失效 |
| 有效 | 接入码签发后 30 分钟内可用。需要停止接入时可单独「撤销接入码」。丢失时可「准备重签」，确认替换后旧码失效 |
| 5 分钟内 | 属于有效接入码，按到期时间从早到晚排列。优先核对对应 Mac 是否已完成预检 |
| 已过期 | 如需继续接入，直接点「准备重签」。确定无需保留时可勾选清理 |

**批量清理或重签**　只可勾选已过期的接入码。点「选择本页过期码」后可继续翻页，合计最多 100 项。更改搜索或状态筛选会清空选择。点「核对已选」逐台检查 ID 和到期时间，再选择下一步。

- **准备重签**　只带入节点 ID，无需先清理。重新核对 Worker 入口、证书、智能体、标签和并发，预览后决定是否签发。
- **确认清理**　只移除勾选的过期码，保留原批次。任一记录变化时整批取消。提交后关闭窗口无法撤回请求。点「查看我的清理记录」核对本人操作的时间和节点 ID。若断网后窗口已关闭，重新打开待办，按批次和「审计记录」中的操作关键词 `invitations/clear-expired` 核实。

[手机概览](https://github.com/HappyStupidChild/clawpool/blob/main/docs/images/enrollment-overview-mobile.png) · [查看待办](https://github.com/HappyStupidChild/clawpool/blob/main/docs/images/enrollment-inbox-mobile.png) · [清理接口](api.md#清理过期接入码)

### 从接入批次检查试单覆盖

管理员打开「接入批次」，选中一批，按设备 ID 或状态筛选。展开「已就绪」逐台核对清单，再点「查看试单覆盖」。仅检查筛选结果中已就绪的设备，不会自动派单。若就绪范围变化，点「刷新进度」后重新核对。查看报告后，仍需按投产要求核实智能体、试单结果及其他检查项。

自建手机管理代理需支持同源访问 `POST /api/invitations/clear-expired` 并保留 `GET /api/readiness` 的查询参数。若提示请求地址过长，请用节点 ID 缩小筛选范围，再分批查看。

[手机检查范围](https://github.com/HappyStupidChild/clawpool/blob/main/docs/images/enroll-readiness-mobile.png) · [按接入批次检查](api.md#按接入批次检查)

## 手机派单和断网恢复

新建任务时可填写个人标题。提交后点「查看本次任务」，按回执 ID 核对。同一账号在电脑上也可以进入「任务队列 → [我的派单](https://github.com/HappyStupidChild/clawpool/blob/main/docs/dispatch.md#查看我的派单)」查标题或任务 ID。员工入口在「我的任务」。

先阅读[手机派单手册](https://github.com/HappyStupidChild/clawpool/blob/main/docs/dispatch.md)。提交任务时网络中断，先在原标签页查询回执，再核对队列。请勿在另一部手机上另建相同任务，以免重复执行。

周期性任务可从「任务队列 → 定时派单」设置。预览未来时点后，明确确认才会启用。手机断网时由调度器继续运行已确认的计划。参考[定时派单手册](https://github.com/HappyStupidChild/clawpool/blob/main/docs/schedules.md)。

## 证书核验

- 原生局域网模式复用 `ops/lan/server.crt` 和 `server.key`。三种 HTTPS 入口共享服务器证书，但各自的路由和身份凭据独立。
- 只向受管终端发放 **`ops/lan/root.crt` 公共根证书**。通过另一条受信渠道逐字核对指纹，确保对应本次初始化的证书和设备。不要分发私钥、服务器目录或 `server.env`。
- 建议 IT 经 MDM 或企业证书管理机制部署根证书。对手工安装的 iPhone 证书，Apple 说明还需单独确认 SSL/TLS 信任，具体见 [Apple 官方指引](https://support.apple.com/zh-cn/102390)。授予根信任会影响其他网站，请遵守企业设备管理流程。手机未受管或无法核验时，请改用受信任的正式域名、企业证书及私网代理。
- Node 应用使用内部根证书时，可仅在该应用进程里设置 `NODE_EXTRA_CA_CERTS` 为已核验的 `root.crt` 绝对路径。不要关闭 TLS 校验。如有证书警告，请停止输入任何凭据，检查地址、设备时间和证书到期日。

管理员可以在「概览 → 待处理 → 检查证书」查看需要关注的入口。剩余 30 天开始提醒，7 天内标为紧急。共用同一张证书的入口会相互标明。详情页时间按浏览器所在时区显示，剩余时间按调度器时钟计算。断开连接时只保留上次同步的地址，隐藏复制按钮和二维码，恢复后请重新打开二维码。

「接入地址」只显示启动时加载的原生入口服务器证书。地址匹配只核对直连地址和证书名称，不能证明完整信任链、代理证书或网络连通性。重启前，运行中的证书可以与磁盘文件不同。原生局域网可运行 `node ops/lan-status.mjs` 进行[离线核对](https://github.com/HappyStupidChild/clawpool/blob/main/docs/lan.md#离线检查)。请在到期前[安排轮换](https://github.com/HappyStupidChild/clawpool/blob/main/docs/lan.md#人工轮换)，平台不会自动安装或更换证书。

在调度器项目目录打印根证书指纹和服务器到期日。

```sh
openssl x509 -in ops/lan/root.crt -noout -fingerprint -sha256
openssl x509 -in ops/lan/server.crt -noout -enddate
```

局域网初始服务器证书有效期为 90 天。到期前或变更地址时按[局域网指南](https://github.com/HappyStupidChild/clawpool/blob/main/docs/lan.md)轮换，重新核验客户端信任。新建 `ops/lan` 后再次运行「配置远程入口.command」选择要开启的入口，不要套用旧地址的 `access.env`。

## 手工部署

如果不使用生成的 `access.env`，可以在调度器自己的受限环境文件中手动配置以下内容。只填写要启用的完整组。请勿混用两套入口配置。实际证书须包含客户端访问时使用的域名或 IP。

```dotenv
HOST=127.0.0.1
MOBILE_BIND=192.168.1.50
MOBILE_PORT=9445
MOBILE_CERT=ops/lan/server.crt
MOBILE_KEY=ops/lan/server.key
APP_BIND=192.168.1.50
APP_PORT=9444
APP_CERT=ops/lan/server.crt
APP_KEY=ops/lan/server.key
APP_URL=https://192.168.1.50:9444
```

- `MOBILE_BIND` 和 `APP_BIND` 指定本机受控地址，不能用通配地址。端口默认分别为 9445 和 9444。与管理端、Worker 端口分开。开启任一专用 HTTPS 监听时，主管理 HTTP 只允许回环地址。
- `APP_URL` 是平台实际访问的根地址，包括协议和非默认端口。原生应用监听未设置该项时按监听地址生成。前置代理部署可以**只设置** `APP_URL=https://apps.example.com`，省略其余 `APP_*` 字段。此时不会开启额外的应用监听端口，代理要单独限制路由。`APP_URL` 不会替你配置 DNS、证书或防火墙。
- 双击启动器实际执行以下命令。末尾的启动脚本只加载本机工具生成并核验过的 `access.env`，发现重复定义冲突时停止。完全手工模式可按实际文件位置直接使用 `node --env-file=ops/server.env server.mjs`，这条命令不会自动读取 LAN 文件。

```sh
node --env-file=ops/server.env --env-file=ops/lan/listener.env ops/access.mjs --launch
```

## 连接自查

在已获授权、持有核验过的公有根证书的客户端上验证。以下命令不使用令牌，仅检查 TLS、身份校验和路由隔离。只测试已开启的端口。

```sh
curl --cacert root.crt -sS -o /dev/null -w '%{http_code}\n' https://192.168.1.50:9445/api/state
curl --cacert root.crt -sS -o /dev/null -w '%{http_code}\n' https://192.168.1.50:9445/api/v1/openapi.json
curl --cacert root.crt -sS -o /dev/null -w '%{http_code}\n' https://192.168.1.50:9444/api/state
curl --cacert root.crt -sS -o /dev/null -w '%{http_code}\n' https://192.168.1.50:9444/api/v1/capabilities
```

预期依次为 `401`、`404`、`404`、`401`。无法建立连接时请检查设备是否在可信网络、IP 和端口是否正确、服务器是否已重启及防火墙是否仅放行了预期来源。若收到 `EADDRINUSE`，请先查明是否已有控制端或其他服务占用端口，不要启动第二个控制端。

## Docker Compose 的独立应用入口

控制端已由 Compose 管理时，给现有项目追加 `-f ops/apps.yaml`。它用单独的 Caddy 容器发布应用 HTTPS，沿用同一个调度器和数据库。只需在调度器部署一次。手机管理仍须另设受管私网入口。

1. 若是首次安装，请先从控制端源码包的 `docs/network.md` 或 `docs/mixed.md` 选择 Worker 网络方案，生成 `ops/server.env`。已有部署请先备份并等待在途任务完成。原生进程的数据目录与 Docker 数据卷相互独立，不可直接同时运行。
2. 将 `CLAWPOOL_APP_IP` 设为宿主机真实的固定内网或 VPN IPv4 地址。只对获准的调用平台开放 TCP 9444，禁止填写 `0.0.0.0` 或转发到公网。Compose 将控制端的 `APP_URL` 设为 `https://所填IP:9444`，供 OpenAPI 和来源校验使用。不要在 `ops/server.env` 中同时设置原生 HTTPS 监听选项。
3. 在项目根目录执行下列命令。示例仅加载基础服务和应用入口。**已有 Worker 代理时，须在每条命令的 `-f ops/apps.yaml` 前保留原来的 `-f ops/wan.yaml` 或 `-f ops/mixed.yaml` 等选项及其环境变量**，确保仍操作同一套服务。不要把提供完整管理路由的 `ops/tls.yaml` 当成外部应用入口。

```sh
export CLAWPOOL_APP_IP=192.168.1.50
docker compose -f ops/compose.yaml -f ops/apps.yaml config --quiet
docker compose -f ops/compose.yaml -f ops/apps.yaml up -d --build
docker compose -f ops/compose.yaml -f ops/apps.yaml ps
docker compose -f ops/compose.yaml -f ops/apps.yaml cp apps:/data/caddy/pki/authorities/local/root.crt ops/apps-root.crt
openssl x509 -in ops/apps-root.crt -noout -fingerprint -sha256
```

等 `pool` 健康、`apps` 启动并生成证书后再复制。应用代理使用 [Caddy 内部证书颁发机构](https://caddyserver.com/docs/automatic-https#local-https)，与 Worker 入口的根证书不同。通过独立受信渠道核验 `apps-root.crt` 指纹，仅给调用程序配置信任。保管 `apps_data` 卷中的私钥，不分发卷或删除后继续沿用旧证书。切勿使用跳过证书校验的选项。

```sh
export CLAWPOOL_URL="https://$CLAWPOOL_APP_IP:9444"
export NODE_EXTRA_CA_CERTS="$PWD/ops/apps-root.crt"
curl --cacert "$NODE_EXTRA_CA_CERTS" -fsS "$CLAWPOOL_URL/api/v1/openapi.json"
curl --cacert "$NODE_EXTRA_CA_CERTS" -sS -o /dev/null -w '%{http_code}\n' "$CLAWPOOL_URL/api/state"
curl --cacert "$NODE_EXTRA_CA_CERTS" -sS -o /dev/null -w '%{http_code}\n' "$CLAWPOOL_URL/api/v1/capabilities"
```

预期先返回包含正确 `servers` 地址的 OpenAPI 文档，随后依次为 `404`、`401`。确认通过后，按 [MCP 指南](mcp.md)给每个调用方单独签发应用令牌。仅支持公网 HTTPS 的云平台需要企业网关或受控连接器，不能直接使用这个私网地址。

代理只转发 `POST /mcp`、读取 OpenAPI 与能力、提交任务、用原请求号核对回执、按 ID 查询和取消任务。`GET /mcp` 返回 `405`。依据[原始 URI](https://caddyserver.com/docs/caddyfile/concepts#placeholders)和请求方法校验，拒绝编码别名、查询参数、管理页面、管理 API、Worker 接口和指标。此限制只作用于应用端口，仍需隔离控制端回环地址、Docker 网络与其他入口。

如需停用，先在应用管理中撤销相关令牌，按相同 Compose 文件组合执行 `stop apps` 再执行 `rm -f apps`。随后去掉 `-f ops/apps.yaml`，保留原 Worker 配置运行 `up -d` 恢复控制端地址设置。不要删除数据库卷。

维护者可在完整源码目录运行 `node qa/apps-ingress.mjs /path/to/caddy`，用 Caddy 2 和内存调度器在回环地址验证上述隔离规则。测试证书只写入项目的 `.local/tmp`。
