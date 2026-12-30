<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/hero-dark.svg">
    <img src="./docs/images/hero-light.svg" alt="ClawPool · 集中管理 Mac mini 与 OpenClaw" width="100%">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.117"><img alt="Release candidate" src="https://img.shields.io/badge/release-v1.0.0--rc.117-3164df?style=flat-square&amp;labelColor=142548"></a>
  <a href="./LICENSE"><img alt="Apache License 2.0" src="https://img.shields.io/badge/license-Apache--2.0-137761?style=flat-square&amp;labelColor=142548"></a>
  <a href="./docs/worker-quickstart.md"><img alt="macOS" src="https://img.shields.io/badge/worker-macOS-3164df?style=flat-square&amp;labelColor=142548"></a>
  <a href="./package.json"><img alt="Node.js 24.2+" src="https://img.shields.io/badge/Node.js-24.2%2B-3164df?style=flat-square&amp;labelColor=142548"></a>
  <a href="./ops/README.md"><img alt="Docker Compose" src="https://img.shields.io/badge/deploy-Docker%20Compose-3164df?style=flat-square&amp;labelColor=142548"></a>
  <br>
  <a href="./docs/worker-management.md"><img alt="OpenClaw" src="https://img.shields.io/badge/OpenClaw-Gateway-137761?style=flat-square&amp;labelColor=142548"></a>
  <a href="./docs/remote.md"><img alt="RustDesk OSS" src="https://img.shields.io/badge/RustDesk-OSS-137761?style=flat-square&amp;labelColor=142548"></a>
  <a href="./docs/apps.md"><img alt="MCP 和 OpenAPI" src="https://img.shields.io/badge/API-MCP%20%C2%B7%20OpenAPI-137761?style=flat-square&amp;labelColor=142548"></a>
  <a href="./docs/business.md"><img alt="Paperclip、飞书、企业微信" src="https://img.shields.io/badge/integrations-Paperclip%20%C2%B7%20Feishu%20%C2%B7%20WeCom-137761?style=flat-square&amp;labelColor=142548"></a>
</p>

<p align="center">
  <b>简体中文</b> · <a href="./README_EN.md">English</a>
</p>
<p align="center">
  <a href="#项目简介">项目简介</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#产品导览">产品导览</a> ·
  <a href="#系统架构">系统架构</a> ·
  <a href="#文档中心">文档中心</a> ·
  <a href="#开发与验收">开发与验收</a> ·
  <a href="#版权与许可">版权与许可</a> ·
  <a href="#鸣谢">鸣谢</a> ·
  <a href="#版本动态">版本动态</a>
</p>

## 项目简介

**ClawPool** 让一个团队在同一张任务队列里使用多台 Mac mini。每台 Mac 保留自己的 OpenClaw、模型凭据、Agent 和工作区。管理员在一个网页上查看设备状态、安排任务、审批运维，并在需要时发起远程桌面连接。

一台 Mac 可以同时提供调研、撰写和复核等多个岗位。同一岗位也可以分布在多台 Mac 上，任务由符合条件的空闲设备领取。

<p align="center">
  <img src="./docs/images/overview.png" alt="ClawPool 集群概览，展示设备负载、可用并发与任务队列" width="100%">
  <br><sub>控制台实拍 · 四台模拟设备 · 示例负载与任务</sub>
</p>

## 快速开始

<table>
  <tr>
    <td width="33%" valign="top"><strong>01　体验控制台</strong><br><br>仅需 Node.js 24.2+，无需模型密钥。启动三个本机模拟节点。<br><br><a href="#本机演示">运行演示 →</a></td>
    <td width="34%" valign="top"><strong>02　部署调度器</strong><br><br>一套集群只启动一个控制端。可使用 Mac 原生脚本，或 Docker Compose 与 Caddy。<br><br><a href="./docs/lan.md">局域网 →</a>　<a href="./docs/mixed.md">多地混合 →</a></td>
    <td width="33%" valign="top"><strong>03　接入 Mac</strong><br><br>每台机器安装轻量 Worker，沿用已有 OpenClaw，无需登录 GitHub。<br><br><a href="./docs/worker-quickstart.md">执行机指南 →</a></td>
  </tr>
</table>

### 源码、npm 与 Docker

| 目标 | 从项目根目录运行 | 说明 |
| --- | --- | --- |
| 拉取可编辑的 Git 仓库 | `npm run upstream -- fetch --all` | [23 个上游版本](upstream/sources.lock.json)，也可只选 `openclaw paperclip` |
| 安装官方依赖 | `npm run deps -- install --all` | OpenClaw、Paperclip、BullMQ、Temporal SDK。已有 OpenClaw 的 Mac 可跳过安装 |
| 检查 Docker 配置 | `npm run docker:stack -- check` | [按组拉取、启动和验证 API](docs/docker-stack.md)，检查本身不会启动服务 |

**Docker Desktop 中的分组**　完整局域网部署会显示 6 个 Compose 项目、10 个容器。只有 `clawpool` 里的 `pool` 负责调度，其他项目按需启用，可独立维护。用 `docker compose ls --all` 查看项目，详见[项目与容器对照表](docs/docker-stack.md#项目与容器对照表)。

**调度主备**　[可选部署](docs/availability.md)使用 PostgreSQL 保存共享数据页，两个调度端通过同一地址服务 Worker，任一时刻只允许一个主节点写入。开启后在「管理中心 → 调度主备」查看任期、节点和切换历史。原单机无需迁移。

![调度主备和任期记录](docs/images/availability.png)

### 模块导航

电脑端先选顶部模块，再点第二行带图标的入口。管理员从「系统管理 → 管理中心」进入，[管理概览](docs/screenshots.md)和子页都显示同一排设置入口。手机端在底部「更多」按相同分组查找。也可以按 ⌘ K 或 Ctrl K 搜索。已收藏的页面链接仍可直接打开。各账号只显示可用入口。

| 模块 | 常用入口 |
| --- | --- |
| 工作台 | 集群概览、我的工作、消息中心、我的派单、我的关注、结果中心、任务进度 |
| AI 助手 | 统一对话、值班助手 |
| AI 员工 | 员工档案、智能体目录、团队协作、岗位管理 |
| 任务协作 | 任务队列、排队诊断、工作流、工作流画布、自动化中心 |
| 资源中心 | 节点管理、OpenClaw、运维审批、接入诊断、模型中心、文件管理 |
| 知识中心 | 企业知识库、资料库 |
| 应用中心 | 应用接入、应用工单 |
| 数据中心 | 使用分析、成本分析、员工绩效、用量统计、负载分析、执行记录 |
| 系统管理 | 管理中心、用户权限、部门管理、备份管理、证书管理、操作日志 |

**员工工作台**　员工登录后进入「工作台 → [我的工作](http://127.0.0.1:4310/#workbench)」，选择岗位或智能体，用常见场景和个人模板发起任务。可继续草稿与对话、设置计划、核对交付结果。[使用说明](docs/workbench.md) · [电脑](docs/images/workbench.png) · [手机](docs/images/workbench-mobile.png)

**技能市场**　进入「AI 员工 → [技能市场](http://127.0.0.1:4310/#skillMarket)」，从模板或单文件 SKILL.md 建立企业技能。管理员审核版本后，可按设备和智能体检查、安装、更新、回退或移除。目标 Mac 需单独开启授权。[操作说明](docs/skill-market.md) · [电脑市场](docs/images/skill-market.png) · [手机分发](docs/images/skill-distribution-mobile.png)

**应用接入中心 2.0**　管理员从「应用中心 → [API 管理](http://127.0.0.1:4310/#apiCenter)」选择应用和能力，按调用方生成配置、检查地址、发布带版本的业务表单。[各平台接入说明](docs/api-center.md) · [电脑界面](docs/images/api-center.png) · [手机界面](docs/images/api-center-mobile.png)

**远程管理**　进入「资源中心 → [远程管理](http://127.0.0.1:4310/#remote)」，核对当前 Mac 的应用、网络、磁盘、更新与登录项，以及 OpenClaw 身份、插件、渠道、会话、工作区、计划和配置差异。授权在执行机控制台按项开启。[使用说明](docs/remote-center.md) · [电脑界面](docs/images/remote-center.png) · [手机界面](docs/images/remote-center-mobile.png)

**企业应用市场**　管理员在[应用市场](http://127.0.0.1:4310/#marketplace)把智能体、岗位或工作流发布为内部应用。员工可收藏、填表、上传资料和追踪交付。支持八种业务模板、部门可见范围、审批及历史版本重新发布。参阅[发布与使用](docs/marketplace.md)。

![应用市场](docs/images/marketplace.png)

**数据分析中心**　打开[使用分析](http://127.0.0.1:4310/#analytics)、[成本分析](http://127.0.0.1:4310/#analytics/cost)或[员工绩效](http://127.0.0.1:4310/#analytics/staff)，核对交付与重试、历史单价和人工评分。支持时段对比、按组查看执行明细和管理员 CSV 导出。[指标说明](docs/analytics.md) · [电脑](docs/images/analytics.png) · [手机](docs/images/analytics-mobile.png)

**消息中心**　从「工作台 → [消息中心](http://127.0.0.1:4310/#messages)」集中核对任务、审批和个人提醒，可设稍后提醒、筛选未读、打开原单处理并按需订阅手机推送。[使用说明](docs/messages.md) · [电脑](docs/images/messages.png) · [手机](docs/images/messages-mobile.png)

**自动化中心**　管理员和运维员打开「任务协作 → [自动化中心](http://127.0.0.1:4310/#automation)」，按日历、负载、离线、排队情况或任务与流程结果触发站内消息和指定版本的工作流。可预览条件、暂停规则、查看跳过原因和执行记录。[操作说明](docs/automation.md) · [电脑](docs/images/automation.png) · [手机](docs/images/automation-mobile.png)

**工作流画布**　进入「任务协作 → [工作流画布](http://127.0.0.1:4310/#studio)」，从「异常分流」模板开始。按设备查找智能体，拖线建立分支，插入文本处理节点，批量移动或复制节点。选中卡片调整[节点设置](docs/studio.md#节点与限制)，点「检查」定位无效参数。拖动连线可以绕开卡片，点选连线后可拖动两端改接节点或端口。保存版本后可以单步调试或恢复历史版本。[操作说明](docs/studio.md) · [电脑界面](docs/images/studio.png) · [手机界面](docs/images/studio-mobile.png)

**企业知识库**　[建立企业、部门、个人或智能体专属知识库](docs/knowledge-center.md)。先检索文档并核对来源，再选择智能体或工作流提问。[手机界面](docs/images/knowledge-center-mobile.png)

**模型差异管理**　请值班助手核对模型配置，或从[模型中心](docs/models.md#值班范围模型差异)按设备、智能体和状态查找全部差异。确认后才提交选定批次。

**员工档案**　[按设备管理同名智能体](docs/staff.md)，设置岗位、主管和班次，查看成果与评价。支持[复制、调岗与交接](docs/staff.md#复制员工与迁移员工)。批量创建先预览分配结果。[手机界面](docs/images/staff-mobile.png)

**原生会话**　[按话题管理各成员的上下文](docs/conversations.md#原生会话与上下文)，支持命名、切换和续接。

**团队协作**　[按团队查看成员和分工](docs/teams.md)，点在办摘要进入项目看板，统一筛选、验收或退回。支持分层并行、顺序执行和补充委派。[手机界面](docs/images/teams-mobile.png)

**模型中心**　[管理业务渠道与主备路由](docs/models.md)，发现和测试模型，向授权设备下发密钥与模型，按账号、部门或设备智能体设置[月度执行限额](docs/models.md#月度执行限额)。支持[手机操作](docs/images/models-mobile.png)。值班助手单独配置。

**文件管理**　[管理个人、部门和项目文件](docs/drive.md)，从版本记录恢复文件，或直接选择智能体处理指定版本。管理员从[设备详情](docs/images/device-entry.png)打开[文件互传](docs/drive.md#扫描文件和双向发送)，可直接选择文件或整个文件夹双向发送。左栏可选择调度端主机、其他执行机、平台空间或浏览器所在电脑。受管 Mac 可从[启动磁盘根目录](docs/images/device-root.png)只读浏览，两栏都可单独显示普通隐藏文件。在[执行机控制台](docs/images/worker-files.png)设置一次磁盘访问即可。执行机在后台处理，也可[按智能体选择工作区](docs/drive.md#智能体工作区)并编辑另存。设备互传默认单文件 10 GiB，支持[断点续传](docs/drive.md#大文件与断点续传)。保存到平台还受账号总配额限制。[手机界面](docs/images/drive-mobile.png) · [文件传输策略](docs/images/transfer-policy.png)

**群聊与项目**　在「AI 助手」打开[智能体群聊](docs/conversations.md#智能体群聊)，只看多人对话。在「任务协作」打开[项目管理](docs/teams.md#项目管理)，按发起人、团队和状态查找项目。查看[模块验收清单](docs/acceptance.md#平台功能核对)。

**统一对话**　打开[统一对话中心](http://127.0.0.1:4310/#chat)，可选择多台设备上同名的智能体进行群聊，指定回复成员，交接资料，将已完成的答复转成任务或工作流。查看[操作说明](docs/conversations.md)和[手机界面](docs/images/conversations-mobile.png)。

![统一对话与跨设备交接](docs/images/conversations.png)

**值班助手**　管理员打开[AI 助手 → 值班助手](http://127.0.0.1:4310/#management/oncall)，勾选设备与权限，启用巡检。试试「等 mini-01 恢复接单后告诉我，最多 2 小时」或「授权助手调整并发」。本地指令可独立运行，支持[组建部门、按负载预览岗位分配与核对模型差异](docs/operations-agent.md#部门组建和模型差异)。支持[按次请模型分析](docs/operations-agent.md#模型接入)。接入模型 API 即可问答和研判，LiteLLM 与其他兼容服务共用自定义地址。独立 OpenClaw 和本地 Ollama 可选。巡检、上下文共享及自动研判分别设置。六种常用模式可在页面选择或对话中预览。支持[分会话交接、搜索、置顶、设置人格和分析附件](docs/operations-agent.md#管理值班会话)，可在模型回答过程中停止生成。还可在[设备卡片发起批量操作或订阅部门日报](docs/operations-agent.md#批量操作与部门日报)。

![持续跟踪与交接](docs/images/oncall.png)

**管理中心**　正式环境的管理员可从顶部导航或手机「更多」进入[管理中心](http://127.0.0.1:4310/#management)，配置[服务体检范围](docs/managed-services.md)、[开关自动备份、设置间隔或每日时间、校验和删除快照](docs/managed-backups.md)、核对每台设备的[OpenClaw 版本与升级授权](docs/openclaw-upgrades.md)，也可以集中设置手机通知。以上本机链接仅适用于调度端。

| 想管理的内容 | 入口与操作 |
| --- | --- |
| 设备配置 | [模型服务、OpenClaw 与 Mac 设置](http://127.0.0.1:4310/#management/configuration) 按设备检查请求地址、密钥来源和模型参数，支持授权后的单机与批量调整。[启用与回退](docs/device-config.md) |
| 调度参数 | [调度策略](http://127.0.0.1:4310/#management/dispatch) 调整降载阈值、保留并发比例、负载权重和优先窗口，预览各设备变化后再保存 |
| 资料和文件 | [存储配额](http://127.0.0.1:4310/#management/storage) 可分开设置每个账号的资料与产出上限。[我的产出文件](http://127.0.0.1:4310/#results/files) 支持搜索、下载、交接和删除 |
| 离线告警 | [通知设置](http://127.0.0.1:4310/#management/notifications) 调整中断记录阈值和个人推送开关。设备派单仍按 20 秒心跳窗口判断 |
| 调度主备 | [同机演练、跨主机配置与迁移](docs/availability.md) · [手机界面](docs/images/availability-mobile.png) |
| 值班助手 | [使用、权限和八个开源方案对照](docs/operations-agent.md) · [手机界面](docs/images/oncall-mobile.png) |
| 流程复用 | [工作流 → 我的模板](docs/business.md#个人流程模板) 保存、修改和删除个人编排，运行前另行选择本次业务资料 |
| Worker 远程升级 | [版本与升级](http://127.0.0.1:4310/#management/versions) 自动检测 GitHub 发布，支持单机、批量、首台验证、超时复核及[重新推送与同版修复](docs/worker-updates.md#回执超时重新推送与同版修复)。[旧设备首次启用与授权](docs/worker-updates.md) |
| 执行端授权 | 在目标 Mac 的 Worker 安装目录双击 `执行机控制台.command`，可调整接单设置和[固定升级版本](docs/worker-management.md#在图形界面调整升级授权) |

<details>
<summary>查看设备配置界面</summary>

<img src="docs/images/device-config.png" alt="设备配置中的模型服务商与授权设置，使用隔离测试数据">

图中使用隔离测试配置。密钥仅显示来源，授权后可为各设备加密下发新密钥。

</details>

<details>
<summary>查看调度策略和存储配额界面</summary>

<table><tr>
  <td width="73%"><img src="docs/images/dispatch-policy.png" alt="调度策略的参数和影响预览"></td>
  <td width="27%"><img src="docs/images/storage-policy-mobile.png" alt="手机上的存储配额设置"></td>
</tr></table>

图中使用隔离环境的示例数据。实际部署请按设备负载和业务需求调整。[参数说明](docs/operations.md#调整调度策略)

</details>

**接入方式**　节点清单和详情按最近一次成功心跳显示本机回环、私网 HTTPS 或其他 HTTPS。旧客户端根据请求信息判断时标为“推断”，无法区分时显示“待确认”。在同一 Worker 入口连接的设备共用该入口的服务端证书，每台设备独立认证。仅凭私网地址不能区分直连与 VPN。

**证书管理**　管理员可在电脑导航栏或手机「更多」中打开[证书管理](docs/docker-stack.md#证书管理与手动续签)，查看局域网 Worker 入口的实际证书链、续签记录和告警。自动续签默认开启，支持暂停 1 小时、提前恢复和立即续签。

[三种使用方式与实测范围](docs/opensource.md) · [下载并安装 ClawPool 私有 npm 包](docs/npm-package.md) · [验收真实队列](connectors/README.md)

**首次部署**　[上游源码清单](upstream/sources.lock.json)记录每个依赖的锁定提交。GitHub 源码 ZIP 和控制端 ZIP 均不包含子模块内容，运行 `npm run upstream -- fetch --all` 即可补齐。公开的是[控制端模板](ops/server.env.example)和[执行机模板](ops/worker.env.example)。本机运行 `node ops/init.mjs http://127.0.0.1:4310` 后才会出现 `ops/server.env`。已有配置请保留，多机请改用节点能访问的 HTTPS 根地址。

### 本机演示

```sh
git clone https://github.com/HappyStupidChild/clawpool.git
cd clawpool
node demo.mjs
```

打开 [http://127.0.0.1:4311](http://127.0.0.1:4311)。在「新建任务」选择 `main`、填写标签 `report`，先点「派单预检」，核对设备后再提交，观察任务进入 `mini-02`。暂停它并再次提交，恢复后查看执行结果。要试同一台 Mac 内分发，请在新任务选择按角色分配，填写 `brief` 并选择 `mini-03`，连续派两项任务观察 `research` 和 `writer`。打开[用量统计](http://127.0.0.1:4311/#usage)可以试用模拟部门、用量和单价。演示只监听本机，数据存于内存，无需登录。请勿输入敏感内容或转发演示端口。

在[任务队列](http://127.0.0.1:4311/#jobs)点「新建任务 → 我的草稿」，选择「华东门店回访 · 待补充」，查看两份已选资料和固定的 `mini-03`。你可以修改指令，点「更新草稿」，再关闭并重新打开。演示数据保存在内存，重启后重置。正式部署中的手机和电脑可以用同一账号接着编辑。

打开[我的派单](http://127.0.0.1:4311/#sent)，搜索 `产品周会`，点「查看任务」核对目标和指令。再试一次新建任务，写一个好记的个人标题，提交后点「查看本次任务」核对回执编号。保存的标题在本人的草稿和派单记录里显示。

打开 [mini-03 的本机智能体](http://127.0.0.1:4311/#nodes/mini-03/agents/writer)，输入 `brief`，比较 `research` 和 `writer` 的可接单状态。选择一位成员，点「核对标准试单」即可查看这台 Mac 上这个智能体的验收情况。关闭检查窗口不会创建任务。

想看同一台 Mac 上的智能体分别忙了多久，等示例任务结束后打开[负载分析](http://127.0.0.1:4311/#load)。在 `mini-03` 一行点「查看成员」，再点某个智能体的「执行记录」。返回后可以继续比较。演示重启会清空记录。

想核对智能体能读到哪些资料，打开[资料库](http://127.0.0.1:4311/#files)，选「知识正文」，查 `缺货天数`。分别预览巡检记录和门店周报。巡检记录的附表在默认范围外。点「选取片段」，跳到第 3 处，选「仅本行」。核对南园店的补货建议后点「用于新任务」。还可以从全库加入 `本周简报要求.md`。

找同名智能体时，点顶部放大镜或按 **⌘ K / Ctrl K**，输入 `writer`。在结果中按设备 ID 区分两台 Mac，再输入 `mini-03 writer` 直接定位第三台。切到「任务」，输入 `main` 并点「查询」可以找回示例任务。[更多查找方式](docs/dispatch.md#快速查找)

想知道一台 Mac 停机后谁会受影响，打开[授权覆盖](http://127.0.0.1:4311/#coverage)，点「演练应用审批」并确认创建 3 条模拟请求。点「选择设备」，勾选 `mini-03`，点「移出影响评估 → 失去覆盖」。此时 `report` 从 1 台变成 0 台。点「实际预检」可以看到这台 Mac 仍在接单。评估只计算影响。正式环境要暂停新任务，请点「去维护检查」，确认后选择「暂停并跟踪」。

要在一组 Mac 上安排维护，打开[节点管理](http://127.0.0.1:4311/#nodes)，点「筛选与排序」。部门选「运营组」，智能体 ID 选 `writer`。点「选中全部匹配 → 查看已选」，核对 `mini-02` 和 `mini-03` 的设备编号。关闭清单后点「清空选择」。

在[接入诊断](http://127.0.0.1:4311/#connections)查看三台模拟设备。输入 `mini-03`，核对最近的心跳、Worker 版本和网关，再点「设备详情」查看智能体和接单设置。

等示例任务完成后，打开[结果中心](http://127.0.0.1:4311/#results)，点星标，再进「我的收藏 → 查看结果」。可以复制一份模拟结果或另存为 TXT。演示收藏会随演示进程重启清空。也可以在「查看结果 → 任务详情 → 编辑为新任务」把“上周”改成“本周”，核对后再提交，比较两条不同编号的记录。

想看一条任务怎么换机执行，可以打开[执行记录](http://127.0.0.1:4311/#executions)，点「演练自动重试」并确认。约 10 秒后刷新，比较同一个任务 ID 下两次执行的设备和智能体。点「执行轨迹」核对时间和用量。每次启动只创建一条演练任务，再次查看不会重发。

等示例任务完成后，进入[排队诊断](http://127.0.0.1:4311/#queue)，点「体验排队诊断」。手动提交后点「查看诊断」，找出三台模拟 Mac 都无法接单的原因。体验结束后从任务详情取消。

在[运维审批](http://127.0.0.1:4311/#commands)点「发起运维」，选两台 Mac 刷新设备信息。点「查看本批次」，逐台核对状态和回执。

在[工作流](http://127.0.0.1:4311/#workflows)点「体验示例」。先分别预检两个步骤，再点「启动工作流」。打开「步骤轨迹」查看 `mini-03` 上的简报岗位如何把输出交给 `mini-02` 的 `writer`。仅创建草稿时不会执行。

打开[智能体目录](http://127.0.0.1:4311/#agents)，点「岗位 → brief → 查看成员」。等演示任务结束后，3 台模拟 Mac 上的 4 个成员共提供 4 个空位。勾选「独占桌面」再查，空位变成 3 个。

在[应用接入](http://127.0.0.1:4311/#apps)打开已有演练请求。若尚未创建，点「演练应用审批 → 创建 3 条模拟请求」。批准第一条、拒绝第二条，再到「任务队列」打开任务详情核对审批记录。关闭审批窗口，在演练应用点击「核对回执 → 填入 3 个演练请求号 → 核对回执」，一次查看三笔请求。每次启动演示可创建一组，无需配置外部平台或令牌。

要核对应用费用，在上一步等待获批任务完成，点「应用月报 → 执行明细」。可看到 `approval-lab/report` 在 `mini-03` 上实际使用的智能体、Token 和估算金额。被拒绝或仍待审的两笔请求没有执行，不会计入月报。

### 接入第一批真机

1. **控制端**　从[发布页](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.117)下载控制端包并核验摘要。使用[局域网方案](docs/lan.md)时双击「启动局域网控制台.command」，选择固定内网 IP。跨办公室部署可选择[企业 VPN、公网域名](docs/network.md)或[同时开放两种入口](docs/mixed.md)。
2. **签发接入码**　在调度器本机访问 [http://127.0.0.1:4310](http://127.0.0.1:4310)，使用 `ops/server.env` 中的管理员令牌登录。点击「接入设备」，按部署方式填写 Worker 入口。给每台 Mac 填写节点 ID 和可选的设备名称。可批量编号，默认「连接后勾选」，无需预先知道智能体或并发。预览并确认签发。每台分别交付单行配置和专属一次性接入码，30 分钟内兑换。
3. **执行机**　管理员分发 [ClawPool-Worker.zip](https://github.com/HappyStupidChild/clawpool/releases/download/v1.0.0-rc.117/ClawPool-Worker.zip)。使用内部证书时另发公有根证书，核对指纹并保存为 `ops/root.crt`。把执行机解压到本机用户主目录下的专用目录（如 `~/ClawPool/mini-01/`），避开桌面、文稿和下载。每台 Mac 用运行 OpenClaw 的普通账号双击「执行机控制台.command」。在本机浏览器导入配置，核对证书、智能体和并发，预检通过后再输入接入码。登记后安装登录自启，在调度端检查心跳。禁止分发控制端目录、管理员密钥和服务器私钥。
4. **勾选接单设置**　在「接入跟踪」或「节点管理 → 设备详情」打开「勾选接单设置」。按本机回传的名称、ID 和模型选择成员，在下拉框选择整机共享并发。确认前不会派单，超出该 Mac 授权的部分需机主放行。已知完整配置时可在签发前切换到「预设配置」。
5. **验证**　在「接入设备 → 接入批次」检查心跳和配置差异。升级后还显示旧版本、或登记后一直没上线时，先用[接入诊断](docs/operations.md#接入诊断)核对。进入设备详情，核对真实硬件、网关、模型和可接单岗位。在「新建任务」选择岗位，先做[派单预检](docs/dispatch.md#派单预检)，再到「节点管理 → 投产检查」查看哪些智能体缺少成功记录。确认权限和费用后，可对受限 Agent 发出标准试单，再核验多机派发、掉线及恢复。需要远程运维时在执行机双击「配置执行机.command」，本地授予必要范围。
5. **交给同事使用**　在「用户权限 → 部门管理」核对部门，在「设备设置」选择归属。打开「岗位管理」勾选能承担同一岗位的智能体，再用「添加用户」给员工授权。员工用个人令牌从手机或电脑提交任务。[分配和收回权限](docs/operations.md#给员工分配岗位)

> [!IMPORTANT]
独立执行机支持[批量预置升级授权委托](docs/worker-updates.md#一次委托与批量预置)。普通升级保留原设置，勾选「同时启用最高管理权限」后，已委托设备在签名升级核验通过时自动应用。

> 当前是 **v1.0.0-rc.117 候选版**。首次部署前请把快照密钥单独托管。正式接入业务前完成[现场验收](docs/acceptance.md)，尤其要验证真实模型、权限、跨网连接和机外恢复。先升级调度器，再更新各 Mac 的 Worker。默认启用[本地加密结果补传](docs/delivery.md)。

### 手机与其他 Agent 平台怎么接入

| 使用者 | 默认地址示例 | 使用方式 |
| --- | --- | --- |
| 手机、平板上的团队成员 | `https://192.168.1.50:9445` | 在可信内网或 VPN 打开[移动控制台](docs/access.md)，用个人令牌登录 |
| Dify、n8n、另一套 OpenClaw 等 | `https://192.168.1.50:9444` | [创建应用](docs/apps.md)，交付绑定地址和专属令牌。从「接入示例」复制 MCP 或 OpenAPI 地址 |
| 每台 Mac 上的 Worker | `https://192.168.1.50:9443` | 只用于登记、心跳、领取和回传任务 |

请将示例 IP 换成调度器地址。管理员可在「节点管理 → [接入地址](docs/access.md#在控制台确认接入地址)」分别复制各入口。前两个入口默认关闭。原生局域网用户完成初始接入后，在调度器上双击「配置远程入口.command」，选择需要的入口，核对并保存。排空在途任务后重启「启动局域网控制台.command」，按[证书指南](docs/access.md)配置客户端信任。手机直接使用浏览器。应用开发者可选用 [ClawPool-Apps.zip](https://github.com/HappyStupidChild/clawpool/releases/download/v1.0.0-rc.117/ClawPool-Apps.zip)，无需在执行机上安装它。

## 产品导览

### 配置修改后，设备真的生效了吗？

管理员从[集群核验](docs/images/fleet-verification.png)筛选需处理的设备，进入「设备配置 → 生效核验」对照目标和运行证据。识别出本地修改后，可以接受保存值或重新下发仍获授权的运行参数。[查看操作说明](docs/device-config.md) · [手机核验](docs/images/configuration-check-mobile.png)

![配置生效核验](docs/images/configuration-check.png)

管理员可在「管理中心 → 自愈策略」为单台或一批 Mac 设置 CPU、内存与磁盘保护线。先选一台空闲设备试用，再决定是否单独开启 Gateway 自动恢复。[查看保护范围和解除方法](docs/device-config.md#自愈策略) · [手机版配置](docs/images/healing-mobile.png)

![自愈策略](docs/images/healing.png)

派发订单、邮件或文件修改任务时，在「任务可靠性」选择实际操作类型，填写不含凭据的业务编号。发生异常后，进入「管理中心 → 任务核查」核对迟到的回执，再决定是否结案。编号防重仅覆盖使用该策略的派单，外部系统的执行结果仍须核对。[操作说明](docs/delivery.md#任务可靠性) · [手机核查](docs/images/reliability-mobile.png)

![业务任务核查](docs/images/reliability.png)

### 查看 OpenClaw 升级策略

在「管理中心 → 版本与升级」核对当前版本、最新版本、升级策略和升级状态。开启官方稳定版托管后，可在「高级设置」查看固定版本清单。使用[执行机控制台](docs/images/worker-upgrade.png)修改清单后，已登记的 rc.72 及更新版 Worker 会在下一次心跳同步。[查看手机版](docs/images/openclaw-upgrade-mobile.png) · [查看升级步骤](docs/openclaw-upgrades.md)

![托管设备的升级策略和状态](docs/images/openclaw-upgrade.png)

### 查看 Mac 的 IP 和位置

管理员打开「节点管理 → 设备详情 → 网络与位置」，可查看「设备 IP」、地址类型和安装位置。使用 rc.71 或更新版 Worker 时，点击「用 Apple 地图查地址」可查询当前定位附近的街道。所有已登记的新版 Mac Worker 默认使用 macOS 定位，需机主允许。Worker 在线时每小时更新一次，管理员也可点「刷新定位」。rc.116 起新接入设备默认每小时用保留三位小数的坐标向 Apple 地图查询参考地址，可改为每 6、12 小时或仅手动，已有设置保持不变。没有系统位置时，可按企业配置的私网网段提示大致地区。

<table>
  <tr>
    <td width="64%"><img src="./docs/images/device-location.png" alt="电脑端核对设备的 IPv4、IPv6、机柜和定位时间" width="100%"></td>
    <td width="36%"><img src="./docs/images/device-location-mobile.png" alt="手机查看同一设备的位置精度和失效时间" width="100%"></td>
  </tr>
</table>

图中地址、坐标和工位均为样例。[位置来源与隐私设置](docs/operations.md#设备网络与位置) · [更新旧版面板](docs/worker-updates.md)

### 拖动节点编排工作流

常规工作流按步骤或并行组的先后顺序执行。需要自由连接分支、调整线条走向时，请打开[工作流画布](docs/studio.md#调整连线)。

在「工作流 → 新建工作流」中点击连线上的加号插入一步，从一个节点的蓝色圆点拖到另一节点调整实际派单顺序。点「表单」可继续编辑同一份草稿。启动前请逐步预检每台 Mac 的接单条件。[画布操作](docs/business.md#多步工作流)

<table><tr>
  <td width="72%"><img src="docs/images/flow-canvas.png" alt="桌面常规工作流，岗位整理、周报撰写与行动跟进"></td>
  <td width="28%"><img src="docs/images/flow-canvas-mobile.png" alt="手机上的常规工作流与步骤设置"></td>
</tr></table>

截图来自演示环境。画布交互参考 [Dify](https://github.com/langgenius/dify)，由 ClawPool 负责派单和交接。

打开步骤里的「并行、等待与条件」，可让多个岗位同时调研。汇总步骤会等整组成功再接收结果。重要步骤可先等待管理员核对指令。[操作说明](docs/business.md#并行汇总与审批) · [手机审批](docs/images/workflow-groups-mobile.png)

![并行调研与汇总](docs/images/workflow-groups.png)

### 把结果和文件交给另一台 Mac

在「结果中心 → 查看结果 → 交给下一位」选中本人已完成的结果，再选择接手的智能体或岗位。也可以在「新建任务 → 交接资料与产出文件」补充背景、选择历史结果和资料，指定要交付的文件名。核对后提交。

例如，让第一台 Mac 生成 `汇总.xlsx`，第二台复核，第三台同时读取汇总表和复核意见。工作流的「共享背景及资料」供多步共用，每步可在「交接与产出」单独选择前序结果和资料。接收附件或交付文件需要支持附件的正式 Worker，演示环境只传文字。[跨设备交接指南](docs/business.md#跨设备交接结果与资料) · [三步示例](docs/business.md#让不同步骤收到不同资料)

### 从手机安排工作日晨报

<table>
  <tr>
    <td width="31%"><img src="./docs/images/schedules-mobile.png" alt="手机查看定时计划、下次运行时间和待复核提醒" width="100%"></td>
    <td width="69%" valign="top">
      <b>给一个岗位安排工作日早上九点的简报</b><br><br>
      在「任务队列 → 定时派单」选个人模板，选择单个智能体或一个角色。核对地区时区、总次数和下次日期，确认后即可关闭网页。<br><br>
      <b>一次执行失败，次日会怎样</b><br><br>
      图里的「工作日晨报」已自动暂停。点「待复核」打开原任务，核对实际结果和下一次派单时间，再决定是否恢复。错过 10 分钟的时点会跳过，排队 30 分钟未领会撤回。<br><br>
      <a href="./docs/schedules.md">用一次模拟派单熟悉流程 →</a><br>
      <sub>截图使用模拟数据。正式派单可能产生费用。升级不会创建任何计划。</sub>
    </td>
  </tr>
</table>

<details>
  <summary>查看电脑端定时派单</summary>
  <img src="./docs/images/schedules.png" alt="电脑查看定时计划与复核入口" width="100%">
</details>

### 第一批 Mac 已上线，哪些智能体还没验证

<table>
  <tr>
    <td width="31%"><img src="./docs/images/readiness-mobile.png" alt="手机投产检查中 3 台设备有 2 台通过，上海办公室有 1 项待处理" width="100%"></td>
    <td width="69%" valign="top">
      <b>3 台设备、6 个智能体，哪一项还缺记录</b><br><br>
      这个例子里，上海办公室的 writer 没有近期成功轨迹。打开「节点管理 → 投产检查」，在第一个未通过的设备下就能找到它。<br><br>
      <b>只测试缺少证据的岗位</b><br><br>
      先查设备与授权。勾选 writer，核对固定指令和模型额度后再决定是否发送。收到结果后选择「复查标准试单」，确认回复是否匹配。<br><br>
      <a href="./docs/acceptance.md">投产检查与试单验收 →</a><br>
      <sub>界面截图使用模拟数据。读取报告不调用模型，正式试单可能计费。</sub>
    </td>
  </tr>
</table>

<details>
  <summary>查看电脑端投产检查</summary>
  <img src="./docs/images/readiness.png" alt="电脑端投产检查中，上海办公室的 writer 缺少成功执行记录" width="100%">
</details>

### 监控 Worker 入口的证书

在「证书管理」核对实际证书链、自动续签开关与最近成功时间。图中的证书日期来自样例，请以自己调度端的最新体检为准。多台 Mac 可共用同一入口。体检报告缺失时，先按[排查步骤](docs/docker-stack.md#体检或证书报告异常)恢复监控，再判断是否需要手动续签。

<table>
  <tr>
    <td width="75%"><img src="./docs/images/certificate-monitor.png" width="100%" alt="示例入口的自动续签状态、证书链和续签历史"></td>
    <td width="25%"><img src="./docs/images/certificate-monitor-mobile.png" width="100%" alt="手机查看同一入口的续签情况"></td>
  </tr>
</table>

### 手机上查看集群，审批其他平台的请求

<table>
  <tr>
    <td width="27%" valign="top"><img src="./docs/images/mobile.png" alt="手机集群概览和底部导航" width="100%"></td>
    <td width="73%" valign="top"><img src="./docs/images/apps.png" alt="外部平台的应用授权、审批与使用统计" width="100%"><br><br>
    <b>一次简报任务如何完成</b><br><br>
    ① 在 <code>mini-01</code> 和 <code>mini-02</code> 上核对智能体 <code>writer</code>，确认两台设备都带有 <code>office</code> 标签。<br>
    ② 在「应用接入」为销售周报助手发布 <code>brief</code>，指定 <code>writer</code>，勾选这两台 Mac 和逐次审批。<br>
    ③ 业务平台提交内容和唯一请求号，管理员在手机核对原文并批准。<br>
    ④ 调度器匹配空闲智能体，业务平台凭任务 ID 查询结果。<br><br>
    <a href="./docs/apps.md">完整试单步骤 →</a>　<a href="./docs/platforms.md">各平台配置 →</a><br>
    <sub>图中使用离线样例，未连接真实业务平台。可在「编辑资料」核对负责人和环境，联调前先暂停新单。</sub></td>
  </tr>
</table>

### 在手机上复用指令、找回任务

<table>
  <tr>
    <td width="26%"><img src="./docs/images/template-mobile.png" alt="员工在手机上预览自己的周报模板" width="100%"></td>
    <td width="26%"><img src="./docs/images/receipt-mobile.png" alt="断网后查询回执，找回原任务并查看状态" width="100%"></td>
    <td width="48%" valign="top">
      <b>每周都要提交相似的工作</b><br><br>
      在「新建任务」填好指令，点「存为模板」。下次从「我的模板」选中它，核对当前资料，指定智能体再提交。<br><br>
      <b>刚提交就断网了</b><br><br>
      回到原标签页，先点「查询回执」。找到就能打开详情。也可在「我的任务」中点「搜索历史」查找旧单。<br><br>
      <a href="./docs/dispatch.md">查看操作和异常处理 →</a><br>
      <sub>手机浏览器模拟界面，使用示例员工和任务。</sub>
    </td>
  </tr>
</table>

### 设备离线后，任务由哪台 Mac 接手

<table>
  <tr>
    <td width="26%"><img src="./docs/images/impact-mobile.png" alt="设备离线时待核查、执行中与指定排队的任务" width="100%"></td>
    <td width="26%"><img src="./docs/images/attempts-mobile.png" alt="一次跨三台 Mac 的任务执行轨迹" width="100%"></td>
    <td width="48%" valign="top">
      <b>Mac 离线了，先处理哪一单</b><br><br>
      从「查看影响」打开设备，先核对待核查和执行中的任务。指定排队的任务可以直接打开派单诊断。<br><br>
      <b>重派成功了，第一台还执行过吗</b><br><br>
      打开「执行轨迹」核对每一次领取。前一次结果不确定时，先到原设备和业务系统核实，避免重复操作。<br><br>
      <a href="./docs/tracking.md">设备失联处置指南 →</a><br>
      <sub>手机界面使用模拟数据，旧版没有采集的轨迹会注明缺失。</sub>
    </td>
  </tr>
</table>

### 恢复联网后，怎样核对第一台 Mac 的结果

<table>
  <tr>
    <td width="31%"><img src="./docs/images/late-mobile.png" alt="手机核查原任务两次执行和第一台设备补传的结果" width="100%"></td>
    <td width="69%" valign="top">
      <b>同一个任务，先后由两台 Mac 处理</b><br><br>
      示例中的任务允许重派。第一台设备失联，第二台完成了任务。第一台稍后补传成功，控制台把证据放回第 1 次执行，保留第 2 次的结果。<br><br>
      <b>原业务可能已完成，先核对再决定</b><br><br>
      打开「节点管理 → 补传结果」查看原设备、智能体和收到时间。管理员可调阅原文。对照业务单据确认是否重复，避免再发一次。<br><br>
      <a href="./docs/delivery.md">回传队列与核查说明 →</a><br>
      <sub>截图使用模拟数据。默认任务失联后会等待人工核查。</sub>
    </td>
  </tr>
</table>

### 值班时，先看哪些任务需要人处理

<p align="center">
  <img src="./docs/images/duty.png" alt="值班概览中有 27 项任务排队超过 5 分钟、1 项结果待核查，最近一次快照失败" width="100%">
  <br><sub>值班示例 · 3 台设备中有 2 台在线，6 个并发名额还剩 1 个，mini-03 失联</sub>
</p>

从「待处理」进入排队列表，选择「诊断」核对每台候选 Mac 的状态。打开任务详情也可以直接检查刚提交的任务。监控接入见[值班手册](observability/README.md)。

<details>
  <summary>查看管理员审计查询和导出</summary>

  <img src="./docs/images/audit.png" alt="审计记录，按操作人、关键词和时间范围查询模拟数据" width="100%">

  「操作日志」显示近期事件。管理员进入「审计记录」可翻阅更早的审计，筛选后导出当前一页的 JSON。[权限和操作指南](docs/operations.md)
</details>

### 选中一台 Mac，管理它的 OpenClaw

<p align="center">
  <img src="./docs/images/device.png" alt="节点详情页，显示设备信息、OpenClaw 状态与维护入口" width="100%">
  <br><sub>设备详情 · 模拟数据 · 正式环境由管理员绑定 RustDesk ID</sub>
</p>

| 工作场景 | 控制台操作 |
| --- | --- |
| 检查一台 Mac 为什么没接任务 | 比对心跳、Gateway 健康、已发现 Agent、本机授权和集群策略 |
| 调整一批设备 | 按组设定并发及岗位范围，选中设备提交运维，等待当前任务排空 |
| 运行桌面自动化 | 标记「独占桌面」，同一台 Mac 的这类任务逐个执行 |
| 调研、初稿、复核 | 创建 2 至 12 步顺序工作流，按步选择共享背景、前序结果和文件 |
| 换手机或办理离职 | 在「用户权限」换发个人令牌，或核对工作后永久停用。两项操作都需要输入用户 ID 确认 |
| 管理部门与岗位 | 在「用户权限」查看自动发现的部门和岗位、设置中文名、批量分配智能体、核对授权员工及设备。支持归档和恢复 |
| 给员工分配岗位 | 修改同部门派单范围可保留令牌。跨部门或改角色时，先预览对工作和权限的影响，再一次完成新旧账号交接。[操作指南](docs/operations.md#管理部门岗位和调岗) |
| 员工查找业务资料 | 在本部门资料库检索关键词。可引用最多 3 份知识片段，或在交接时选择最多 6 份资料传递全文或附件 |
| Worker 异常时排障 | [RustDesk 远程桌面](docs/remote.md)支持巡检快捷连接、其他维护原因和经批准的无人值守设备 |
| 核算和恢复 | 设置部门月预算、查看预警、核对月报、导出费用预估、维护模型单价，检查快照与待核查任务 |

### 把验证好的岗位用到多台 Mac

<table>
  <tr>
    <td width="73%" valign="top"><img src="./docs/images/blueprints.png" alt="批量对比多个 Mac 上的岗位设置" width="100%"><br><br>
    <b>从一个已验证的岗位开始</b><br><br>
    ① 在「智能体与技能」中选中一个 Agent，点「存为岗位方案」。<br>
    ② 选择目标设备，对比原角色、并发和技能。一次最多确认 50 个智能体。<br>
    ③ 从概览检查偏差。在「应用记录」中核对整批回退的原值。<br><br>
    <a href="./docs/blueprints.md">查看前提、应用与恢复步骤 →</a><br>
    <sub>模拟设备。保留暂停状态，技能只做核验。工作区、账号与模型不随方案复制。</sub></td>
    <td width="27%" valign="top"><img src="./docs/images/blueprints-mobile.png" alt="在手机上核对待应用的岗位差异" width="100%"></td>
  </tr>
</table>

### 单机多智能体

<p align="center">
  <img src="./docs/images/agents.png" alt="同一台 Mac 发现 5 个智能体，4 个参与调度，整机并发上限为 6" width="100%">
  <br><sub>智能体与技能 · 在一台设备上分别管理岗位、用量和技能</sub>
</p>

<details>
  <summary>查看设备电源、开机通道与凭据管理</summary>

  <p align="center">
    <img src="./docs/images/power.png" alt="模拟设备的电源与安全管理页" width="100%">
    <br><sub>电源与安全 · 模拟设备，实际操作按本机权限与硬件条件开放</sub>
  </p>

  关机后，需要独立的开机通道。启用 FileVault 的设备仍需授权解锁，用户级 Worker 依赖用户登录。[接入与验证指南](docs/start-and-unlock.md)
</details>

## 系统架构

```mermaid
flowchart LR
  U[管理员与员工] --> C[ClawPool 控制台与 API]
  P[手机或平板] -->|管理 HTTPS| C
  E[其他 Agent 平台] -->|MCP 或 HTTP| S[应用授权、审批与配额]
  S --> C
  I[飞书 / 企业微信 / Paperclip] --> R[受限集成入口]
  Q[BullMQ / Temporal] --> R
  R --> C
  C --> D[(SQLite 队列与审计)]
  D --> B[加密快照]
  A[Mac A · Worker] -->|内网 HTTPS| C
  Z[Mac B · Worker] -->|VPN 或公网 HTTPS| C
  A --> G[本机 OpenClaw · 多 Agent]
  Z --> H[本机 OpenClaw · 多 Agent]
  G -.-> L[可选 LiteLLM]
  H -.-> L
  M[Prometheus / Grafana] -.-> C
  U -.->|独立授权| T[RustDesk 远程桌面]
  C -.->|预先绑定| O[NanoMDM 或 Home Assistant]
  U -.->|另行认证| V[Bitwarden 企业保险库]
```

调度器只运行一个实例，执行机主动领取任务。队列、运维和文件保存在控制端，原有模型凭据、工作区和配置副本保留在各台 Mac。第三方服务按需部署，核心控制端和执行端仅使用 Node.js 内置模块。

## 文档中心

[查看本版全部界面截图](docs/screenshots.md) · [应用资料与环境](docs/apps.md#管理应用资料) · [暂停与恢复新单](docs/apps.md#暂停与恢复新单)

| 主题 | 指南 |
| --- | --- |
| 手机与应用 | [手机登录与证书](docs/access.md) · [手机提醒](docs/notifications.md) · [首条应用任务](docs/apps.md) · [审批中心](docs/apps.md#应用审批中心) · [MCP 与命令行](docs/mcp.md) · [各平台示例](docs/platforms.md) · [OpenAPI](integrations/openapi.json) |
| 网络与安装 | [同一办公室](docs/lan.md) · [VPN 与公网](docs/network.md) · [混合接入](docs/mixed.md) · [容器与后台运行](ops/README.md) |
| 管理 Mac | [执行机接入](docs/worker-quickstart.md) · [接入诊断](docs/operations.md#接入诊断) · [授权覆盖](docs/operations.md#授权覆盖) · [维护检查](docs/operations.md#维护检查) · [本地授权与配置恢复](docs/worker-management.md) · [RustDesk 自托管](docs/remote.md) |
| 电源与加密 | [关机、定时启动和断电恢复](docs/power.md) · [NanoMDM 与 LOM](docs/lom.md) · [送电、Bitwarden 与 FileVault](docs/start-and-unlock.md) |
| 派单与计划 | [快速查找](docs/dispatch.md#快速查找) · [手机派单和回执](docs/dispatch.md) · [日报、周报和复核](docs/schedules.md) |
| 业务与权限 | [调度与权限](docs/operations.md) · [设备任务追踪](docs/tracking.md) · [补传核查](docs/delivery.md) · [工作流与消息](docs/business.md) · [API](docs/api.md) |
| OpenClaw | [执行与会话](docs/worker.md) · [岗位模板及技能分发](fleet/README.md) · [OpenClaw 官方文档](https://docs.openclaw.ai/) |
| 基础服务 | [BullMQ 和 Temporal](connectors/README.md) · [LiteLLM、Prometheus、Grafana](observability/README.md) · [部门月预算](docs/ledger.md#设置部门月预算) · [应用月报](docs/ledger.md#应用与能力月报) · [用量月报](docs/ledger.md) · [累计用量](docs/accounting.md) |
| 生产准备 | [加密快照与恢复演练](docs/recovery.md) · [投产验收](docs/acceptance.md) · [版本变更](CHANGELOG.md) |

## 开发与验收

更新界面后，用相同版本的前端和隔离样例重新截图，核对图注和设备状态，再更新[界面图册](docs/screenshots.md)。发布后，在含发布标签的完整克隆中运行 `node qa/doc-images.mjs --tags`，逐张比对本版图片与发布文件，并核对历史截图在各版本中的路径。

```sh
(cd connectors && npm ci --ignore-scripts)
(cd qa && npm ci --ignore-scripts)
npm run verify
# 如需从当前干净的 Git 提交构建并验证三个包
npm run verify -- --release
```

`npm run verify` 运行核心、连接器、桌面和手机交互及模拟调度测试。Python 示例测试需要 Python 3.9+。可指定 `PROMTOOL_PATH` 为已校验的 `promtool` 绝对路径，一并执行告警规则检查和时间测试。如需同时验证 WebKit，可在项目根目录使用下列命令。浏览器二进制文件保存在本项目的 `.local/tmp`，仅用于测试。

```sh
mkdir -p .local/tmp
export PLAYWRIGHT_BROWSERS_PATH="$PWD/.local/tmp/qa-browsers"
TMPDIR="$PWD/.local/tmp" node qa/node_modules/playwright-core/cli.js install webkit
CLAWPOOL_TEST_WEBKIT=1 npm run verify
```

如果本机已有 Caddy，可设置 `CADDY_PATH` 为可执行文件的绝对路径，`npm run verify` 将额外验证混合入口与应用入口的回环代理。执行机预检测试使用隔离的模拟 OpenClaw、伪终端和回环 HTTPS。

完整 Git 克隆还可运行 `node qa/upgrade.mjs`，从 [脚本固定的 53 个版本](qa/upgrade.mjs)（rc.3 至 rc.55）生成隔离数据库，验证正常升级和灾备恢复。它不会访问真实部署。浏览器测试默认使用 macOS 上的 Google Chrome，其他安装路径设置 `CHROME_PATH`。员工派单演练在 3 个部门的 30 台模拟 Mac 上配置 600 个智能体，并发领取 150 条任务，检查撤权和跨部门隔离。调度验证在回环网络模拟 100 个节点领取 300 个任务，并在 30 台模拟 Mac、600 个 Agent 上验证 60 批标准试单与备份阻断条件。智能体目录测试核对 600 个智能体的 24 页记录、31 个交叠岗位、150 个共享空位和 30 把桌面锁。工作流历史测试逐页核对 2,000 条模拟流程和早期步骤任务号，手机演示覆盖两台 Mac 依次接单。审批测试使用 2,000 条 16,000 字符的合成请求，逐项核对 80 页的顺序与去重，并模拟 300 名管理员分别收到一条合并提醒。应用工单测试包含 64 个应用、10,048 份模拟工单和 24 个并发精确查询。另有 150 份计划在 30 台模拟 Mac 上同时到期的测试，覆盖长时间停机、跳过与撤回。月报验证使用 173,001 条合成记录，覆盖跨月补传、不同分组与导出上限。实际模型吞吐量需要现场压测。打包命令读取 Git 最新提交，发布验证使用本机解压工具和模拟 CLI。真实测试机完成授权和试单后，在调度器本机运行只读检查，可省略 `--nodes` 以检查所有设备。

```sh
node --env-file=ops/server.env ops/acceptance.mjs --nodes mini-01,mini-02 --all-agents --require-attempts --require-version --require-outbox --hours 24
```

**当前边界**　控制端宕机期间无法继续派发新任务。快照支持人工灾备恢复。系统级设备管理、企业单点登录、模型硬预算及机外存储由企业已有基础设施负责。跨机交接只传递选定的背景、结果和资料，不自动迁移浏览器、工作区及登录状态。RustDesk 会话由独立客户端授权和审计。

## 版权与许可

Copyright © 2026 ClawPool contributors.

ClawPool 原创代码采用 [Apache License 2.0](LICENSE)，允许在遵守协议的前提下使用、修改、商用和再分发。再分发时请附带许可证，保留适用的版权、署名和 [NOTICE](NOTICE) 声明，并在修改过的文件中显著标明变更。专利授权、商标使用限制和免责声明见协议原文。

第三方代码、软件包和独立服务保留各自的版权和许可。控制台的 [二维码代码](web/qrcode.js) 改编自 Project Nayuki 的 QR Code generator v1.8.0，按 MIT 许可分发，原版权、许可和免责声明保留在文件头。感谢 Chen, Yi-Cyuan 的 [js-sha256](https://github.com/emn178/js-sha256)，浏览器使用其 MIT 许可的 0.11.1 版增量校验文件。

[第三方版权与许可清单](THIRD_PARTY_NOTICES.md) 将署名和许可原文链接到[锁定的上游版本](upstream/sources.lock.json)。Redis 7.4.12 采用 RSALv2 或 SSPLv1，Grafana 和 RustDesk 涉及 AGPL，LiteLLM 与 Bitwarden 的部分目录另有许可。对外提供服务、修改组件或再分发镜像前，请核对实际版本的适用条款。

## 鸣谢

感谢以下项目的作者、维护者和贡献者。

| 领域 | 项目与贡献 |
| --- | --- |
| 多智能体与协作 | [OpenClaw](https://github.com/openclaw/openclaw) 提供 Mac 上的智能体执行环境，[Paperclip](https://github.com/paperclipai/paperclip) 提供可选的企业任务入口 |
| 队列与工作流 | [BullMQ](https://github.com/taskforcesh/bullmq)、[ioredis](https://github.com/redis/ioredis)、[Redis](https://github.com/redis/redis) 与 [Temporal](https://github.com/temporalio/temporal) 支持外部任务分发 |
| 网关与可观测性 | [LiteLLM](https://github.com/BerriAI/litellm)、[PostgreSQL](https://github.com/postgres/postgres)、[Prometheus](https://github.com/prometheus/prometheus)、[Grafana](https://github.com/grafana/grafana)、[Caddy](https://github.com/caddyserver/caddy) |
| 设备运维 | [RustDesk](https://github.com/rustdesk/rustdesk)、[NanoMDM](https://github.com/micromdm/nanomdm)、[Home Assistant](https://github.com/home-assistant/core)、[Bitwarden](https://github.com/bitwarden/clients)、[ntfy](https://github.com/binwiederhier/ntfy) |
| 界面与验证 | [Project Nayuki](https://www.nayuki.io/page/qr-code-generator-library) 提供本地二维码实现，[Playwright](https://github.com/microsoft/playwright) 用于浏览器及移动端验收，[腾讯 WeKnora](https://github.com/Tencent/WeKnora) 为项目主页编排提供参考 |

[现有功能核查与入口对照](docs/usability-review.md) · [版本管理与发布核对](docs/releases.md)

## 版本动态

### v1.0.0-rc.117

Worker 可通过[企业批量预置或本机一次委托](docs/worker-updates.md#一次委托与批量预置)，在签名升级后按勾选自动启用管理权限。修复高负载 Mac 的 Gateway 与清单探测超时误报，避免因采集超时触发自动重启。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.117) · [授权委托界面](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.117/docs/images/upgrade-delegation.png)

### v1.0.0-rc.116

Worker 新增[回执复核与重新推送](docs/worker-updates.md#回执超时重新推送与同版修复)、同版修复和[管理权限申请](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.116/docs/images/worker-retry.png)。新接入设备默认每小时更新位置与参考地址。[OpenClaw 批量升级](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.116/docs/images/openclaw-batch.png)按版本筛选、分页选机，每批最多 50 台。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.116) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.116/docs/screenshots.md)

### v1.0.0-rc.115

[文件互传](docs/drive.md#扫描文件和双向发送)左栏可选择机器与空间。调度端主机匹配成功且有可用磁盘时，打开其他设备优先显示该主机磁盘。两个窗口可分别显示普通点号文件，启动磁盘新增根目录只读入口。请同步更新两侧 Worker。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.115) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.115/docs/screenshots.md)

### v1.0.0-rc.114

管理员可从[设备详情](docs/drive.md#扫描文件和双向发送)直接与指定 Mac 互传文件。受管 Worker 自动列出本机磁盘，磁盘读写可在「文件与网络」统一设置，无需逐个指定文件夹。执行机界面拆为三个分页，适配电脑和手机。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.114) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.114/docs/screenshots.md)

### v1.0.0-rc.113

[大文件互传](docs/drive.md#大文件与断点续传)支持按块校验、暂停和断线续传。设备与平台单文件默认各为 10 GiB。管理员可在[存储配额](docs/operations.md#调整存储配额)调整大小、并发、速度和文件类型。请同步升级参与传输的 Worker。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.113) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.113/docs/screenshots.md)

### v1.0.0-rc.112

调度端的[双栏文件互传](docs/drive.md#扫描文件和双向发送)支持混选文件与文件夹，按原目录结构双向复制。已有同名目录整夹跳过。本机可以直接「选文件夹」发送，执行机在授权范围内后台处理。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.112) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.112/docs/screenshots.md)

### v1.0.0-rc.111

[设备文件管理](docs/drive.md)支持自选文件夹授权、递归扫描和调度端双栏文件互传。执行机仅在已授权目录内后台处理。参考地址可在执行机设置每 1、6 或 12 小时自动更新。请先升级调度端，再升级 Worker。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.111) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.111/docs/screenshots.md)

### v1.0.0-rc.110

修复并发备份互删、任务误报成功和旧页面回收新增资料的问题。恢复远程管理页的桌面连接，保护多人改绑和未提交的编辑。请先更新调度端并刷新页面，再分批更新 Worker，以启用新的 OpenClaw 回执判定。

[平台核查记录](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.110/docs/usability-review.md) · [下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.110) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.110/docs/screenshots.md)

### v1.0.0-rc.109

统一共享浏览器和桌面的派单余量，修复审批卡住、重试漏提醒、定时任务漏触发、备份跨页漏报和多行编辑丢失首行问题。已有设备继续使用原授权。

[平台核查记录](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.109/docs/usability-review.md) · [下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.109) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.109/docs/screenshots.md)

### v1.0.0-rc.108

[工作流画布](docs/studio.md#节点与限制)补齐 15 类节点的设置说明。智能体和浏览器可设优先级、超时，模型支持系统指令，知识检索可选条数，循环和汇合可定制分隔符。定时可换算单位，文件显示完整目录和版本。点「检查」可核对配置和资源授权，不会开始执行。常规工作流改进并行规则和条件来源的提示。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.108) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.108/docs/screenshots.md)

### v1.0.0-rc.107

修复[工作流画布](docs/studio.md#调整连线)选中线后用工具栏误删上次所选节点的问题。点线显示「断开连线」，点卡片显示「删除节点」。断开后保留两端配置，连续按删除键不会误删节点。两个工作流入口补充了适用场景。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.107) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.107/docs/screenshots.md)

### v1.0.0-rc.106

[工作流画布](docs/studio.md#调整连线)支持拖动已有连线绕开节点，点选连线后可拖动起点或终点改接。改接起点时同步更新直接引用。可撤销、重做或恢复自动布线，保存版本后再次打开仍保留手动调整的路线。常规工作流继续按步骤或并行组的顺序执行。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.106) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.106/docs/screenshots.md)

### v1.0.0-rc.105

[工作流画布](docs/studio.md)支持拖线新建分支、在线上插入节点、多选复制、撤销重做和自动排版。文本处理节点可以提取 JSON 字段或替换文字。[常规工作流](docs/business.md#多步工作流)和画布都可以按设备定位同名智能体。原来使用自动调度的步骤保持原策略。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.105) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.105/docs/screenshots.md)

### v1.0.0-rc.104

[管理中心](docs/operations.md)在概览和各子页统一显示切换栏。修复跨模块返回时页面未切换、快捷查找落到错误子页和旧项目书签高亮错误。合并重复入口与刷新按钮，统一桌面和手机控件。[全站核查记录](docs/usability-review.md)

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.104) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.104/docs/screenshots.md)

### v1.0.0-rc.103

[首次接入](docs/network.md)可直接勾选接单成员，保存前重新核对清单。团队页和项目看板分工更清楚，管理概览减少重复入口。修复[画布](docs/studio.md)回执丢失后重复运行、配置报告滞后和任务核查断线恢复问题。统一通用表单、状态色与移动端按钮尺寸。[本轮核查记录](docs/usability-review.md)

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.103) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.103/docs/screenshots.md)

### v1.0.0-rc.102

修复[对话交接](docs/conversations.md)丢回执后重复派单、慢网切换会话和失败消息丢失。运维记录随连接恢复，详情跟进状态变化。统一电脑和手机的快捷入口、提醒归属与多处按钮尺寸。[现有功能核查](docs/usability-review.md)列出了各角色路径和重复展示的处理建议。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.102) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.102/docs/screenshots.md)

### v1.0.0-rc.101

修复 [Worker 同版发布核验](docs/worker-updates.md#管理员日常操作)和[证书续签模式识别](docs/docker-stack.md)。[反复中断](docs/operations.md#离线巡检)显示自动移出时间，设备恢复后可核对任务并移出个人待处理。修复项目看板空态三栏错位。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.101) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.101/docs/screenshots.md)

### v1.0.0-rc.100

新增智能体群聊和项目管理入口，手机端可在「更多」中打开。支持单聊与群聊分开查找、切换入口保留草稿、项目筛选和项目详情直达。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.100) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.100/docs/screenshots.md)

### v1.0.0-rc.99

员工卡片可直接复制和迁移档案，保留工作班次、岗位策略与主管关系。值班助手支持查看完整模型差异，按智能体分批预览。修复班次外的企业应用任务被误判为授权失效的问题。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.99) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.99/docs/screenshots.md)

### v1.0.0-rc.98

新增企业应用市场。员工按本人权限提交表单和文件，管理员可保存草稿、发布版本、审批、下架和恢复历史快照。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.98) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.98/docs/screenshots.md)

### v1.0.0-rc.97

新增使用分析、成本分析和员工绩效。跨设备重试按任务号去重，费用逐次核对，缺失用量和历史档案单列。支持查看趋势和导出分组报表。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.97) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.97/docs/screenshots.md)

### v1.0.0-rc.96

新增消息中心，汇集个人提醒、工作进展、审批与异常。支持稍后提醒和分类推送。批量已读保留待办状态。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.96) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.96/docs/screenshots.md)

### v1.0.0-rc.95

自动化中心支持条件触发、定时执行和工作流联动。可设置持续时长、冷却时间和总次数。规则默认不启用，恢复备份后需重新核对。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.95) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.95/docs/screenshots.md)

### v1.0.0-rc.94

新增员工工作台，支持六种常见场景、个人常用任务、授权复核与任务动态。可从同一入口填写任务、安排定时派单或发起对话。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.94) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.94/docs/screenshots.md)

### v1.0.0-rc.93

新增技能市场、指令审核、版本对照和多设备分发。支持在同一台 Mac 上选择多个独立智能体。需要 rc.93 或更新兼容版 Worker，新增安装权限默认关闭。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.93) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.93/docs/screenshots.md)

### v1.0.0-rc.92

新增 API 管理、业务表单和版本记录。管理员可以按应用和能力准备交付文件，分阶段把文本调用迁移到表单。本版应用接入仅做静态核查和样例截图，未联调第三方平台。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.92) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.92/docs/screenshots.md)

### v1.0.0-rc.91

新增远程管理中心。管理员可以按设备授权批量读取清单、逐项确认变更，并在运维记录中核对回执。新权限默认关闭。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.91) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.91/docs/screenshots.md)

### v1.0.0-rc.90

新增工作流画布、14 类可执行节点和四个起步模板。运行记录按版本保存，能查看输入、输出和分支路径。原工作流和历史记录继续可用。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.90) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.90/docs/screenshots.md)

### v1.0.0-rc.89

新增企业知识库，支持 Office 文档、PDF 文字层、图片 OCR、公开网页采集和文件夹按需同步。提问前可核对来源，执行时复核权限与资料版本。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.89) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.89/docs/screenshots.md)

### v1.0.0-rc.88

新增统一对话、团队协作、员工档案、业务模型中心与文件管理。值班助手支持多会话、流式回答、定时汇报和批量操作预览。设备目录共享默认关闭，原生会话和目录共享需升级 Worker。

[下载此版本](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.88) · [本版图册](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.88/docs/screenshots.md)

下方历史截图来自各自的发布标签。查当前操作界面请看[本版图册](docs/screenshots.md)。

### v1.0.0-rc.87

[存储配额](docs/operations.md#调整存储配额)随实时空间调整上限，自动换算 GiB、TiB。管理页统一常用操作组的对齐和触控尺寸，补充[Worker 升级清理说明](docs/worker-updates.md#远程升级的磁盘占用)。

### v1.0.0-rc.86

[存储配额](docs/operations.md#调整存储配额)按实际可用空间和任务预留估算可分配容量。[运行模板](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.86/docs/images/runtime-create.png)可参考设备已有配置，区分已发现模型与可下发范围。统一用户权限和节点管理的操作按钮。

### v1.0.0-rc.85

补齐[手机管理](docs/access.md)的设备配置、备份、版本核验和工作流模板等操作。新增[部署一致性检查](docs/opensource.md#检查仓库同步)，可核对源码、Docker 调度端运行文件和 GitHub 发布附件。修正空模型网关状态和 Docker 接入证书的检查提示。

### v1.0.0-rc.84

值班助手新增[模型接入](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.84/docs/images/oncall-model.png)、[预置模式](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.84/docs/images/oncall-modes.png)、密钥轮换、服务核验和备用模型。补齐手机管理入口。[使用说明](docs/operations-agent.md)

### v1.0.0-rc.83

[值班助手](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.83/docs/images/oncall.png)支持按完成条件跟踪设备，连续两轮核实新的心跳后在原对话汇报。可查看等待原因、最后检查和结束结果。[手机界面](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.83/docs/images/oncall-mobile.png) · [使用说明](docs/operations-agent.md)

### v1.0.0-rc.82

[调度主备](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.82/docs/images/availability.png)新增 PostgreSQL 共享状态、故障选主、计划切换、离线迁移和升级前加密校验。保留 SQLite 单机模式。[部署指南](docs/availability.md) · [手机主备页](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.82/docs/images/availability-mobile.png)

### v1.0.0-rc.81

[值班助手](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.81/docs/images/oncall.png)支持关掉网页后继续巡检，按设备和操作勾选权限，在对话里预览变更、发起操作、持续跟踪并接管异常。[手机版](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.81/docs/images/oncall-mobile.png) · [配置与权限](docs/operations-agent.md)

### v1.0.0-rc.80

工作流新增[并行汇总](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.80/docs/images/workflow-groups.png)、[手机审批](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.80/docs/images/workflow-groups-mobile.png)、定时等待与条件指令。重启后继续等待原有决定，失败分支经核查可单独恢复。附[八个开源助手的选型与验证](docs/operations-agent.md)。

### v1.0.0-rc.79

新增[OpenClaw 管理](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.79/docs/images/openclaw-center.png)，支持运行参数模板、多设备差异预览、单机例外与历史版本。跨设备迁移可交接模型引用、已安装技能范围和路由策略，需核对后手动启用目标。[查看操作和限制](docs/device-config.md#openclaw-管理)。

### v1.0.0-rc.78

[动态并发与资源画像](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.78/docs/images/elastic.png)支持按设备设置并发范围、浏览器限额和桌面互斥，查看资源采样、排队岗位和预计空余吞吐量。详见[调度说明](docs/dispatch.md#动态并发与资源画像)。

### v1.0.0-rc.77

[调度端备份](docs/managed-backups.md)新增[恢复演练](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.77/docs/images/recovery-drill.png)。可自动验证隔离恢复，并向预先挂载的独立存储发送加密副本。[备机准备](docs/recovery.md#恢复演练与异机副本)需要人工隔离主机和切换入口。

### v1.0.0-rc.76

[分阶段升级](docs/worker-updates.md#分阶段升级)支持 Worker 和 OpenClaw 单台试点、观察和分批放量。查看[界面](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.76/docs/images/rollouts.png)或[调度端升级和镜像回退步骤](docs/operations.md#调度端升级和镜像回退)。Node.js、RustDesk、Docker Desktop 和技能目前只展示已上报的版本。

### v1.0.0-rc.75

[任务核查](docs/delivery.md#任务可靠性)支持业务编号防重、人工接管和补偿记录。工作流可从符合条件的异常步骤恢复。调度数据库报空间不足时停止派单，写入复检通过后恢复。

### v1.0.0-rc.74

新增[自愈策略](docs/device-config.md#自愈策略)。可按设备保护并发和磁盘空间、隔离异常设备，在已有权限内对 Gateway 做有限次恢复。默认关闭，支持查看诊断和运维回执。

### v1.0.0-rc.73

[集群核验](docs/device-config.md)支持按状态筛选设备。进入单台 Mac 对照目标、已保存值和运行证据，核对配置回执、差异和变更历史。在授权范围内可恢复运行参数。

### v1.0.0-rc.72

[OpenClaw 升级页](docs/openclaw-upgrades.md)显示当前版本、最新版本、升级策略和升级状态。固定版本清单移入「高级设置」。已登记的新版 Worker 在下一次心跳自动同步清单，执行升级前再次核对权限。

### v1.0.0-rc.71

设备详情统一使用「设备 IP」，支持按需查询参考地址。OpenClaw 升级页按设备显示可选版本、授权提示或当前版本状态。[查看升级步骤](docs/openclaw-upgrades.md)

### v1.0.0-rc.70

[网络与位置](docs/operations.md#设备网络与位置)新增独立标签页和 macOS 原生定位，只显示一个主要设备 IP。新版独立 Worker 在远程升级生效后同步兼容的本机面板。[OpenClaw 稳定版托管](docs/openclaw-upgrades.md)授权一次即可远程批量核验和升级。

### v1.0.0-rc.69

设备详情新增[网络与位置](docs/operations.md#设备网络与位置)。管理员可以填写机房与工位，查看执行机网卡 IP、最近连接来源和经授权的浏览器定位。执行机可关闭自动定位并清除记录。

### v1.0.0-rc.68

- 修复更新调度端源码后 Docker 控制台误报「Worker 证书 · 暂无报告」的问题。只要[自动体检报告格式兼容](docs/docker-stack.md#体检或证书报告异常)，控制端仍可核对证书链与续签记录。页面会分别提示缺少文件、权限不足、时钟异常和数据不完整。
- [应用接入](docs/apps.md#暂停与恢复新单)可先签发并暂停新单，按平台、环境和负责人筛选，核对同名智能体和设备范围。暂停期间仍可查询原回执。应用接入仅做静态检查，截图使用样例数据，尚未进行平台联调。
- 管理中心支持功能查找。修复工作流资料无人接收、附件容量预估和服务体检误判等问题。详见[本版更新记录](CHANGELOG.md#v100-rc68)。

### v1.0.0-rc.67

新增[调度端托管](docs/worker-management.md#调度端托管)，一次授权后可以在调度端为一台或多台 Mac 创建智能体、扩展接单授权、调整并发上限。模型、已安装技能和稳定版升级分别授权。默认全部关闭。[查看变更](CHANGELOG.md#v100-rc67)

### v1.0.0-rc.66

在「设备详情 → 接入配置」可[更新预期或恢复签发预期](docs/network.md#处理接入差异)，按设备核对智能体、标签和默认并发，无需重新登记。补充[迁移到独立 Worker](docs/worker-updates.md)的步骤。[查看变更](CHANGELOG.md#v100-rc66)

### v1.0.0-rc.65

新增[设备配置管理](docs/device-config.md)。支持自动识别自定义服务商、脱敏请求地址、密钥来源、模型参数与 Mac 运行状态。可按授权加密轮换密钥、批量调整主备模型和并发、设置临时防休眠。[查看变更](CHANGELOG.md#v100-rc65)

### v1.0.0-rc.64

支持 [Worker 单台和批量升级](docs/worker-updates.md)，自动检测已签名的发布包。旧设备需[首次启用](https://github.com/HappyStupidChild/clawpool/releases/download/v1.0.0-rc.64/ClawPool-Worker-Bootstrap.zip)一次，后续可在管理中心统一分批更新。

新增调度与存储参数、离线告警阈值和个人流程模板，修复升级回执早于 Gateway 激活时的误判。普通任务和工作流支持跨设备交接背景、完整结果和文件。发起人可在结果中心管理产出文件。[查看全部变更](CHANGELOG.md#v100-rc64)

### v1.0.0-rc.63

接入时可以逐台命名。默认「连接后勾选」，等目标 Mac 回传清单后，再勾选允许接单的成员和并发。支持没有 `main` 的设备。旧版接入配置和批量预设继续可用。[查看接入流程](docs/network.md#2-批量签发一次性接入码)

### v1.0.0-rc.62

接入后仍可修改整机并发和智能体接单范围。管理员可在设备详情中保存更高并发目标，或从智能体详情添加 `qc` 等已发现的成员。超出本机授权时，执行机控制台会显示建议。核对并保存后，标准启动的 Worker 自动加载。可选「自动跟随本机全部智能体」，新成员将按调度策略参与接单。旧设备只需[原地更新 Worker](docs/worker-quickstart.md#修改已登记的设备)，无需重新登记。

### v1.0.0-rc.61

[macOS 接入预检](docs/worker-quickstart.md)新增受保护目录检查、一次性登录服务握手和证书到期提示。心跳日志区分连接、TLS、响应超时，快速重载时会提示可能的本机旧实例。

### v1.0.0-rc.60

执行机可用[本机图形控制台](docs/worker-quickstart.md)检测 OpenClaw，按中文名或 ID 搜索智能体并勾选。节点管理新增「接入配置」，管理员可核对签发预期、最近心跳与调度生效范围并修改策略。「本机全局技能」的按钮保留独立空间，窄屏长名称可换行。

<img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.60/docs/images/worker-panel.png" alt="执行机图形控制台示例，按智能体名称和 ID 选择接单范围" width="100%">

### v1.0.0-rc.59

管理员可在设备详情点击「连接 · 例行巡检」打开 RustDesk。受管 Mac 完成[无人值守设置](docs/remote.md)后可由原生客户端验证，无需被控端每次点击接受。首次安装默认保留逐次确认，已有设备的授权方式保持不变。

### v1.0.0-rc.58

[调度端自动体检](docs/docker-stack.md)增加单项超时与整轮采集时限，避免后台访问 Docker Desktop 设置时卡住。已安装体检的用户请在原目录运行 `node ops/local-watch.mjs install` 更新定时任务。

### v1.0.0-rc.57

[接入向导](docs/worker-quickstart.md)识别已有登记、OpenClaw 智能体、网关和并发建议。每台 Mac 可双击「管理自启.command」安装、修复或停用登录服务。在「节点管理」查看[调度端自动体检](docs/docker-stack.md)及各执行机最近上报的登录启动项、网关和 RustDesk 状态。

### v1.0.0-rc.56

[工作流画布](docs/business.md#多步工作流)支持拖动、连线换序和手机编辑。此次还修复了中文技能名使整份清单失效、npm 重装可能清理运行目录、容器状态漏检端口等问题。新增配置模板、Git 子模块和[同步检查](docs/opensource.md#检查仓库同步)。

### v1.0.0-rc.55

新增[源码、npm、Docker 三条路径](docs/opensource.md)，支持核对 Git 来源和提交、在临时目录用官方 OpenClaw 增删智能体、独立安装 ClawPool 软件包和按服务检查容器。已有安装请先备份，按需选用。不要在运行中的连接器目录重装依赖。

### v1.0.0-rc.54

<table>
  <tr>
    <td width="32%" valign="top"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.54/docs/images/enrollment-overview-mobile.png" width="100%" alt="手机概览按状态汇总 128 台待接入的 Mac，提醒 5 个接入码即将过期"></td>
    <td width="68%" valign="top">
      <strong>发了一批接入码，还有哪些 Mac 没连上？</strong><br><br>
      管理员在手机或电脑打开「集群概览 → 接入待办」。点「等首次心跳」定位已登记但尚未上报的 Mac。点橙色提示，查看 5 分钟内到期的接入码。<br><br>
      <strong>过期的接入码怎么处理？</strong><br>
      按节点 ID 搜索，可跨页勾选。还要接入时点「准备重签」，核对配置后再签发。确定不用时点「确认清理」，保留原批次记录。<br><br>
      <strong>这批设备的智能体都试过了吗？</strong><br>
      在「接入批次」按节点 ID 筛选，展开「已就绪」确认清单，点「查看试单覆盖」。仅检查选中的就绪设备，查看不会派单。<br><br>
      <a href="./docs/access.md#手机接入待办">待办操作 →</a>　<a href="https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.54/docs/images/enroll-readiness-mobile.png">批次界面 →</a>　<a href="./docs/acceptance.md#验证接入待办与批次验收">现场验收 →</a>
    </td>
  </tr>
</table>

<details>
  <summary>v1.0.0-rc.53 · 离线巡检、中断记录与值班提醒</summary>


<table>
  <tr>
    <td width="32%" valign="top"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.53/docs/images/outages-mobile.png" width="100%" alt="手机巡检显示两台持续离线、三台恢复心跳，按反复中断筛选设备"></td>
    <td width="68%" valign="top">
      <strong>离开办公室后，哪台 Mac 又掉线了？</strong><br><br>
      管理员和运维员用手机点「查找」，搜「离线巡检」。点「持续离线」先看还没恢复的 Mac，点「反复中断」找出需要排查网络或电源的设备。还可以按部门和资源池搜索。<br><br>
      <strong>恢复心跳后能接单吗？</strong><br>
      先看「中断记录」里的最后心跳、发现和恢复时间。再看设备当前接单状态，点「任务影响」核对执行中的工作。<br><br>
      <strong>需要人处理时再提醒</strong><br>
      默认两分钟没有有效心跳才记录，当前版本可由管理员调整。可选用企业自建 ntfy 接收合并提醒，默认关闭。未接通知服务也能查记录。<br><br>
      <a href="./docs/operations.md#离线巡检">查看记录 →</a>　<a href="./docs/notifications.md#设备离线提醒">配置提醒 →</a>　<a href="./docs/access.md#在控制台确认接入地址">手机接入 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.52 · 手机到期巡检、管理员提醒与令牌管理</summary>


<table>
  <tr>
    <td width="32%" valign="top"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.52/docs/images/app-expiry-mobile.png" width="100%" alt="手机按三个到期阶段查看应用和对应时间"></td>
    <td width="68%" valign="top">
      <strong>今天有哪些平台需要更新令牌？</strong><br><br>
      手机点「查找」，搜「到期巡检」。列表同时显示刚过期的应用和未来 7 天内到期的应用。点「24 小时内」查看当天需要处理的令牌。看完一项返回，原有筛选和搜索词仍在。<br><br>
      <strong>值班时接收手机提醒</strong><br>
      管理员可在「应用接入 → 到期提醒」先发测试，再按需开启。由企业自建的 ntfy 发送通用提示。默认关闭，无需连接通知服务也能查看巡检页。<br><br>
      <strong>两个人同时换令牌怎么办？</strong><br>
      控制台核对令牌和授权两个版本。其他人已经操作时，旧窗口会提示重新核对，避免覆盖刚生效的令牌。<br><br>
      <a href="./docs/apps.md#到期巡检">轮换步骤 →</a>　<a href="./docs/notifications.md#应用令牌到期提醒">配置提醒 →</a>　<a href="./docs/acceptance.md#验证到期巡检与提醒">现场验收 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.51 · 指定智能体接单能力、外部平台绑定与应用巡检</summary>


<table>
  <tr>
    <td width="32%" valign="top"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.51/docs/images/agent-slots-mobile.png" width="100%" alt="手机选择 editor，显示两个设备合计可接五个任务"></td>
    <td width="68%" valign="top">
      <strong>两台 Mac 共 6 个空位，editor 能接几单？</strong><br><br>
      点「可用并发 → 指定智能体」选择 editor。第一台 Mac 有 2 个空位，editor 只能再接 1 单。第二台能接 4 单，合计可接 5 单。点「智能体」可查看对应 Mac 的成员详情。<br><br>
      <strong>两个平台都有 brief，怎么确认派给谁？</strong><br>
      管理员进入应用详情，复制「接入示例」里的专属地址。调用方先核对能力清单中的 <code>appId</code>。绑定地址与令牌不匹配时，控制端拒绝派单。HTTP、MCP、命令行、Python 与工作流模板均可绑定。<br><br>
      <strong>用手机复查接入情况</strong><br>
      「应用巡检」可筛出未读绑定清单、七天内到期、额度已满和没有能力可接单的应用。轮换令牌或调整授权后重新核对。<br><br>
      <a href="./docs/apps.md#应用巡检">手机巡检 →</a>　<a href="https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.51/docs/images/app-checks.png">桌面示例 →</a>　<a href="./docs/platforms.md">接入模板 →</a>　<a href="./docs/acceptance.md#验证应用绑定与巡检">现场验收 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.50 · 应用工单与试单完整性</summary>


<table>
  <tr>
    <td width="32%" valign="top"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.50/docs/images/app-orders-mobile.png" width="100%" alt="手机查询 Order-8412，两个应用的审批人和结果提醒分开显示"></td>
    <td width="68%" valign="top">
      <strong>两个平台发来同一个单号，哪笔已经处理？</strong><br><br>
      管理员在手机上点「查找」，搜「应用工单」。输入原请求号，例如 <code>Order-8412</code>，可核对每个应用的任务、审批人和执行进度。从应用详情进入可以只看一个来源。<br><br>
      <strong>已完成的任务也可能需要核对</strong><br>
      示例里两份周报都已完成。点「需关注」即可找出没有正文的零售周报。点「我的审批」可复查本人做过决定的工单。<br><br>
      <strong>同一台 Mac 的多个智能体分别核对</strong><br>
      新试单批次逐项核对设备、智能体和任务。收到不完整回执时保留待核实提示。手机查看运维批次后，可用浏览器后退或前进继续原来的筛选。<br><br>
      <a href="./docs/apps.md#应用工单">操作步骤 →</a>　<a href="https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.50/docs/images/app-orders.png">电脑示例 →</a>　<a href="./docs/api.md#应用工单">管理接口 →</a>　<a href="./docs/acceptance.md#验证应用工单">现场验收 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.49 · 运维批次与设备回执</summary>


<table>
  <tr>
    <td width="32%" valign="top"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.49/docs/images/operation-batches-mobile.png" width="100%" alt="手机运维批次筛出升级失败的 mini-05"></td>
    <td width="68%" valign="top">
      <strong>一批 Mac 升级后，哪几台需要处理？</strong><br><br>
      管理员和运维员在手机上点「查找」，搜「运维批次」。桌面端也可从「运维审批」进入。一批最多 50 台，进度条下方列出每种状态的台数。<br><br>
      <strong>点「失败」直接找到设备</strong><br>
      例如 6 台 Mac 同时升级，点「失败 1」就能找到 mini-05。打开「查看本批次」核对消息和审批记录，返回继续看原来的筛选。每台设备仍须单独审批。<br><br>
      <strong>断线后核对原始目标</strong><br>
      用本人请求号查回执，平台会核对实际设备。若这台 Mac 不在批次中，页面会明确提示。修复了设备心跳刷新时点「同批次」偶尔无响应的问题。<br><br>
      <a href="./docs/operations.md#按批次核对多台-mac">操作步骤 →</a>　<a href="https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.49/docs/images/operation-batches.png">电脑示例 →</a>　<a href="./docs/api.md#按批次查看进度">管理接口 →</a>　<a href="./docs/acceptance.md#验证运维批次">现场验收 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.48 · 手机结果核对与应用批量回执</summary>


<table>
  <tr>
    <td width="32%" valign="top"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.48/docs/images/results-attention-mobile.png" width="100%" alt="手机结果中心选择需核对，按空白、截断、缺附件或字符替换筛选"></td>
    <td width="68%" valign="top">
      <strong>任务已完成，为什么还要核对结果？</strong><br><br>
      例如 Mac 完成了周报，只传回一段摘要，缺少原始附件。打开「结果中心 → 需核对」，可按缺附件、空白、截断或字符替换集中查看。手机快速查找也能搜「结果需核对」。<br><br>
      <strong>员工与运维看到同一项提醒</strong><br>
      从任务队列、我的派单、员工进度或关注列表进入详情。执行状态保持「已完成」，根据提示核实原件。已启用「仅异常」手机提醒的用户可以收到新动态。<br><br>
      <strong>外部 Agent 可一次核对 50 条回执</strong><br>
      HTTP、MCP、Node.js 和 Python 支持按原请求号查询交付警告，无需批量传输结果正文。原调用方式继续可用。<br><br>
      <a href="./docs/dispatch.md#查找和保存结果">手机查结果 →</a>　<a href="./docs/apps.md#批量检查交付结果">应用接入 →</a>　<a href="./docs/acceptance.md#验证交付结果">现场验收 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.47 · 接单诊断与跨端草稿</summary>


<table>
  <tr>
    <td width="32%" valign="top"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.47/docs/images/capacity-mobile.png" width="100%" alt="手机筛选受智能体并发限制的 Mac，核对整机和成员空位"></td>
    <td width="68%" valign="top">
      <strong>Mac 还有 5 个空位，为什么接不了下一单？</strong><br><br>
      假设设备允许 6 个并发，唯一参与调度的智能体上限为 1。它正在工作，下一单就需要等待。管理员和运维员点「集群概览 → 可用并发」，查看哪些设备被成员上限限制，以及哪些还在等待首次心跳。<br><br>
      <strong>手机与电脑接续编辑</strong><br>
      如果同一份草稿在两端都有修改，可以分别选择要保留的标题和任务指令，核对新版派单目标和引用资料后再保存。<br><br>
      <strong>断线后再次确认</strong><br>
      管理员审批时发生断线，页面会清除已勾选的确认，重连后重新核对申请。Mac 休眠期间积压的过期领取响应也不会触发新的执行。<br><br>
      <a href="./docs/operations.md#接单诊断">接单诊断 →</a>　<a href="./docs/dispatch.md#两台设备的草稿版本不一致">对照草稿 →</a>　<a href="./docs/acceptance.md#验证设备接单诊断">现场验收 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.46 · 应用额度与定时计划</summary>


<table>
  <tr>
    <td width="32%" valign="top"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.46/docs/images/app-quota-mobile.png" width="100%" alt="手机显示应用的每日剩余额度、未完成任务名额、重置时间以及独立的设备状态"></td>
    <td width="68%" valign="top">
      <strong>Mac 有空位，为什么外部平台还会收到 429？</strong><br><br>
      例如，你给门店应用分配了一个未完成名额。第一份周报还在等审批，Mac 可能仍然空闲，但第二份新任务已经没有名额。打开「应用接入 → 接入示例」即可查看具体原因。<br><br>
      <strong>提交前先核对</strong><br>
      Node.js 和 Python 的 <code>capacity</code> 命令可一次读取目标状态、审批要求与两项剩余额度。n8n 与 Dify 示例会在不满足条件时停止新提交。MCP 与 HTTP 客户端可以直接检查能力清单。<br><br>
      <strong>旧请求仍可查</strong><br>
      切换接入方式会保留原请求号。若未收到任务 ID，先核对回执。应用没有额度时仍可查原任务。<br><br>
      <a href="./docs/apps.md#提交新请求前检查额度">首次联调 →</a>　<a href="./docs/platforms.md#读取能力与额度">外部平台 →</a>　<a href="./docs/acceptance.md#验证应用额度与回执">现场验收 →</a>
    </td>
  </tr>
</table>

手机编辑[定时计划](docs/schedules.md#离开前保留编辑内容)时，关闭或返回前可以选择继续填写。设备存在[待核查的运维操作](docs/operations.md#处理期限与执行结果)时，单机恢复和批量恢复均受保护。结案后仍需手动恢复接单。

</details>

<details>
  <summary>v1.0.0-rc.45 · 员工查找目标与部门派单说明</summary>


<table>
  <tr>
    <td width="32%" valign="top"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.45/docs/images/target-picker-mobile.png" width="100%" alt="员工在手机上查看自己可用的智能体和岗位，按用途和接单状态查找"></td>
    <td width="68%" valign="top">
      <strong>第一次派单，怎么知道该选谁？</strong><br><br>
      在「我的任务 → 新建任务 → 查找目标」里搜「缺货」就能找到「门店简报」。可以只看当前可接单的目标。即使岗位和智能体共用一个 ID，也能对照用途和派单方式。点选会填回表单，核对指令和资料后再提交。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.45/docs/images/target-guides.png" width="100%" alt="管理员分别维护同名岗位和智能体的业务名称与使用说明"><br>
      <sub>管理员在「用户权限 → 派单说明」按部门填写名称和用途。员工只会看到自己获授权的目标。图中均为模拟数据。</sub><br><br>
      <a href="./docs/dispatch.md#手机上如何选岗位">员工操作 →</a>　<a href="./docs/operations.md#设置部门派单说明">管理员设置 →</a>　<a href="https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.45/docs/images/target-picker.png">电脑界面 →</a>
    </td>
  </tr>
</table>

从[本机演示](http://127.0.0.1:4311/#users)打开「派单说明」，比较运营组和调研组的 `brief` 岗位。演示使用管理员视角。员工在手机上从[管理入口](docs/access.md)登录，普通任务和定时派单都可以按业务名称、ID 或说明查找。

</details>

<details>
  <summary>v1.0.0-rc.44 · 手机审批提醒和个人提醒查找</summary>


<table>
  <tr>
    <td width="32%" valign="top"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.44/docs/images/approval-notices-mobile.png" width="100%" alt="管理员在手机上分别订阅应用和运维待审批提醒"></td>
    <td width="68%" valign="top">
      <strong>外部平台提交了请求，值班管理员怎么知道？</strong><br><br>
      在「应用接入」或「运维审批」点「审批提醒」。测试收件后选择需要的类别并保存。收到提示后回到控制台，核对申请人、指令、设备和期限，再决定是否批准。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.44/docs/images/approval-notices.png" width="100%" alt="电脑端审批提醒设置、最近投递和使用说明"><br>
      <sub>模拟账号和投递回执。每类提醒默认关闭，开通后只提醒新申请。通知不带申请详情或审批按钮。</sub><br><br>
      <a href="./docs/notifications.md#管理员审批提醒">配置审批提醒 →</a>　<a href="./docs/acceptance.md#验证审批提醒">现场验收 →</a>
    </td>
  </tr>
</table>

在顶部放大镜搜「审批提醒」可以直达管理员设置。想订阅本人关注的任务结果，搜「手机提醒」。这两处设置可以分别关闭。打开[本机演示](http://127.0.0.1:4311/#apps)可查看使用说明，演示不会发消息。

</details>

<details>
  <summary>v1.0.0-rc.43 · 多台 Mac 的智能体试单覆盖</summary>

<table>
  <tr>
    <td width="32%" valign="top"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.43/docs/images/trial-coverage-mobile.png" width="100%" alt="手机上核对多台 Mac 的智能体试单覆盖，筛选并选择补测目标"></td>
    <td width="68%" valign="top">
      <strong>同名智能体分布在多台 Mac 上，哪些已经验过？</strong><br><br>
      管理员和运维员打开「节点管理 → 投产检查 → 试单覆盖」，按设备、岗位、模型或智能体查找。每台 Mac 的同名成员独立核对。未纳入的成员会说明原因，可以点「查看成员」进入该机详情。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.43/docs/images/trial-coverage.png" width="100%" alt="电脑端比较各台 Mac 的已匹配、无记录、配置变化和回复不匹配状态"><br>
      <sub>示例使用模拟数据。发现 30 名成员，其中 27 名有效，1 名在时限内匹配，3 名未纳入。</sub><br><br>
      <a href="./docs/acceptance.md#跨设备核对试单覆盖">使用与验收 →</a>　<a href="./docs/api.md#试单覆盖明细">管理接口 →</a>
    </td>
  </tr>
</table>

打开[本机演示](http://127.0.0.1:4311/#nodes)，在放大镜搜索「试单覆盖」，筛选「待试」，勾选后先看「核对试单」。正式环境每批最多 10 项，确认发送后可能产生模型费用。复查使用原批次涉及的设备，单列本批目标的最新结果。

</details>

<details>
  <summary>v1.0.0-rc.42 · 关注任务的手机提醒</summary>

<table>
  <tr>
    <td width="32%" valign="top"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.42/docs/images/notices-mobile.png" width="100%" alt="手机上选择提醒范围、发送测试并核对最近投递"></td>
    <td width="68%" valign="top">
      <strong>任务结束后，用手机接收提醒</strong><br><br>
      打开「我的关注 → 手机提醒」。只想处理失败或待核查的任务，选「仅异常」。完成或取消也需要知道时，选「全部结果」。手机收到的是通用提醒，详情留在控制台。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.42/docs/images/notices.png" width="100%" alt="电脑端的个人通知设置和手机订阅指南"><br>
      <sub>模拟员工和投递回执。最近投递显示服务端受理结果，实际收件请在手机上核对。</sub><br><br>
      <a href="./docs/notifications.md">接入自建 ntfy →</a>　<a href="./docs/acceptance.md#验证手机提醒">现场验收 →</a>
    </td>
  </tr>
</table>

默认关闭。管理员先在调度器上双击「配置手机提醒.command」绑定企业私有主题，员工在手机 ntfy 应用内订阅，再回到 ClawPool 的「我的关注 → 手机提醒」发送测试。只用浏览器也能查看控制台未读。本机演示不发通知，点击[我的关注](http://127.0.0.1:4311/#following)里的「手机提醒」可以查看配置引导。

</details>

<details>
  <summary>v1.0.0-rc.41 · 跨设备关注自己的任务</summary>


<table>
  <tr>
    <td width="32%" valign="top"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.41/docs/images/following-mobile.png" width="100%" alt="手机上查看关注任务，筛选新动态和异常"></td>
    <td width="68%" valign="top">
      <strong>在手机上关注任务，回到电脑看进展</strong><br><br>
      提交后在回执或任务详情点「关注任务」。状态有变化，导航会显示有新动态的任务数。在「我的关注」按标题或目标查找，点「异常」先处理执行失败和待核查的任务。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.41/docs/images/following.png" width="100%" alt="在电脑上核对同一账号的关注清单"><br>
      <sub>截图使用模拟员工账号。只有明确点「标为已读」才会清除当前版本的提醒。</sub><br><br>
      <a href="http://127.0.0.1:4311/#following">本机演示 →</a>　<a href="./docs/dispatch.md#跨设备关注任务">使用指南 →</a>　<a href="./docs/acceptance.md#验证跨设备关注">现场验收 →</a>
    </td>
  </tr>
</table>

本机演示预置两项写作任务。打开「新动态」，搜「周会」，点「本页 1 项标为已读」。清空搜索词即可看到另一项仍有提醒。正式环境按账号隔离，每人最多关注 30 项自己的手动任务或定时运行。本版关注信息在控制台内同步。

</details>

<details>
  <summary>v1.0.0-rc.40 · 手机扫码接入与 HTTPS 证书提醒</summary>

<table>
  <tr>
    <td width="35%" valign="top"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.40/docs/images/certificates-mobile.png" width="100%" alt="手机上查看三个入口的证书有效期与共用情况"></td>
    <td width="65%" valign="top">
      <strong>扫码打开手机控制台</strong><br><br>
      管理员在电脑上打开「节点管理 → 接入地址」，展开「扫码打开手机控制台」。手机连接可信内网或企业 VPN，核对地址和证书后，用个人令牌登录。二维码在浏览器本地生成，只含管理地址。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.40/docs/images/certificates.png" width="78%" alt="电脑展示手机管理网址二维码与接入证书"><br>
      <sub>截图使用测试地址。请在自己的调度器生成二维码。</sub>
    </td>
  </tr>
</table>

主管理员和个人管理员可在概览查看原生 HTTPS 入口 30 天和 7 天到期提醒。三种入口共享证书时会标明影响范围。代理外层证书需单独检查。局域网管理员可在控制端运行 `node ops/lan-status.mjs` 检查磁盘文件。

[启用手机访问](docs/access.md#在-mac-上双击启用) · [扫码和登录](docs/access.md#扫码打开手机控制台) · [证书轮换](docs/lan.md#人工轮换) · [现场验收](docs/acceptance.md#验证手机扫码和证书提醒)

</details>

<details>
  <summary>v1.0.0-rc.39 · 跨设备草稿、手机查询和大规模智能体接入</summary>

<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.39/docs/images/drafts-mobile.png" width="100%" alt="手机查看按最近保存时间排列的四份个人草稿"></td>
    <td width="70%" valign="top">
      <strong>在手机起草任务，回到电脑继续</strong><br><br>
      在「新建任务」里点「存草稿」。指令、标题、派单目标和资料引用都能带到另一台设备。同一份草稿在两端打开，旧版本无法覆盖新内容，提交成功后也不能从另一端再派一次。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.39/docs/images/drafts.png" width="100%" alt="电脑按标题、智能体或岗位搜索个人草稿"><br>
      <sub>示例为两个浏览器登录同一测试账号。本机演示预置一份门店回访草稿。</sub><br><br>
      <a href="http://127.0.0.1:4311/#jobs">本机演示 →</a>　<a href="./docs/dispatch.md#换设备继续编辑草稿">操作指南 →</a>　<a href="./docs/acceptance.md#验证跨设备草稿">现场验收 →</a>
    </td>
  </tr>
</table>

本版还修复了手机收起键盘后部分查询结果消失的问题。执行机可发现本机最多 512 个智能体，按本机授权选出最多 256 个参与派单。请先升级调度器，再更新各台 Worker。详见[发现、授权和并发](docs/worker-management.md#同一台-mac-上的多个智能体)。

</details>

<details>
  <summary>v1.0.0-rc.38 · 单机多智能体管理、首次联调和批量接入</summary>

<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.38/docs/images/roster-mobile.png" width="100%" alt="手机在同一台 Mac 的 48 个智能体中查找简报岗位"></td>
    <td width="70%" valign="top">
      <strong>一台 Mac 上有很多智能体，哪一个现在能接单？</strong><br><br>
      在「设备详情 → 智能体与技能」输入岗位、ID、模型或技能。截图中这台 Mac 还剩两个执行位置，writer 可以再接一个任务，research 已达到自己的上限。<br><br>
      首次联调可以核对具体成员。点「核对标准试单」只检查当前 Mac 和这个智能体，勾选并确认后才会发送。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.38/docs/images/roster.png" width="100%" alt="电脑查看整机共享并发、成员上限、指定排队和技能"><br>
      <sub>截图为 48 个模拟智能体。本机演示的 mini-03 提供三个成员。</sub><br><br>
      <a href="http://127.0.0.1:4311/#nodes/mini-03/agents/writer">本机演示 →</a>　<a href="./docs/operations.md#核对本机智能体">操作指南 →</a>　<a href="./docs/acceptance.md#验证本机智能体和首次派单">现场验收 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.37 · 我的派单、个人标题与手机提交回执</summary>

<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.37/docs/images/sent-mobile.png" width="100%" alt="手机查看我的派单，按标题搜索并核对任务 ID"></td>
    <td width="70%" valign="top">
      <strong>同事同时派单，怎么找到自己刚发的那一条？</strong><br><br>
      提交后点「查看本次任务」，直接按回执编号打开。同名任务再多也不用猜哪一条是自己的。网络中断时先查原回执，避免重复发送。<br><br>
      在手机上填一个个人标题，回到电脑后用同一账号打开「我的派单」。按标题、任务 ID 或目标查找，按时间和状态筛选。标题不会发送给智能体。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.37/docs/images/sent.png" width="100%" alt="电脑查看本人提交的任务、状态、时间和完整编号"><br>
      <sub>截图采用 7 条模拟记录。本机演示启动时提供 4 条任务。</sub><br><br>
      <a href="http://127.0.0.1:4311/#sent">本机演示 →</a>　<a href="./docs/dispatch.md#查看我的派单">使用指南 →</a>　<a href="./docs/access.md#手机派单和断网恢复">手机接入 →</a>　<a href="./docs/acceptance.md#验证手机回执和我的派单">现场验收 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.36 · 多台 Mac 的筛选、跨页管理和技能探测</summary>

<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.36/docs/images/node-list-mobile.png" width="100%" alt="在手机上筛出两台 Worker 与控制端版本不同的 Mac"></td>
    <td width="70%" valign="top">
      <strong>升级后还有哪些 Mac 要核对？</strong><br><br>
      在「节点管理 → 筛选与排序」选择「Worker 版本与控制端不同」，再按部门、资源分组、标签、智能体 ID 或 OpenClaw 版本缩小范围。可以按空闲并发、内存和 CPU 排序。<br><br>
      手机和电脑都能跨页选择。点「查看已选」逐台核对，移除本页外的机器。合并后超过 50 台时保留原选择。Worker 也开始优先核对近期使用和本机授权的智能体技能。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.36/docs/images/node-list.png" width="100%" alt="电脑上从 61 台模拟 Mac 筛出一个部门的 20 台并核对版本和空闲并发"><br>
      <sub>截图采用 61 台模拟设备。本机快速演示默认运行 3 台。</sub><br><br>
      <a href="http://127.0.0.1:4311/#nodes">本机演示 →</a>　<a href="./docs/operations.md#筛选和核对多台-mac">跨页选择 →</a>　<a href="./docs/worker-management.md#同一台-mac-上的多个智能体">技能探测 →</a>　<a href="./docs/acceptance.md#验证节点筛选和跨页选择">现场验收 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.35 · 长文定位、指定片段与断线状态修复</summary>

<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.35/docs/images/passage-mobile.png" width="100%" alt="在手机上选取第二处匹配所在行，核对实际发送内容"></td>
    <td width="70%" valign="top">
      <strong>一份长报告里，只把需要的那一行交给智能体。</strong><br><br>
      在「资料库」或任务的「从全库选材」里检索知识正文。点「选取片段」，切换匹配位置，选择仅本行或带上前后文。高亮显示当前关键词，预览区展示实际发送的文字。<br><br>
      每份资料可以指定一个片段。替换片段会保留原有顺序，也能改回默认引用。复用任务时系统会重新核对权限，仍可读的资料保留上次选取的范围。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.35/docs/images/passage.png" width="100%" alt="电脑上定位长文中的一处匹配，核对引用范围与长度"><br>
      <sub>截图使用模拟资料。选取片段不会创建任务或调用模型。</sub><br><br>
      <a href="http://127.0.0.1:4311/#files">本机演示 →</a>　<a href="./docs/dispatch.md#从长文选取片段">使用说明 →</a>　<a href="./docs/api.md#按关键词选取片段">控制端接口 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.34 · 手机资料库、跨页选材与实际引用预览</summary>

<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.34/docs/images/library-mobile.png" width="100%" alt="手机检索知识正文，核对关键词是否在引用范围内"></td>
    <td width="70%" valign="top">
      <strong>交给智能体的那段资料，包含你要的数据吗？</strong><br><br>
      选「知识正文」查询关键词。资料库会标明它出现在文件名、引用范围内，还是长文被截掉的部分。点「预览引用」能读到智能体将收到的文字。<br><br>
      在任务里点「从全库选材」，可以跨页选择最多三份资料，调整发送顺序。同名文件按部门、上传者和编号核对。员工只能检索本部门资料。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.34/docs/images/library.png" width="100%" alt="桌面资料库的搜索提示、个人用量和部门文件列表"><br>
      <sub>截图使用模拟数据。检索和预览不会创建任务或调用模型。</sub><br><br>
      <a href="http://127.0.0.1:4311/#files">本机演示 →</a>　<a href="./docs/dispatch.md#查找和预览知识资料">使用说明 →</a>　<a href="./docs/api.md#分页检索资料库">控制端接口 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.33 · 手机复用任务、引用长度核对与断网回执恢复</summary>

<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.33/docs/images/reuse-mobile.png" width="100%" alt="手机核对原任务、失效的引用资料和新的派单目标"></td>
    <td width="70%" valign="top">
      <strong>上周的简报，这周改几处就能再用。</strong><br><br>
      在手机或电脑上打开自己已结束的手动任务，点「编辑为新任务」。原指令和仍能访问的知识资料会分开填入。修改日期、换一份资料，就能看到还可以写多少字。<br><br>
      原岗位权限变了，需要重新选择。指定的 Mac 已移除，可以选另一台或改成自动调度。有资料失效时，先核对剩余引用。提交后会得到新的任务编号，原任务和结果保持不变。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.33/docs/images/reuse.png" width="100%" alt="电脑上修改简报指令并核对引用资料所占的长度"><br>
      <sub>截图使用模拟数据。旧记录若无法分离指令和资料，请手动新建任务。</sub><br><br>
      <a href="http://127.0.0.1:4311/#results">本机演示 →</a>　<a href="./docs/dispatch.md#编辑为新任务">使用说明 →</a>　<a href="./docs/api.md#复用个人任务和核对引用长度">控制端接口 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.32 · 手机结果中心、跨设备收藏与外部平台结果核查</summary>

<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.32/docs/images/results-mobile.png" width="100%" alt="手机预览门店周报，选择复制结果或下载 TXT"></td>
    <td width="70%" valign="top">
      <strong>手机上收藏一份周报，回到电脑继续用。</strong><br><br>
      在「任务队列 → 结果中心」按任务 ID、岗位或智能体查找成功记录。点星标收藏，换设备用同一账号打开「我的收藏」。点「查看结果」直接读正文，也可以复制或下载 TXT。<br><br>
      员工只看自己的任务。管理员和运维员还能按实际执行的 Mac、智能体、来源应用和能力查找。文本被截断或附件没有传回时，页面会提醒核对，外部平台也可读取警告。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.32/docs/images/results.png" width="100%" alt="员工从结果中心查找、收藏并打开已完成的任务"><br>
      <sub>截图使用模拟数据。该版本的结果中心仅传输文本，下载前请确认设备符合公司的数据存放要求。</sub><br><br>
      <a href="http://127.0.0.1:4311/#results">本机演示 →</a>　<a href="./docs/dispatch.md#查找和保存结果">使用说明 →</a>　<a href="./docs/apps.md#检查结果完整性">应用接入 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.31 · 同机智能体排行、负载趋势和桌面占用诊断</summary>

<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.31/docs/images/load-mobile.png" width="100%" alt="手机上切换并发峰值、累计耗时和新领取趋势"></td>
    <td width="70%" valign="top">
      <strong>哪台 Mac 一周都没接单？同一台机器上的智能体忙得均匀吗？</strong><br><br>
      在「集群概览 → 负载分析」选「7 天 → 无执行」，查看过去七天没有执行记录的设备。切回「全部」，点「查看成员」核对同机各智能体的忙碌时长、峰值并发和执行次数。<br><br>
      排队时可从「查看诊断」找到正在占用桌面的智能体和占用时长。月报展开一笔明细后点「本次轨迹」，直接定位这次执行。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.31/docs/images/load.png" width="100%" alt="模拟集群的负载趋势、筛选和逐台设备排行"><br>
      <sub>模拟数据。忙碌时间按执行轨迹计算，设备在线情况与 CPU 用量需另查。</sub><br><br>
      <a href="http://127.0.0.1:4311/#load">本机演示 →</a>　<a href="./docs/operations.md#负载分析">读懂指标 →</a>　<a href="./docs/acceptance.md#验证负载分析和桌面占用">验收步骤 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.30 · 应用与能力月报、逐笔费用核对和接入地址</summary>

<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.30/docs/images/app-ledger-mobile.png" width="100%" alt="在手机月报中查看周报工作台四项能力的用量与未计价记录"></td>
    <td width="70%" valign="top">
      <strong>两个平台都在调用简报能力，费用分别是多少？</strong><br><br>
      管理员从「应用接入」打开「应用月报」。按应用和能力区分同名服务，选中一项可继续查看实际接单的 Mac、智能体和模型。点「执行明细」核对每次执行的 Token、计价状态和任务 ID。<br><br>
      示例中的周报工作台有 44 次回传，其中 43 次已计价，另一次缺少单价。已知部分合计 6.9265 美元。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.30/docs/images/app-ledger.png" width="100%" alt="桌面端按能力分别核对简报、翻译、审核与调研的费用"><br>
      <sub>截图来自模拟数据。计价使用任务领取时的价格，未回传和未计价单独列出。</sub><br><br>
      <a href="./docs/ledger.md#应用与能力月报">对账指南 →</a>　<a href="./docs/access.md#在控制台确认接入地址">三个接入地址 →</a>　<a href="./docs/api.md#按次查询执行明细">接口说明 →</a>　<a href="./docs/acceptance.md#验证接入地址和应用对账">现场验收 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.29 · 手机快速查找、岗位直达和历史任务查询</summary>

<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.29/docs/images/quick-mobile.png" width="100%" alt="手机快速查找，同名智能体按设备 ID 和岗位区分"></td>
    <td width="70%" valign="top">
      <strong>两台 Mac 都有 writer，怎么找到我要的那一台？</strong><br><br>
      手机点顶部放大镜，电脑按 ⌘ K 或 Ctrl K。输入岗位、智能体或设备名，按设备 ID 核对。第一次接入 Mac 可以查「接入设备」，要连接其他 Agent 平台可以查「MCP」。<br><br>
      员工选中获授权的岗位后，新建任务会预填派单目标。旧任务可按任务号或原目标查找。管理员还可用完整应用请求号核对业务方的调用。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.29/docs/images/quick.png" width="100%" alt="电脑端搜索 brief，使用方向键选中 mini-02 上的 writer"><br>
      <sub>截图使用模拟数据。输入时仅搜索当前账号已同步的功能和资源。查找历史需单独提交查询。</sub><br><br>
      <a href="./docs/dispatch.md#快速查找">操作指南 →</a>　<a href="./docs/access.md#手机快速查找">手机入口 →</a>　<a href="./docs/api.md#快速查找任务">接口说明 →</a>　<a href="./docs/acceptance.md#验证快速查找">现场验收 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.28 · 员工与应用授权覆盖、Mac 停机模拟和手机预检</summary>

<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.28/docs/images/coverage-mobile.png" width="100%" alt="手机评估移出一台 Mac 后筛选受影响的授权"></td>
    <td width="70%" valign="top">
      <strong>这台 Mac 要升级，哪些员工和应用会失去接单设备？</strong><br><br>
      管理员在手机或电脑打开「节点管理 → 授权覆盖」，选择计划维护的 Mac，点「移出影响评估」。即使还没有人派单，也能看出哪个岗位缺少备机、哪个应用的能力会中断。<br><br>
      下图中共有 8 项授权。移出一台 Mac 会影响 3 项，其中 2 项失去全部匹配设备。还有 1 项原本就找不到设备。点「实际预检」逐台查看当前的智能体与技能。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.28/docs/images/coverage.png" width="100%" alt="电脑端查看员工和应用在移出设备前后的匹配数量、原因与处理建议"><br>
      <sub>截图使用模拟数据。每项授权按不同 Mac 计数。模拟不会暂停设备、占用并发或提交任务。</sub><br><br>
      <a href="./docs/operations.md#授权覆盖">操作指南 →</a>　<a href="./docs/access.md#手机查看授权覆盖">手机入口 →</a>　<a href="./docs/api.md#授权覆盖">接口说明 →</a>　<a href="./docs/acceptance.md#验证授权覆盖">现场验收 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.27 · 接入诊断与持续冲突告警</summary>

<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.27/docs/images/connections-mobile.png" width="100%" alt="手机筛选尚未报到、版本不同或心跳被拒的 Mac"></td>
    <td width="70%" valign="top">
      <strong>Mac 显示在线，为什么刚启动的 Worker 还是连不上？</strong><br><br>
      管理员和运维员在「节点管理 → 接入诊断」查看最近接受的心跳，和被拒的 Worker 版本、原因与恢复情况。接入码兑换后，即使第一次心跳失败也可以按节点 ID 查找。<br><br>
      升级交接时，执行机窗口会提示预计等待时间。持续冲突可在手机查看处理建议，接入 Prometheus 的团队还可以收到告警。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.27/docs/images/connections.png" width="100%" alt="电脑端接入诊断，对照实例冲突、指纹变化、未报到和恢复情况"><br>
      <sub>截图使用模拟设备。控制端内存保留每台设备最近一组已认证的拒绝记录，最后一次拒绝满 30 分钟或重启后清除。</sub><br><br>
      <a href="./docs/operations.md#接入诊断">排查指南 →</a>　<a href="./docs/access.md#手机查看接入诊断">手机入口 →</a>　<a href="./docs/api.md#接入诊断">接口说明 →</a>　<a href="./CHANGELOG.md">升级说明 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.26 · Mac 与智能体执行记录</summary>

<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.26/docs/images/executions-mobile.png" width="100%" alt="在手机上按实际设备和智能体核对执行情况"></td>
    <td width="70%" valign="top">
      <strong>同一个任务试了两次，分别是哪台 Mac 接的？</strong><br><br>
      从「任务队列 → 执行记录」搜索任务 ID，逐次查看实际接单的 Mac 和智能体。也可以从设备详情或智能体目录直接查看某个成员的历史。<br><br>
      区分本次执行结果和整单状态。即使任务已经在另一台 Mac 成功，原来的失败、重排与补传仍可核对。管理员和运维员可复制筛选链接交班。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.26/docs/images/executions.png" width="100%" alt="电脑端执行记录，按设备、智能体、原目标、领取时间和执行情况筛选"><br>
      <sub>截图使用模拟数据。只统计已记录的实际领取，任务按 ID 去重。</sub><br><br>
      <a href="./docs/operations.md#按设备和智能体查执行记录">操作与演练 →</a>　<a href="./docs/api.md#执行记录">接口说明 →</a>　<a href="./docs/acceptance.md#验证执行记录">现场验收 →</a>　<a href="./CHANGELOG.md">升级说明 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.25 · 员工个人任务进度</summary>

<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.25/docs/images/progress-mobile.png" width="100%" alt="手机上的个人任务进度与处理建议"></td>
    <td width="70%" valign="top">
      <strong>我派的任务还要等吗？能不能再发一次？</strong><br><br>
      员工登录后打开「我的任务 → 任务进度」，点「需关注」。可以分清智能体在忙、当前没有可接单目标、原授权已变更等情况。按岗位或智能体筛选，也能找到定时派单。<br><br>
      打开详情查看尝试记录和成功结果。如果执行结果不明，复制任务 ID 请管理员核查，避免重复发送邮件或写入业务系统。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.25/docs/images/progress.png" width="100%" alt="电脑上的员工个人任务列表，按来源、状态、目标或任务 ID 查询"><br>
      <sub>截图来自模拟员工账号。本机演示默认使用管理员身份。</sub><br><br>
      <a href="./docs/dispatch.md#查看个人任务进度">第一次查询 →</a>　<a href="./docs/access.md#手机查看个人任务进度">手机使用 →</a>　<a href="./docs/api.md#个人任务进度">接口说明 →</a>　<a href="./CHANGELOG.md">升级说明 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.24 · 应用回执核对</summary>

<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.24/docs/images/receipts-mobile.png" width="100%" alt="手机按原请求号核对回执，查看已完成、未查到和待核查项目"></td>
    <td width="70%" valign="top">
      <strong>外部平台提交后断网，Mac 接到任务了吗？</strong><br><br>
      在「应用接入」选中来源应用，点「核对回执」。一次粘贴最多 50 个原请求号，按原顺序查出任务 ID 和当前状态。点「未查到」或「需核实」单独核对异常项。<br><br>
      外部平台也能通过 MCP、HTTP、Node.js 或 Python 查询，无需重发任务正文。未查到时先核对应用和原单据，避免重复执行。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.24/docs/images/receipts.png" width="100%" alt="管理员批量核对业务回执，包括原请求号、能力、状态、更新时间和任务详情"><br>
      <sub>截图使用模拟数据。关闭弹窗或将手机切到后台会清空本次查询。</sub><br><br>
      <a href="./docs/apps.md#批量核对回执">新手演练 →</a>　<a href="./docs/api.md#按原请求号核对回执">接口说明 →</a>　<a href="./docs/acceptance.md#验证应用回执">现场验收 →</a>　<a href="./CHANGELOG.md">升级说明 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.23 · 排队诊断与同机智能体</summary>


<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.23/docs/images/queue-mobile.png" width="100%" alt="手机展开上海内容中心，查看同一台 Mac 上两个智能体的空位"></td>
    <td width="70%" valign="top">
      <strong>Mac 明明有空位，任务为什么还在排队？</strong><br><br>
      打开「排队诊断」，点「桌面占用」「并发已满」或「技能不符」查看相关任务。可以单独筛出某个外部应用、岗位或指定设备的派单。<br><br>
      展开一台 Mac，核对同一岗位下每个智能体的占用、上限和候选状态。独占桌面的任务需要等桌面释放，其他工作仍可使用剩余并发。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.23/docs/images/queue.png" width="100%" alt="桌面版按接单状态和主要原因统计排队任务，列出每项的等待时间和处理建议"><br>
      <sub>截图使用模拟数据。管理员和运维员可在手机「更多」中打开排队诊断。</sub><br><br>
      <a href="./docs/operations.md#排队诊断">操作步骤 →</a>　<a href="./docs/acceptance.md#验证排队诊断">现场验收 →</a>　<a href="./docs/api.md#全队列诊断">管理接口 →</a>　<a href="./CHANGELOG.md">升级说明 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.22 · 运维批次追踪</summary>


<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.22/docs/images/operations-mobile.png" width="100%" alt="手机核对单台 Mac 的运维详情与处理记录"></td>
    <td width="70%" valign="top">
      <strong>同一次维护，哪几台 Mac 还没回报结果？</strong><br><br>
      在「运维审批」查看同一批次的所有设备。待核查的记录排在前面，点状态数字就能筛选。也可以从单台 Mac 的「运维记录」找到对应批次，核对每一步由谁处理。<br><br>
      手机提交后断网，用本人账号查回原请求。每台设备仍需单独核对，另一位管理员已经处理的申请不能沿用旧确认。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.22/docs/images/operations.png" width="100%" alt="按设备、状态、批次和发起人查找运维记录"><br>
      <sub>截图使用模拟数据。打开本机演示的「运维审批 → 发起运维」，选择两台 Mac 试用「刷新设备信息」。</sub><br><br>
      <a href="./docs/operations.md#运维流程">操作步骤 →</a>　<a href="./docs/acceptance.md#验证运维批次">现场验收 →</a>　<a href="./docs/api.md#运维批次与处理记录">管理接口 →</a>　<a href="./CHANGELOG.md">升级说明 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.21 · 跨 Mac 多步工作流</summary>


<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.21/docs/images/flows-mobile.png" width="100%" alt="手机查看周报工作流，第一步由 mini-01 完成，第二步由 mini-02 执行"></td>
    <td width="70%" valign="top">
      <strong>一份周报要经过几台 Mac？现在轮到谁处理？</strong><br><br>
      每一步都能按岗位或指定智能体派单。启动前可逐步预检，启动后在「步骤轨迹」核对实际设备、智能体和任务结果。拿到其中一步的任务 ID，就能找到完整流程。<br><br>
      手机上提交后断网，可用原请求号查回。取消前先核对当前步骤，期间若已有设备领取或流程推进，控制台会要求重新确认。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.21/docs/images/flows.png" width="100%" alt="工作流搜索、状态计数与当前步骤"><br>
      <sub>截图使用模拟数据。打开本机演示的「工作流 → 体验示例」，可试用两台 Mac 顺序处理同一份周报。</sub><br><br>
      <a href="./docs/business.md#多步工作流">操作步骤 →</a>　<a href="./docs/acceptance.md#验证多步工作流">现场验收 →</a>　<a href="./docs/api.md#多步工作流">接口说明 →</a>　<a href="./CHANGELOG.md">升级说明 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.20 · 智能体目录与岗位覆盖</summary>


<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.20/docs/images/directory-mobile.png" width="100%" alt="手机查看智能体目录与接单情况"></td>
    <td width="70%" valign="top">
      <strong>某个岗位分布在哪些 Mac？还可以同时接几单？</strong><br><br>
      在「智能体目录」按部门、资源池、技能和接单状态查找成员。切到「岗位」就能找出只能由一台 Mac 承接的工作。多个智能体共享的整机空位只计算一次。<br><br>
      点「查看成员」核对设备、模型和可用技能。管理员可直接调整并发和角色。管理员和运维员都能打开指定成员的派单草稿，在提交前核对目标。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.20/docs/images/directory.png" width="100%" alt="跨设备查看智能体与岗位覆盖情况"><br>
      <sub>截图使用模拟数据。勾选独占桌面后，每台 Mac 最多计一个桌面空位。</sub><br><br>
      <a href="./docs/operations.md#智能体目录">操作步骤 →</a>　<a href="./docs/acceptance.md#验证智能体目录">现场验收 →</a>　<a href="./docs/api.md#智能体目录">接口说明 →</a>　<a href="./CHANGELOG.md">升级说明 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.19 · 应用审批中心</summary>


<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.19/docs/images/approvals-mobile.png" width="100%" alt="手机审批中心按时限展示请求，标出独占桌面和即将到期的工单"></td>
    <td width="70%" valign="top">
      <strong>外部平台提交的任务，哪几条要先处理？</strong><br><br>
      管理员在「应用接入 → 审批中心」按到期时间查看全部待审请求，筛选 10 分钟内到期或需要独占桌面的任务。打开一条请求，核对来源、指令全文和授权范围再做决定。<br><br>
      断线后可查询审批结果。工单离开待审列表后，在「任务队列」勾选「精确查原请求号」，可分别核对审批决定和执行结果。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.19/docs/images/approvals.png" width="100%" alt="桌面审批中心展示两个平台同号工单、派单目标和截止时间"><br>
      <sub>截图使用模拟数据。不同应用可以使用同一请求号，请同时核对来源。</sub><br><br>
      <a href="./docs/apps.md#应用审批中心">操作步骤 →</a>　<a href="./docs/acceptance.md#验证应用审批中心">现场验收 →</a>　<a href="./docs/api.md#应用审批中心">接口说明 →</a>　<a href="./CHANGELOG.md">升级说明 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.18 · 在线调整应用能力与额度</summary>


<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.18/docs/images/app-grants-mobile.png" width="100%" alt="手机核对待审批、排队和执行中的任务，以及改为自动排队的能力"></td>
    <td width="70%" valign="top">
      <strong>给已接入的工作流增加两台 Mac，需要重新配置令牌吗？</strong><br><br>
      同一团队的同一个应用可以沿用原令牌。管理员在「应用接入 → 修改授权」里选设备、智能体或岗位，设置技能、审批和额度。用「派单预检」核实哪台 Mac 能接单。<br><br>
      点「预览变更」查看新旧配置。只调额度会保留任务和当日用量。修改或删除能力会取消该能力下待审批和排队的任务，执行中的任务继续。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.18/docs/images/app-grants.png" width="100%" alt="电脑端并排查看周报能力的派单变化和将要删除的归档能力"><br>
      <sub>截图使用模拟数据。原令牌的所有持有人都会立即获得新授权。换团队时请创建独立应用。</sub><br><br>
      <a href="./docs/apps.md#修改已有应用授权">操作步骤 →</a>　<a href="./docs/acceptance.md#验证应用授权变更">现场验收 →</a>　<a href="./docs/api.md#应用授权变更">接口说明 →</a>　<a href="./CHANGELOG.md">升级说明 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.17 · 批量维护检查和排空跟踪</summary>


<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.17/docs/images/maintenance-mobile.png" width="100%" alt="手机核对三台 Mac 的任务与结果回传状态"></td>
    <td width="70%" valign="top">
      <strong>维护这几台 Mac，哪些工作需要等？</strong><br><br>
      在「节点管理」勾选设备，点「维护检查」。整批查看排队任务、待审批请求和定时计划，先找出指定了设备或没有替补的工作。<br><br>
      确认后点「暂停并跟踪」。现有任务继续运行。调度器与 Worker 都报空、结果已回传、没有待核查事项，才会显示「已排空」。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.17/docs/images/maintenance.png" width="100%" alt="电脑端维护检查，查看本批设备状态与可接手的工作"><br>
      <sub>截图使用模拟设备。接手估算逐项计算，不预留并发。运维完成后需手动恢复接单。</sub><br><br>
      <a href="./docs/operations.md#维护检查">维护步骤 →</a>　<a href="./docs/acceptance.md#验证维护检查">现场验收 →</a>　<a href="./docs/api.md#维护检查">接口说明 →</a>　<a href="./CHANGELOG.md">升级说明 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.16 · 手机与桌面派单预检</summary>


<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.16/docs/images/preflight-mobile.png" width="100%" alt="手机预检岗位、技能和独占桌面，展开同一台 Mac 的两个智能体"></td>
    <td width="70%" valign="top">
      <strong>这条任务现在能交给哪台 Mac？</strong><br><br>
      在新建任务里选择岗位或智能体，点「派单预检」。不用填指令，就能查到可接单设备、同机候选智能体、可用并发和排查建议。图中 5 台设备里有 2 台能接单，另 3 台分别在使用桌面、等待技能就绪和暂停接单。<br><br>
      管理员还可以查看某位员工的部门范围，或者在应用接入时检查指定的 Mac。已签发的应用可同时核对审批要求与配额。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.16/docs/images/preflight.png" width="100%" alt="电脑端派单预检，五台模拟 Mac 及可用状态"><br>
      <sub>预检使用当前心跳和授权，不提交任务、不预留位置。截图使用模拟数据。</sub><br><br>
      <a href="./docs/dispatch.md#派单预检">第一次预检 →</a>　<a href="./docs/apps.md">接入外部平台 →</a>　<a href="./docs/api.md#派单预检">接口说明 →</a>　<a href="./CHANGELOG.md">升级说明 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.15 · 部门月预算与移动端用量预警</summary>

<table>
  <tr>
    <td width="30%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.15/docs/images/budgets-mobile.png" width="100%" alt="在手机上核对部门月预算、已知费用和 Token 用量"></td>
    <td width="70%" valign="top">
      <strong>哪个部门快用完本月预算了？</strong><br><br>
      打开「更多 → 用量统计 → 部门预算」，查看费用和 Token 各自用了多少。管理员设好月额度与预警线，运维员在概览看到提醒后，点「查看月报」就能查到具体智能体、Mac 和模型。<br><br>
      例如，市场部的月额度是 500 美元，预警线是 80%。已计价用量达到 400 美元就会提醒。如果还有两次执行没报用量，页面会同时指出缺口。任务仍可继续执行。<br><br>
      <img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.15/docs/images/budgets.png" width="100%" alt="电脑端部门预算与用量筛选"><br>
      <sub>截图使用模拟用量。费用按任务领取时的价格估算。</sub><br><br>
      <a href="./docs/ledger.md#设置部门月预算">设置月预算 →</a>　<a href="./docs/access.md">手机登录 →</a>　<a href="./observability/README.md">配置告警 →</a>　<a href="./CHANGELOG.md">升级说明 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.14 · 个人令牌换发和停用前核对</summary>

<table>
  <tr>
    <td width="32%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.14/docs/images/account-mobile.png" width="100%" alt="手机停用用户前核对八项工作与资料"></td>
    <td width="68%" valign="top">
      <strong>员工换手机，如何保留原来的工作？</strong><br><br>
      在「用户权限」找到本人账号，点「换发令牌」。核对身份并输入完整 ID，旧令牌随即失效。员工用新令牌登录后，可以继续查看任务、模板和原有定时计划。<br><br>
      <strong>同事离职，哪些工作需要交接？</strong><br><br>
      点「停用」先看排队任务、在途执行、计划、工作流、运维和资料。核对后再确认永久停用。若有人在此期间修改了相关工作，页面会要求重新核对。<br><br>
      <sub>截图使用模拟账号。演示环境不签发个人令牌。</sub><br><br>
      <a href="./docs/operations.md#换发个人令牌与停用账号">账号交接指南 →</a>　<a href="./docs/access.md">手机登录 →</a>　<a href="./CHANGELOG.md">升级说明 →</a>
    </td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.13 · 按岗位派单与员工权限管理</summary>

- **按岗位派单**　员工可以在手机或电脑上选择获授权的岗位，普通任务和定时计划都能使用。下拉列表显示本部门有哪些目标可以接单。系统根据负载和并发选择实际智能体。[首次派单](docs/dispatch.md)
- **调整员工权限**　管理员按部门查找智能体和岗位，预览哪些排队任务会取消、多少运行任务将继续、多少定时计划会暂停。确认时再次检查，原有个人令牌继续有效。[权限说明](docs/operations.md#给员工分配岗位) · [升级说明](CHANGELOG.md)

<table>
  <tr>
    <td width="26%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.13/docs/images/employee-mobile.png" width="100%" alt="手机选择市场部的简报岗位并查看接单状态"></td>
    <td width="26%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.13/docs/images/members-mobile.png" width="100%" alt="管理员在手机上核对权限调整影响"></td>
    <td width="48%" valign="top"><strong>同事只需要选岗位</strong><br><br>例如，给市场部两台 Mac 上的三个智能体配置共同角色 <code>brief</code>。给负责周报的同事授权这个岗位后，三位智能体都可以接单。<br><br>同事可以看到排队进度和结果。管理员在执行轨迹中核对实际设备和智能体。<br><br><sub>手机截图使用合成数据。<a href="./docs/access.md">如何从手机登录 →</a></sub></td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.12 · 批量接入、预检和进度跟踪</summary>

- **批量接入**　手机和电脑都能批量编号，一批最多 100 台。签发前逐台检查 ID 冲突，遇到有效码先确认替换。其他管理员更改了同一批设备时，请重新预览。[接入指南](docs/network.md)
- **执行机预检**　每台复制一行配置，单独交付接入码。执行机核对 OpenClaw、Gateway、智能体清单、证书及调度器入口后才提示输入接入码。已登记设备仍可输入原 ID 启动。[执行机操作](docs/worker-quickstart.md)
- **接入跟踪**　可在另一部手机上用管理员身份查看接入批次，核对未上报的智能体和标签、并发差异或策略限制。历史记录不提供明文接入码。[接口](docs/api.md#执行机批量接入与跟踪) · [升级说明](CHANGELOG.md)

<table>
  <tr>
    <td width="26%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.12/docs/images/onboard-mobile.png" width="100%" alt="手机签发前核对六台 Mac"></td>
    <td width="26%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.12/docs/images/enroll-history-mobile.png" width="100%" alt="手机核对各 Mac 实际上报的智能体和并发"></td>
    <td width="48%" valign="top"><strong>如何接入第一批 Mac？</strong><br><br>按网络和配置分批。例如同一办公室的 30 台 Mac，设置前缀 mini-、起始值 1、数量 30 和最少位数 2。<br><br>同一台 Mac 上的多个智能体只填一次。设备启动后，从「接入批次」筛选「需核对」，再去「节点管理 → 投产检查」验证任务。<br><br><sub>截图使用合成数据。<a href="https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.12/docs/images/onboard.png">查看电脑界面 →</a></sub></td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.11 · 企业用量月报与模型单价管理</summary>

- **企业用量月报**　按部门、设备、智能体、模型或任务来源查看每月用量。两台 Mac 都有 `main` 时，可以分别计入各自部门。未回传、缺单价和升级前的旧记录可单独核对。[月报指南](docs/ledger.md)
- **手机维护单价**　管理员可以查阅历史、设定单价或恢复配置价。新价格用于后续领取的任务，已领取的任务保留当时的单价。费用按美元估算，结算请核对供应商账单。[接口](docs/api.md#用量月报与模型单价)
- **对账与监控**　管理员导出全部匹配分组的 CSV 或 JSON，导出操作写入审计。运维员可以查看月报。该版包含 29 条告警规则、38 张 Grafana 面板。[升级说明](CHANGELOG.md)

<table>
  <tr>
    <td width="26%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.11/docs/images/ledger-mobile.png" width="100%" alt="按部门核对月度用量"></td>
    <td width="26%"><img src="https://raw.githubusercontent.com/HappyStupidChild/clawpool/v1.0.0-rc.11/docs/images/pricing-mobile.png" width="100%" alt="手机核对模型价格"></td>
    <td width="48%" valign="top"><strong>在手机上核对本月用量</strong><br><br>从「更多 → 用量统计」打开月报。先看未计价与未回传的次数，再按设备或模型定位。<br><br>打开「模型单价」，输入合同中的每百万 Token 价格。缓存价格未知时留空，确认免费才填 0。<br><br><sub>截图使用模拟数据。<a href="https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.11/docs/images/ledger.png">查看电脑界面 →</a></sub></td>
  </tr>
</table>

</details>

<details>
  <summary>v1.0.0-rc.10 · 手机定时派单与计划复核</summary>

- **定时派单**　在手机或电脑上给智能体或角色安排日报、周报。先预览时区和执行日期，明确确认后启用。提交中断可按原请求号查询。[操作手册](docs/schedules.md)
- **异常复核**　模型执行失败或结果不明时，暂停后续派单。任务详情与计划记录可以双向查找。管理员可以筛选全员待复核计划、暂停其他人的计划。[权限和接口](docs/api.md#定时派单)
- **监控与移动验证**　新增延误、待复核、错过时点和排队过期监控。共 25 条告警规则和 36 张 Grafana 面板。手机流程增加 WebKit 验证。[升级说明](CHANGELOG.md)

</details>

<details>
  <summary>v1.0.0-rc.9 · 手机投产检查与多智能体验收试单</summary>

- **投产检查**　从手机或电脑逐台检查 Worker 与 OpenClaw 版本、第一条心跳、回传积压及每个智能体的执行记录。先列出缺少证据的智能体，可导出脱敏 JSON。[验收指南](docs/acceptance.md)
- **标准试单**　单独确认后，一批可验证 1 到 10 个「Mac 与智能体」组合。核对后如果模型或版本已变化，系统要求重新确认。断网后可查原批次与进度。[接口说明](docs/api.md)
- **首次接入排障**　管理员可撤销无法继续且从未上线的动态登记。新增版本不一致和等待首次心跳告警，现有 21 条告警规则和 32 张 Grafana 面板。[升级说明](CHANGELOG.md)

</details>

<details>
  <summary>v1.0.0-rc.8 · 结果补传、证据核查与回传监控</summary>

- **重启后补传**　Worker 默认先在原机加密保存待确认结果。网络恢复或 Worker 重启后，未过期的结果可自动补传。相同结果重复提交只记一次用量。[升级与排障](docs/delivery.md)
- **手机核查**　在「节点管理 → 补传结果」定位原 Mac 和具体执行。租约过期后收到的内容作为核查证据保留，当前结果和人工结论保持不变。管理员每次调阅原文都会留下审计记录。
- **企业验收**　新增 `--require-outbox` 检查选中设备的回传队列。更新[监控看板](observability/README.md)后可使用 19 条告警规则和 31 张 Grafana 面板。[升级说明](CHANGELOG.md)

</details>

<details>
  <summary>v1.0.0-rc.7 · 设备任务追踪、执行轨迹和异常回传</summary>

- **设备任务追踪**　设备失联时，从「集群概览 → 查看影响」查出所有指定排队、执行中和待核查的任务。支持逐页核对，覆盖最近 200 条以外的记录。[值班手册](docs/tracking.md)
- **执行轨迹**　任务详情逐次列出实际 Mac、智能体、时间、结果和用量。跨机重派后，手机上也能查到前一次尝试。
- **异常回传**　执行结果不明时默认等待核查。网络中断后，Worker 只补传已有结果。控制端对重复回传只计量一次。[升级说明](CHANGELOG.md)

</details>

<details>
  <summary>v1.0.0-rc.6 · 岗位方案、并发冲突检查和技能复核</summary>

- **岗位方案**　从一台 Mac 上已有的智能体提取角色和并发设置，核对技能后一次应用到最多 50 个智能体，支持差异检查和按批回退。[使用指南](docs/blueprints.md)
- **防止误覆盖**　管理员同时修改设备、资源池和智能体设置时，网页核对原值。出现冲突会提示刷新，已保存的修改继续生效。
- **探测和监控**　Worker 执行前重新核对已发现的智能体、网关健康和指定技能。岗位偏差和不可用数量进入控制台、Prometheus、Grafana 及现场验收。[升级说明](CHANGELOG.md)

</details>

<details>
  <summary>v1.0.0-rc.5 · 个人模板、派单回执与历史搜索</summary>

- **手机派单**　在新建任务中保存个人指令模板。提交时断网，回到原标签页可查询回执。控制端收到原单后直接显示那条任务。
- **历史搜索**　跨页查找任务 ID、指令摘要和岗位。员工只查自己的任务。管理员和运维还能按 Mac、技能和来源应用查找。
- **批量管理**　一次选中最多 50 台 Mac 暂停或恢复接单。任一变更失败，整批回滚。已开始的任务继续执行。[升级说明](CHANGELOG.md)

</details>

<details>
  <summary>v1.0.0-rc.4 · 值班、审计与告警</summary>

- **值班与排障**　概览集中显示长时间排队、待核查、审批、快照问题和令牌到期提醒。任务详情可逐台诊断，并发余量计入各 Agent 上限。
- **重试保护**　停用账号、结束工作流和灾备恢复后限制旧任务重派。多人同时处理时，控制台会核对执行次数，过时的重试或取消请求返回冲突。
- **审计与告警**　管理员可按人员、时间和目标筛选审计，导出当前页 JSON。更新 Grafana 看板和 12 条 Prometheus 告警规则。[升级说明](CHANGELOG.md)

</details>

<details>
  <summary>v1.0.0-rc.3 · 移动控制台与外部应用</summary>

- **移动控制台**　底部导航、触控表单、平板布局、主屏幕图标、断网提示和回到前台后的刷新。手机和电脑共用同一套身份与权限。
- **应用接入**　可指定 Mac、Agent 或角色与技能要求，为各平台分别设审批、配额和令牌期限。附带 MCP、HTTP、OpenAPI、Python 和工作流示例。
- **首次使用和排障**　从一次性接入码到首条试单提供指引。可查看排队原因、翻阅历史、核查失联任务和记录结论。[升级说明](CHANGELOG.md)

</details>

<details>
  <summary>v1.0.0-rc.2 · 智能体与设备恢复</summary>

- **同机分发**　给每台 Mac 的多个 Agent 分别设置角色、并发上限和接单状态。任务和工作流可直接指定某个 Agent，也可自动选择同一角色的空闲 Agent。
- **独立技能**　按 Agent 的工作区探测可用技能，管理许可范围。执行、用量与费用归到实际节点及 Agent。
- **电源与恢复**　支持受限的关机、重启、定时开机和断电恢复操作。选配开源 NanoMDM 或 Home Assistant 处理离线开机。Bitwarden 保存凭据，管理员按设备获取 SSH 解锁指引。[升级说明](CHANGELOG.md)

</details>

<details>
  <summary>v1.0.0-rc.1 · 集群管理与业务接入</summary>

- **设备管理**　区分 Worker 在线和 OpenClaw 可接单。新增硬件识别、重复实例检查、技能状态、分组策略与自动降载。
- **远程维护**　支持单机及批量操作、运维员申请、管理员审批、Gateway 启停、模型设置、Agent 管理、主配置快照、固定版本升级及 RustDesk 入口。
- **企业协作**　个人身份、部门资料、知识检索、多步工作流、飞书和企业微信回调、Paperclip 可选结果回写与多设备外部调度。
- **可靠性**　新增加密在线快照、隔离恢复、运维回执和投产检查工具。[升级说明](CHANGELOG.md)
</details>

<details>
  <summary>v0.2.0 · 首个多机试点</summary>

  设备接入、实时负载、任务租约、可选队列、用量报表与中文控制台。[历史发布](https://github.com/HappyStupidChild/clawpool/releases/tag/v0.2.0)
</details>
