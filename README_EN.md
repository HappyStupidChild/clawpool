<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/hero-dark.svg">
    <img src="./docs/images/hero-light.svg" alt="ClawPool · Manage OpenClaw across a fleet of Mac minis" width="100%">
  </picture>
</p>

<p align="center"><a href="./README.md">简体中文</a> · <b>English</b></p>
<p align="center"><a href="#overview">Overview</a> · <a href="#quick-start">Quick start</a> · <a href="#operations">Operations</a> · <a href="#verification">Verification</a></p>

## Overview

[Browse the current desktop and mobile screenshots](docs/screenshots.md). The examples use sample data. Historical screenshots link to their original release tags.

The Worker recognizes existing registrations, discovers local OpenClaw agents and suggests capacity. On a Mac, open `管理自启.command` to manage the per-user login service. The controller dashboard shows the last reported startup state of each Mac. Docker Desktop and LaunchAgents require a user login. See the [Worker guide](docs/worker-quickstart.md) and [scheduler checks](docs/docker-stack.md).

ClawPool schedules OpenClaw tasks across a fleet of Macs. Each Mac runs one Worker and can offer several agents. Workers pull tasks over HTTPS. The dashboard distinguishes an online Worker from a healthy OpenClaw Gateway with authorized agents.

<img src="./docs/images/overview.png" width="100%" alt="ClawPool console with simulated devices and workload">

[Copyright and licensing](#copyright-and-licensing) · [Acknowledgments](#acknowledgments)

## Quick start

Use Node.js 24.2 or newer. Run `node demo.mjs` and open [the demo](http://127.0.0.1:4311). All three demo workers are simulated, the database is in memory, and no model is called. Keep this unauthenticated preview on loopback.

[Source, npm and Docker](docs/opensource.md) · [Private npm package](docs/npm-package.md) · [Docker services](docs/docker-stack.md)

From the repository root, use `npm run upstream -- fetch --all` for editable checkouts pinned to upstream commits, `npm run deps -- install --all` for official npm dependencies, or `npm run docker:stack -- check` to inspect the Compose configuration. The `check` command leaves running services untouched. These paths can be combined.

**Docker Desktop groups services by Compose project.** The full LAN setup runs ten containers across six projects. Only `pool` in the `clawpool` project schedules tasks. You can maintain the optional services independently. Run `docker compose ls --all` to list projects or see the [project and service map in Chinese](docs/docker-stack.md#项目与容器对照表).

**Administration** is available on live controllers from the navigation bar or the mobile More menu. Check the [service inventory](docs/managed-services.md), [backup schedules, verification and single-file deletion](docs/managed-backups.md), [OpenClaw upgrade permissions](docs/openclaw-upgrades.md) and notification settings. The node view distinguishes loopback from private and other HTTPS connections. Devices using the same Worker endpoint share its server certificate and authenticate individually. Older clients may show an inferred transport or an unknown status.

**Certificate management** is available to admins from the navigation bar or the mobile More menu. The dedicated Docker Worker ingress uses automatic renewal by default. Check the live chain, renewal log and alerts, pause for one hour, resume early or request a verified renewal in the [certificate guide](docs/docker-stack.md#证书管理与手动续签).

Git links under `upstream/src` pin independent repositories. The [server example](ops/server.env.example) and [worker example](ops/worker.env.example) contain no credentials. Generate local configuration with `node ops/init.mjs http://127.0.0.1:4310` for loopback testing or choose a reachable HTTPS worker URL. Keep the resulting files private. Maintainers can run `npm run verify:sources -- --remote` to check the pinned commits and the remote main revision.

**New enrollment flow.** Assign each Mac an optional display name and a unique node ID. In the default **连接后勾选** mode, RC63 Workers discover agents on the target Mac. The controller waits for an administrator to select agents and shared concurrency after the first heartbeat. A selection cannot exceed local permissions without approval on that Mac. Use **预设配置** for older Workers or a known deployment profile.

After enrollment, adjust a Mac's shared concurrency and eligible agents in device details. RC62 Workers read dispatch settings live from the standard local configuration. The controller can suggest higher limits or additional agents for local approval. Automatically following verified OpenClaw agents is optional and grants no additional management permissions. [Updating an existing Worker](docs/worker-quickstart.md#修改已登记的设备) preserves its registration.

For real devices, run one controller. Extract the Worker to a dedicated location such as `~/ClawPool/mini-01/`, outside Desktop, Documents and Downloads. On macOS 15 or later, check Local Network access if the temporary login agent cannot connect. Open **执行机控制台.command** from the Worker archive on each Mac to inspect the local OpenClaw inventory, select agents by name or ID, check the endpoint and manage login startup. Administrators can compare the issued settings with the latest heartbeat and effective limits under **节点管理 → 接入配置**. [Download the release](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.117) and follow the Chinese guides for [LAN](docs/lan.md), [VPN or public HTTPS](docs/network.md) or [mixed ingress](docs/mixed.md). Open [the local dashboard](http://127.0.0.1:4310) with the ADMIN_TOKEN from the controller's private `ops/server.env`. Give each Mac its own 30-minute enrollment code and the clean Worker archive. If using an internal CA, distribute only the verified public root certificate.

## Controller failover

Use the optional [PostgreSQL profile](docs/availability.md) for a single active controller, standby election and a stable Worker endpoint. PostgreSQL stores durable page data and election terms. Each active process reconstructs its SQLite working copy. For host failure protection, place controllers on separate hosts with an independently available database and ingress. The regular single-node installation is unchanged.

![Controller failover and history](docs/images/availability.png)

## Agent conversations

ClawPool groups desktop navigation into nine modules, with a second row of role-specific links. On phones, open More to see the same groups. Existing bookmarks work. Press Command-K or Ctrl-K to search for a screen.

Manage [staff profiles](docs/staff.md), reporting lines, shifts, ratings and verified provisioning across authorized devices. Copy a profile or transfer it with its direct reports. Historical work and charges retain the original identity.

Use [agent teams](docs/teams.md) to plan projects, assign agents across devices, run level-by-level or sequential workflows and review deliveries. Delegation proposals need a human decision.

Use the [model center](docs/models.md) to discover and test compatible models, set routing priorities, rotate encrypted channel credentials and review per-device changes before deployment. Monthly dispatch limits can apply per user, department or agent on a specific device. The on-call assistant keeps separate credentials. Review the full list of scoped agent model differences and preview changes by device before submitting a batch.

Use [File management](docs/drive.md) for personal, department and project files. Review versions, restore deleted items and send a specific version to an authorized agent. Administrators can open [文件互传](docs/images/device-volumes.png) on a device’s detail page. The left pane offers the controller Mac, other Workers, platform storage and the browser computer. Managed Macs expose a [read-only startup disk root](docs/images/device-root.png), the current user's directory and eligible mounted local volumes. Each pane can show ordinary hidden files. Choose read or read-and-add access once in the [Worker console](docs/images/worker-files.png) to browse eligible files, search and copy in either direction. Up to eight individually shared folders are still supported. Folders retain their hierarchy. Existing names are skipped without merging. Only the disk inventory is enabled by default. The [transfer policy](docs/images/transfer-policy.png) defaults to 10 GiB per file. Platform storage also counts against the account quota, initially 512 MiB.

Employees start on [My Work](docs/workbench.md). Choose a role or agent, start from a preset or personal template, and review the request before dispatch. Pin frequent tasks, continue drafts and conversations, and track scheduled runs and deliveries. [Desktop](docs/images/workbench.png) · [Mobile](docs/images/workbench-mobile.png)

Open the [Skill Market](docs/skill-market.md) to review Markdown instructions and distribute a published revision to individual agents on multiple Macs. Compare versions, roll back or remove a skill after a workspace check. Each Worker must grant permission locally. [Desktop](docs/images/skill-market.png) · [Mobile](docs/images/skill-distribution-mobile.png)

Use [API Management](docs/api-center.md) to prepare client settings, export a capability-specific OpenAPI document and publish versioned business forms. [Desktop](docs/images/api-center.png) · [Mobile](docs/images/api-center-mobile.png)

Open [Remote Management](docs/remote-center.md) to inspect Mac and OpenClaw inventories, compare redacted settings and confirm changes per device. Each Worker must grant access locally. [Desktop](docs/images/remote-center.png) · [Mobile](docs/images/remote-center-mobile.png)

The [internal app marketplace](docs/marketplace.md) turns agents, roles and compatible workflow snapshots into forms. Administrators choose an audience, preview and publish. Employees submit files, track approvals and open results under their own permissions.

![Internal app marketplace](docs/images/marketplace.png)

[Analytics](docs/analytics.md) compares usage, historical cost estimates and AI staff performance across equal time windows. Inspect attempts, retry counts, missing prices and human ratings. Administrators can export grouped CSV reports. [Desktop](docs/images/analytics.png) · [Mobile](docs/images/analytics-mobile.png)

[Message Center](docs/messages.md) brings personal reminders, approvals, task progress and workflow alerts into one inbox. Snooze an item, review the original request or opt into generic mobile alerts. [Desktop](docs/images/messages.png) · [Mobile](docs/images/messages-mobile.png)

[Automation Center](docs/automation.md) lets administrators and operators schedule a saved workflow or react to device health, queue depth, job outcomes and workflow events. Preview each rule before enabling it. Follow the resulting run or check the recorded reason for a skipped event. [Desktop](docs/images/automation.png) · [Mobile](docs/images/automation-mobile.png)

Use [Workflow Studio](docs/studio.md) to assemble a versioned graph from 15 node types. Connections determine which nodes run next. Inspect the inputs, outputs and approvals of a saved run. Single-node tests execute real actions. [Desktop](docs/images/studio.png) · [Mobile](docs/images/studio-mobile.png)

Open the [knowledge center](docs/knowledge-center.md) to search document versions locally, inspect citations and send selected evidence to an authorized agent or workflow.

Open [Unified chat](docs/conversations.md) to talk to one or more authorized agents, target a member, share files and use a completed response as input to a task or workflow. Existing Workers can use bounded text handoff. Native continuation and per-turn model selection require Worker support.

## On-call assistant

Administrators can choose devices and actions in AI 助手 → 值班助手. Start periodic checks, track individual devices, preview changes and take over incidents. Local Chinese commands work without an LLM. Configure a [model API, local Ollama or a dedicated OpenClaw observer](docs/operations-agent.md#模型接入). LiteLLM uses the custom compatible API entry. Select analysis per question, even with monitoring paused. Context sharing and automatic incident analysis require separate approval. [Manage threads](docs/operations-agent.md#管理值班会话), pin and search past exchanges, customize the assistant’s voice, attach a document or image, and stop a streaming response. [Review a batch](docs/operations-agent.md#批量操作与部门日报) before dispatch, track individual receipts, and schedule private daily department reports.

![On-call assistant](docs/images/oncall.png)

## Manage the controller and Workers

Administrators can use **节点管理 → 设备详情 → 网络与位置** to view [one primary device IP and location](docs/images/device-location.png) on [desktop or mobile](docs/images/device-location-mobile.png). With local macOS permission, the Worker uses Core Location on startup, hourly and on administrator request. With Worker rc.71 or newer, administrators can request a street address from Apple Maps for the rounded coordinates. New rc.116 enrollments default to hourly address updates through Apple Maps. Choose 6 hours, 12 hours or manual lookup at enrollment or in the panel. Upgrades retain existing preferences. The address expires with the fix after 24 hours. The Worker panel can disable sharing and clear the fix. Optional subnet rules provide an approximate region within the organization.

Open [Device configuration](http://127.0.0.1:4310/#management/configuration) to inspect per-Mac OpenClaw providers, endpoints, credential sources, models and power settings. After local authorization, administrators can roll out model settings and encrypt a replacement API key separately for each Worker. Existing keys and independent login profiles are never displayed. [Local consent and migration](docs/device-config.md).

When creating a console task with external effects, choose its operation type and business reference under **任务可靠性**. Administrators use [reconciliation](docs/images/reliability.png) to review exceptions, take ownership and record confirmed outcomes. [Mobile review](docs/images/reliability-mobile.png) uses the same checks. An external system must still confirm the actual effect. Generic tasks and third-party submissions keep their existing policies.

Under **管理中心 → 自愈策略**, start with [one idle device](docs/images/healing.png). Review the [thresholds on mobile](docs/images/healing-mobile.png) before applying a policy to a group. Intake protection preserves running tasks. Gateway restarts require a separate opt-in, local management permission, a compatible Worker and a prior healthy observation. Review uncertain outcomes manually.

Use [fleet diagnostics](docs/images/fleet-verification.png) to identify devices needing attention. Inspect the [configuration evidence](docs/images/configuration-check.png) on [desktop or mobile](docs/images/configuration-check-mobile.png). A successful file write alone cannot confirm a running Gateway has loaded a change.

The [OpenClaw upgrade view](docs/images/openclaw-upgrade.png) shows installed and latest versions, policy and status on [desktop and mobile](docs/images/openclaw-upgrade-mobile.png). Under stable release management, expand Advanced settings to review pinned versions. Edit the list in the [Worker panel](docs/images/worker-upgrade.png). Enrolled Workers on rc.72 or later report the changes on their next heartbeat.

The [Worker update guide](docs/worker-updates.md) covers one-time approval, signed GitHub releases, automatic version checks and phased rollouts. For an older standalone installation, pause work, wait for outstanding results, then open **启用远程升级.command** from the [offline bootstrap ZIP](https://github.com/HappyStupidChild/clawpool/releases/download/v1.0.0-rc.117/ClawPool-Worker-Bootstrap.zip) on that Mac. After approval, select up to 50 devices in **管理中心 → 版本与升级**. The first Mac must verify its new instance before up to three Macs can update in parallel.

Open the [management center](http://127.0.0.1:4310/#management) on the controller as an administrator. [Dispatch settings](docs/operations.md#调整调度策略) include pressure thresholds, capacity limits, load weights and the preference window. Preview the impact before saving. [Storage settings](docs/operations.md#调整存储配额) set separate per-account limits for uploaded documents and generated files. Lowering a limit preserves existing data.

On each managed Mac, open **执行机控制台.command → OpenClaw 升级授权 → 开启稳定版托管** to grant stable-channel upgrades once. In [Versions and upgrades](http://127.0.0.1:4310/#management/versions), check eligible devices and review batches grouped by target version. Only a confirmed upgrade installs software. Fixed version lists and signed Worker updates remain independent. See [OpenClaw upgrades](docs/openclaw-upgrades.md).

[Workflow templates](docs/business.md#个人流程模板) keep the step design separate from the current job's files and shared background. The [personal file list](http://127.0.0.1:4310/#results/files) supports search, download, forwarding and removal.

## Remote desktop

Administrators can launch RustDesk from a device summary with a logged routine inspection request. For approved unattended Macs, configure per-device authentication in the native client. ClawPool passes the bound ID only. [Setup and revocation guide](docs/remote.md)

## Track a rollout on a phone

Administrators can search for **接入待办** to check pending registrations and codes expiring in the next five minutes. Select up to 100 expired entries across pages to review them. Preparing a new batch fills in the device IDs only. Confirming cleanup removes only the selected expired codes. If another administrator replaces one, the entire cleanup stops.

In **接入批次**, filter by device ID, expand the ready list and select **查看试单覆盖**. The controller rechecks that each Mac still belongs to that batch and is ready. Viewing [the report](docs/images/enroll-readiness-mobile.png) does not dispatch any jobs. [Rollout checks](docs/acceptance.md#验证接入待办与批次验收)

## Check Worker outages on a phone

Administrators and operators can search for **离线巡检**. Filter by ongoing outages, recoveries within the last 24 hours or repeated interruptions. Open [the timeline](docs/images/outage-history-mobile.png) and check job impact and agent availability separately. A resumed heartbeat alone does not establish readiness to take work.

By default the controller waits two minutes after startup and records a new interruption after two minutes without an accepted heartbeat. Administrators can set this threshold from 1 to 60 minutes in notification settings. Unreported, paused and actively maintained Macs are excluded from new incidents. Optional [private ntfy alerts](docs/notifications.md#设备离线提醒) are off by default. They combine affected devices without including names or job data.

## Review application token deadlines on a phone

Search for **到期巡检** to see tokens expiring in the next seven days and tokens that expired within the last 24 hours. Tap a time range, open an application and return to the filtered list. The console checks the token and grant versions before rotating or revoking access. Refresh any older tabs after upgrading.

Administrators can enable **到期提醒** on an existing private ntfy topic. Delivery is off by default. Each token version can prompt a reminder at seven days, 24 hours and expiration. The controller combines simultaneous reminders and omits app names and credentials. Confirm receipt on a real phone before relying on notifications.

[Mobile view](docs/images/app-expiry-mobile.png) · [Setup](docs/notifications.md#应用令牌到期提醒) · [Acceptance checks](docs/acceptance.md#验证到期巡检与提醒)

## Bind a platform to its application

Check the [platform, environment and owner](docs/images/app-settings-mobile.png) before sharing an endpoint. You can pause new submissions and keep existing receipts available while the caller verifies its configuration. These images use offline samples. Third-party integration testing is pending.

Use the address generated by **应用接入 → 接入示例**. For the sample application `sales-hub`, the MCP path is `/api/v1/apps/sales-hub/mcp`. Check the catalog's `appId` before submitting. For the CLI, use `node integrations/agent-cli.mjs capabilities --app-id sales-hub` with the root URL and the app's credential configured. A mismatch stops the request. Existing generic endpoints still work.

**应用巡检** highlights active apps that have yet to read the bound catalog, expire within seven days, have hit a quota or have no ready capabilities. Rotating a token or updating a grant resets the catalog indicator. Check the caller's copy and run a test task to confirm delivery.

To see how much work a specific agent can take, select **指定智能体** in the capacity view. The total takes each Mac's shared slots and that agent's limit into account.

[Binding status on mobile](docs/images/app-binding-mobile.png) · [Routing capacity](docs/images/agent-slots-mobile.png) · [Integration examples](docs/platforms.md)

## Trace an external request on a phone

Administrators can search for **应用工单** in the console or open **本应用工单** on an application's page. Enter the original request ID and check the application ID before acting. Two platforms can use the same request ID. **我的审批** lists decisions you made. **需关注** includes successful jobs with a missing or incomplete result. Check the caller's own receipt log to confirm delivery.

[Phone example](docs/images/app-orders-mobile.png) · [Desktop example](docs/images/app-orders.png) · [Admin API](docs/api.md#应用工单) · [Acceptance checks](docs/acceptance.md#验证应用工单)

New trial batches also check the ordered list of Mac and agent pairs against the submitted tasks. Older batches have no saved digest. Run fresh trials before accepting a deployment.

## Track a fleet operation on a phone

Administrators and operators can search for **运维批次** in the console or open it from 运维审批. Each batch shows up to 50 Macs. Tap a status count to find individual devices, then open the batch to review decisions and messages. A batch can have pending approvals and failures at the same time. Each device still needs its own decision.

After a disconnect, use the original account and request ID to recover the receipt. The device page flags a receipt that belongs to other Macs. The [batch API](docs/api.md#按批次查看进度) reports live member statuses. Older records without batch IDs remain in the per-device history. Back up the controller before upgrading it, then refresh the dashboard and update clients. New batches retain their original member count.

[Mobile example](docs/images/operation-batches-mobile.png) · [Desktop example](docs/images/operation-batches.png) · [Rollout checks](docs/acceptance.md#验证运维批次)

## Check results on a phone

Open **结果中心 → 需核对** or search for **结果需核对**. [The mobile view](docs/images/results-attention-mobile.png) filters successful jobs with blank text, truncation, missing attachments or replaced characters. Employee progress, followed jobs and exception notifications flag the same cases. Verify the original before you run a job again.

After upgrading the controller, HTTP and MCP clients can add `"includeOutputWarnings":true` to [batch receipt requests](docs/apps.md#批量检查交付结果). A successful receipt then includes `outputWarning`. Check that the field exists and is empty before fetching and validating the actual output. Older clients can keep their current requests. Allow time for the first startup to index existing successful results.

## See why a Mac cannot take another job

Open **集群概览 → 可用并发** to compare each Mac’s shared slots with the limits of its eligible agents. One agent capped at one running job can leave five of six host slots unused. The [mobile diagnostic view](docs/images/capacity-mobile.png) shows which limit applies and separates workers awaiting a first heartbeat from offline devices.

When the same author edits a draft on different devices, they can [compare both versions](docs/images/draft-review-mobile.png) and select the title and prompt separately. Approval screens clear consent on disconnect. Workers decline stale claims after a long sleep. Upgrade the controller and each Worker using complete packages and preserve the local configuration and result queue.

## Check application quota before submitting

A free Mac can still have requests waiting for approval. In **应用接入 → 接入示例**, check daily submissions, outstanding requests and device availability separately. A pending approval consumes one outstanding slot. Midnight UTC only resets daily submissions.

With the application URL and token already configured, use `node integrations/agent-cli.mjs capacity --capability brief` or `python3 integrations/examples/clawpool.py capacity --capability brief`. Replace `brief` with an authorized capability. Read `ready` and `reason` from the JSON response. The check reserves no quota. For a missing acknowledgment, look up the original request ID even when new submissions are blocked.

[Quota in the application profile](docs/images/app-quota-mobile.png) · [n8n and Dify](docs/platforms.md#读取能力与额度) · [HTTP and MCP](docs/api.md#能力清单)

## Choose an agent or role on mobile

Employees can open **我的任务 → 新建任务 → 查找目标** and search by name, ID or purpose. Filter by availability or by assignment type. Selecting an entry fills the form and keeps the task text and attachments. Review the task before sending it. Scheduled tasks use the same picker and require separate confirmation.

Administrators can label an agent and a role with identical IDs independently in **用户权限 → 派单说明**. Each department has its own labels. The picker only shows existing grants. Labels never change permissions or become part of the task prompt.

[Phone](docs/images/target-picker-mobile.png) · [Desktop](docs/images/target-picker.png) · [Admin view](docs/images/target-guides.png) · [Mobile access](docs/access.md)

## Mobile approval alerts

Administrators can open **审批提醒** from **应用接入** or **运维审批**. Test your private ntfy subscription, choose external app requests, maintenance requests or both, and save. Alerts start with new requests and exclude work already decided by the time delivery starts. Open the console to review and decide. The alert contains no task text, IDs, links or action buttons. Personal task alerts remain independent. Search for **手机提醒** to find them.

[Setup](docs/notifications.md#管理员审批提醒) · [Phone](docs/images/approval-notices-mobile.png) · [Desktop](docs/images/approval-notices.png) · [Verification](docs/acceptance.md#验证审批提醒)

## Check each agent across Macs

Open **节点管理 → 投产检查 → 试单覆盖** or search for **试单覆盖** as an administrator or operator. Each Mac has its own trial record for an agent ID. Check which agents were excluded and why, then filter by role, model or trial state. You can select up to ten targets across pages. Sending requires confirmation and may incur model charges. Rechecking a batch uses the Macs from its receipt and highlights its targets alongside the other eligible agents.

[Field guide](docs/acceptance.md#跨设备核对试单覆盖) · [Phone](docs/images/trial-coverage-mobile.png) · [Desktop](docs/images/trial-coverage.png) · [API](docs/api.md#试单覆盖明细)

## Optional mobile notifications

In **我的关注 → 手机提醒**, select alerts for failed tasks and outcomes that need review, or include completed and cancelled jobs. Notifications are off by default. The controller can send generic messages to private topics on a self-hosted [ntfy](https://docs.ntfy.sh/) instance. Subscribe in the ntfy app with your read-only account. Return to ClawPool and tap **发送测试**. Check your phone for the message before saving your alert preferences. The demo sends nothing.

[Setup](docs/notifications.md) · [Phone view](docs/images/notices-mobile.png) · [Desktop view](docs/images/notices.png) · [On-site checks](docs/acceptance.md#验证手机提醒)

## Follow tasks across devices

After submitting a task on a phone, select **关注任务** on the receipt or task detail. Open **我的关注** on another device signed in to the same controller and account. A badge counts tasks with updates. Review failures or uncertain outcomes in **异常**. Marking filtered rows as read only applies to the displayed versions. If any task has changed, reload and check the new status first.

Each user can follow up to 30 of their own manual tasks or individual scheduled runs. Unread counts stay in the console. Following or unfollowing a task leaves its execution unchanged. Normal restarts and token rotation preserve the list. Account deactivation and disaster recovery clear it.

[Try the demo](http://127.0.0.1:4311/#following) · [Phone view](docs/images/following-mobile.png) · [Desktop view](docs/images/following.png) · [Guide](docs/dispatch.md#跨设备关注任务)

## Open the mobile console

Enable the native HTTPS management listener on a trusted LAN or VPN. In the administrator console, open **节点管理 → 接入地址 → 扫码打开手机控制台**. The QR code is generated locally with the [MIT-licensed Nayuki encoder](web/qrcode.js). It contains only the mobile HTTPS origin. Check the address and certificate on the managed phone, then sign in with a personal token. The screenshots use example addresses.

The dashboard flags certificate expiry at 30 and 7 days and identifies other listeners using the same certificate. It reports the server certificate loaded at startup. Run `node ops/lan-status.mjs --json` separately on the controller to inspect the generated LAN files. Check proxy certificates independently. Coordinate rotation and restart with the operators.

[Phone view](docs/images/certificates-mobile.png) · [Desktop view](docs/images/certificates.png) · [Mobile setup](docs/access.md#扫码打开手机控制台) · [Rotation](docs/lan.md#人工轮换)

## Start on a phone and finish on a computer

In [the queue](http://127.0.0.1:4311/#jobs), open **新建任务 → 我的草稿** and select the store follow-up example. Review the two references and the target Mac before editing. Use **更新草稿** to save. In a real deployment, sign in to the same controller with the same account on another device. A stale version cannot overwrite the latest one. A successful dispatch consumes the draft in the transaction that accepts the task.

The controller keeps up to 20 private drafts per account. Saving is explicit. Reopening a draft resets retries, checks access to its references and requires a new choice if a pinned Mac has been retired. Restarting the controller keeps drafts. Disaster recovery clears their contents to prevent duplicate dispatches.

[Phone view](docs/images/drafts-mobile.png) · [Desktop view](docs/images/drafts.png) · [Operator guide](docs/dispatch.md#换设备继续编辑草稿)

## Choose an agent on a specific Mac

Upgrade the controller first, then each Worker. The Worker now discovers up to 512 local agents and accepts a list of up to 256 authorized IDs. A larger inventory suspends new work until the list is back within the discovery limit. Existing leases can still finish.

In the [mini-03 demo](http://127.0.0.1:4311/#nodes/mini-03/agents/writer), search for `brief` to compare `research` and `writer` on the same Mac. **空闲并发** shows the remaining shared capacity. Each agent can also have a lower individual limit. Use **核对标准试单** to check the selected member on this Mac. Sending a trial requires a separate selection and confirmation.

The first guided task now requires an explicit choice if several agents are eligible. When enrolling several devices, finish handing over the single-use codes before leaving the dialog. Closing it discards the displayed codes without revoking them.

[Phone view](docs/images/roster-mobile.png) · [Desktop view](docs/images/roster.png) · [Operator guide](docs/operations.md#核对本机智能体)

## Find a task sent from your phone

Open [My submissions](http://127.0.0.1:4311/#sent) in the demo. Search for `产品周会` and choose **查看任务** to see the matching task. When sending a new task, add an optional personal title. The controller stores it with your account and keeps it out of the prompt and Worker payload.

After submission, **查看本次任务** opens the exact task on the receipt. If the connection drops, check the receipt before sending anything again. On another device, sign in to the same controller and account. Open **我的派单** to search your manual submissions by title, requested target or task ID. Use **查看最新** to include newer submissions while paging.

[Phone view](docs/images/sent-mobile.png) · [Desktop view](docs/images/sent.png) · [Personal history API](docs/api.md#我的派单)

## Review a group of Macs before maintenance

In [Node management](http://127.0.0.1:4311/#nodes), open **筛选与排序**. Try department `运营组` and agent `writer` in the demo. Select both matches, search for `mini-03` and tap **查看已选**. The list still includes `mini-02` and labels it as outside the current page. Remove individual IDs or clear the selection. These steps leave device settings unchanged.

You can combine exact group, tag, agent and version filters with live CPU, memory, disk and capacity signals. Pages contain 12 devices. Adding matches across pages leaves the previous selection intact if the combined set would exceed 50 devices. Returning from device details restores the filters and page, with no devices selected. [Mobile example with a Worker version filter](docs/images/node-list-mobile.png) · [Operator guide](docs/operations.md#筛选和核对多台-mac)

The Worker now prioritizes skill checks for explicit maintenance targets, recently used agents and local grants while rotating older observations. Each sweep retains its limit of eight probes, two concurrent probes and a shared ten-second budget. Large inventories or slow CLI responses can still leave some agents without current skill evidence.

## Find a Mac, an agent or an older job

Tap the magnifying glass on a phone, or press **⌘ K** or **Ctrl K** on a computer. Try `mini-03 writer` in the demo to distinguish agents that share an ID across Macs. Administrators can also type `MCP` to open the integration guide. Employees can pick an authorized role or agent to prefill a new job and review it before sending.

Choose **任务** and submit a job ID or the original target ID to look up older jobs. Employees can search only their own jobs. Administrators can use **应用请求号** to find an exact, case-sensitive application request ID and distinguish callers by application and capability. [Mobile search for `brief`](docs/images/quick-mobile.png) · [Usage guide](docs/dispatch.md#快速查找)

## Connect and reconcile an external application

Under **节点管理 → 接入地址**, administrators can copy the configured Worker, mobile management and application URLs separately. In **应用接入 → 接入示例**, select a capability. The MCP, HTTP and CLI examples share its trial request ID. Save it before closing the dialog to recover a missing receipt.

Choose **应用月报** in the application profile, or open **用量统计 → 用量月报** as an administrator or operator. Group by application, then capability. **执行明细** lists individual attempts, actual Macs, agents, models, token breakdowns and estimated charges. Two applications using the same capability ID are accounted for separately. [Phone screenshot](docs/images/app-ledger-mobile.png) · [Reconciliation guide](docs/ledger.md#应用与能力月报)

## Enroll a batch of Macs

In **接入设备**, generate up to 100 IDs and choose a Worker endpoint. Use one batch per combination of network, agents, tags and local concurrency limit. Review conflicts before issuing. Deliver each Mac’s single-line configuration separately from its 30-minute one-time code.

Run `接入或启动执行机.command` on that Mac. Paste the configuration, verify the target, certificate and permissions, then type `yes`. The assistant checks the local OpenClaw CLI, agent IDs, Gateway and Worker endpoint before asking for the code. Use `node ops/onboard.mjs --check` for a check without enrollment. Existing Workers can still launch with their node ID. Upgrade the sole controller and add `POST /api/worker/hello` to the Worker proxy before distributing the new archive.

Under **接入设备 → 接入批次**, administrators can check progress after closing the enrollment dialog. A batch records expected settings and shows differences against current heartbeats. It never recovers a code. See [first-run instructions](docs/worker-quickstart.md) and the [network guide](docs/network.md).

### Check who relies on a Mac before maintenance

On a phone or desktop, sign in as an administrator and open **节点管理 → 授权覆盖**. Simulate removing up to 50 registered Macs. **失去覆盖** shows employee targets and published app capabilities that would lose their last matching Mac. Several agents on the same Mac count as one device. A busy Mac can still serve the next request when a slot frees up. The page lists approval and quota constraints separately.

In the [local demo](http://127.0.0.1:4311/#coverage), confirm **演练应用审批** once to create three mock requests. Select `mini-03` and tap **移出影响评估**. The `report` capability drops from one Mac to zero. **实际预检** checks live routing with the Mac still present. The simulation never pauses a Worker or creates jobs. [Phone screenshot](docs/images/coverage-mobile.png) · [Operations guide](docs/operations.md#授权覆盖)

### Check a Worker after enrollment or an upgrade

Open **节点管理 → 接入诊断** on a phone or desktop as an administrator or operator. Filter registered Macs by missing first heartbeat, offline status, version mismatch or recent rejection. During a rolling upgrade the old Worker may still be online. The page shows the last accepted version separately from the rejected process. Only a later accepted heartbeat from the same instance confirms recovery.

Stop the old process after draining jobs and pending deliveries. The replacement retries automatically until more than 20 seconds have elapsed since the old Worker's final heartbeat. If conflicts persist, check for a second background or interactive process. Confirm agent availability separately with **投产检查**. The controller retains the latest authenticated rejection episode per node in memory for 30 minutes after the last rejection. Restarting the controller clears the list.

[Mobile preview](docs/images/connections-mobile.png) · [Desktop preview](docs/images/connections.png) · [Operations guide](docs/operations.md#接入诊断) · [Monitoring](observability/README.md)

## Mobile and external applications

The [mobile console](docs/access.md) runs in a browser. After LAN initialization, use `配置远程入口.command` on the controller, select an endpoint, save, drain active jobs and restart `启动局域网控制台.command`. Keep management on a trusted private network or VPN, verify the certificate and sign in with an individual credential.

| Default port | Audience | Purpose |
| --- | --- | --- |
| 9445 | Team members | Responsive dashboard, jobs, devices and role-based approvals |
| 9444 | Other agent platforms | Scoped MCP at `/mcp`, OpenAPI schema at `/api/v1/openapi.json` |
| 9443 | Each Mac running a Worker | Enrollment, heartbeats, assignments and results |

The first two listeners are opt-in. An administrator publishes a capability for selected Macs and agents, adds approval and usage limits, and issues one application token per caller. Keep that credential in the calling service. Use [the first job walkthrough](docs/apps.md), [MCP and CLI instructions](docs/mcp.md) or [OpenClaw, Dify, n8n, Coze and Python examples](docs/platforms.md). Agents process free-form input, so enforce actual tool and data permissions in the execution environment.

## Quote a specific line from a long document

In the [local library demo](http://127.0.0.1:4311/#files), select **知识正文** and search for `缺货天数`. The inspection log has three matches beyond the default excerpt. Choose **选取片段**, jump to match 3 and select **仅本行**. Check the highlighted store entry and tap **用于新任务**. Nothing runs until you submit the form.

Choose a single line or a window of 400, 1,200 or 3,600 UTF-16 units. The form retains the file ID and selected range. The controller checks access and reconstructs the exact text from the original document on submission. Each file supports one selection per job. See the [mobile example](docs/images/passage-mobile.png) and [API guide](docs/api.md#按关键词选取片段).

## Check the text an agent will receive

Open the [local library demo](http://127.0.0.1:4311/#files), select **知识正文**, and search for `缺货天数`. The short retail CSV includes that field in its quote. The longer inspection log mentions it only after the cutoff. Use **预览引用** to see exactly what the task will include, then choose **引用到任务** on the CSV.

On mobile or desktop, use **从全库选材** to search past the 12 recent references, select up to three documents across pages and change their order. **应用选择** updates the form. Cancelling the selection keeps the original draft. Staff can search across departments. Employees see only their own department. See the [mobile example](docs/images/library-mobile.png) and [controller API](docs/api.md#分页检索资料库).

## Edit a past task as a new job

Open the [local results demo](http://127.0.0.1:4311/#results) after the sample jobs finish. Choose **查看结果 → 任务详情 → 编辑为新任务**. You can also start from your own completed, failed or cancelled manual job on a phone or desktop. Review the instruction and references, change the target if necessary, then submit once. The original stays intact. The new job defaults to a single attempt.

The form counts the instruction locally and requests only the length of the selected references. Missing references require confirmation. Legacy records with inseparable reference text, automated tasks and recovered records are excluded. Unsaved edits are cleared if the page is hidden. See the [mobile example](docs/images/reuse-mobile.png) and [controller API](docs/api.md#复用个人任务和核对引用长度).

## Find and save a result

Open **任务队列 → 结果中心** on a [phone](docs/images/results-mobile.png) or [desktop](docs/images/results.png). Search by job ID or dispatch target, click the star and open **我的收藏** on another device with the same account. **查看结果** opens the text without loading the original prompt. Copy it or download a UTF-8 text file. [Try the local demo](http://127.0.0.1:4311/#results) after its simulated jobs finish.

Employees can see their own successful jobs. Administrators and operators can also search by the Mac and agent that ran a job or the application and capability that submitted it. Favorites are private to each account. Viewers have no access to results.

The application CLI returns text. Automation must check [outputWarning](docs/api.md#结果完整性) even on a successful job. Stop for human review if text is missing, truncated or altered, or attachments were omitted. The application CLI command `node integrations/agent-cli.mjs result --id JOB_ID` prints the text verbatim on success and exits with code 4 on a warning.

## See which Mac ran each attempt

Administrators and operators can open **任务队列 → 执行记录** on a [phone](docs/images/executions-mobile.png) or [desktop](docs/images/executions.png). Search by job ID or open a Mac or agent to see its recorded work. Each row keeps the original request target, the actual Mac and agent, the outcome of that attempt and the current job status. Distinct job totals count each job once, even after retries.

In the [local demo](http://127.0.0.1:4311/#executions), choose **演练自动重试** and confirm. The first simulated attempt fails. Another available Mac can pick up the same job. Refresh after about ten seconds and open **执行轨迹** to compare both attempts. You can reopen the same exercise without creating a second job. See the [guide](docs/operations.md#按设备和智能体查执行记录) and [API](docs/api.md#执行记录).

## Track your own jobs

Sign in as an employee and open **我的任务 → 任务进度** on a [phone](docs/images/progress-mobile.png) or [desktop](docs/images/progress.png). Select **需关注** for long waits, unavailable targets, failures and results that need verification. Search by job ID or dispatch target. Filter by agent, role or schedule. Open the job to see recorded attempts, the schedule deadline when queued and the result on success.

For an uncertain outcome, copy the job ID and ask an administrator to check the business system before submitting anything again. Closing the record does not reverse external effects. Employees see only their own work. The default demo uses an administrator account. See the [walkthrough](docs/dispatch.md#查看个人任务进度) and [API](docs/api.md#个人任务进度).

## Recover a missing job ID

If an external platform loses the submission response, use the original business request ID. With an application token, call `clawpool_receipts` over MCP or `POST /api/v1/receipts` with `{"requestIds":["order-001","order-002"]}`. Pass 1–50 distinct, case-sensitive IDs. Results follow the input order and contain only metadata from that application. A missing receipt can mean the submission is still in transit. Check the original transaction before retrying, especially if `needsReview` is true.

Administrators can open **应用接入 → 核对回执** on a phone or desktop. In the [local demo](http://127.0.0.1:4311/#apps), create the three simulated requests in **演练应用审批**, close the approval dialog and choose **核对回执 → 填入 3 个演练请求号 → 核对回执**. Selecting **查看任务** now filters the full history by the exact app ID.

[Mobile view](docs/images/receipts-mobile.png) · [Desktop view](docs/images/receipts.png) · [Receipt API](docs/api.md#按原请求号核对回执) · [Rollout checks](docs/acceptance.md#验证应用回执)

## Approve external requests on a phone or desktop

Run `node demo.mjs` and open [应用接入](http://127.0.0.1:4311/#apps). Choose **演练应用审批** and confirm to create three sample requests. Approve one, reject another and check the simulated result in **任务队列**. The exercise runs once per demo session without connecting to another platform.

Administrators can open **审批中心** and filter pending requests by application, capability, exact request ID, desktop access or expiry within ten minutes. The earliest deadline comes first. Check the source, complete prompt and allowed Macs before deciding. After a connection loss, query the decision and compare its ID. To find a processed request, select **精确查原请求号** in the task queue. Check the application as well as the request ID. See the [workflow](docs/apps.md#应用审批中心), [phone screenshot](docs/images/approvals-mobile.png) and [desktop screenshot](docs/images/approvals.png).

## Change an existing integration from a phone or desktop

As an administrator, open **应用接入 → 修改授权**. Select Macs, agent IDs or roles, skills, approvals and limits. Use **派单预检** to check routing, then **预览变更** to see which requests will be cancelled. Every holder of the existing token receives the new permissions immediately. Create a separate application when switching teams or trust boundaries.

Quota changes alone preserve jobs and daily usage. Editing or removing a capability cancels its pending and queued requests, including edits to descriptions and timeouts. Running jobs continue. Use **查询本次变更** to check the receipt after a lost response. See the [walkthrough](docs/apps.md#修改已有应用授权), [mobile view](docs/images/app-grants-mobile.png) and [desktop view](docs/images/app-grants.png).

## Delegate work to a department

Open **用户权限 → 部门管理** to review existing departments or register one before its first Mac arrives. **岗位管理** lists roles by department. Assign agents across Macs, inspect who has access and archive unused entries. Human-readable labels can change without changing routing keys or historical records.

Use **调岗或改角色** to preview the impact of moving a person to another department or account role. Confirm with the old ID. The scheduler retires the old identity and issues a new one in a single transaction. Hand over required files and work beforehand. The new identity has its own token and history. See the [transfer guide](docs/operations.md#管理部门岗位和调岗).

Assign a department to each Mac and give eligible agents a shared routing role such as `brief`. In **用户权限 → 添加用户**, create a personal employee account in that department. Select the role to let the scheduler choose a matching agent, or grant specific agent IDs. A role and an agent with the same name require independent grants. Future eligible members of that role can also receive work.

Employees can use the phone or desktop dashboard to check availability, dispatch a task or schedule a recurring report. They see their own history and results. An administrator can use **修改范围** to preview the effects of a grant change. On confirmation the controller cancels affected queued work, preserves active leases and pauses affected schedules. The employee keeps their token. Restoring a grant requires the owner to resume each paused schedule manually. See the [operator guide](docs/operations.md#给员工分配岗位) and [upgrade notes](CHANGELOG.md).

<p align="center">
  <img src="./docs/images/employee-mobile.png" width="32%" alt="Employee dispatch from a phone">
  <img src="./docs/images/members-mobile.png" width="32%" alt="Administrator review of affected jobs and schedules">
</p>

## Replace a personal token or retire an account

Open **用户权限** on a phone or computer. For the same person, select **换发令牌**, verify the account and type the exact user ID. The old token stops working immediately. The replacement retains grants, schedules, job history, documents and templates. Save it before closing the dialog or switching apps. If the response is lost, read the latest version and check the audit history before retrying.

For a departure, select **停用** to review the work involved. Confirmation permanently retires the ID, cancels queued jobs and pending operations, stops future workflow steps and archives plans. Tasks already in progress can still finish. Arrange a handover of shared material first. Only the primary administrator can manage a personal administrator account. See the [handover guide](docs/operations.md#换发个人令牌与停用账号).

## Operations

A locally authorized Worker can inspect agents and skills, control the Gateway, change permitted models, maintain the main config and upgrade to an approved version. Operations drain ongoing tasks before starting. An unknown outcome requires review. Desktop tasks marked exclusive run one at a time per Mac. RustDesk connections require separate client authorization.

<img src="./docs/images/device.png" width="100%" alt="Device overview in the simulated ClawPool environment">

- [Worker guide](docs/worker-quickstart.md) · [Permissions and device controls](docs/worker-management.md) · [RustDesk OSS](docs/remote.md)
- [Roles and scheduling](docs/operations.md) · [API](docs/api.md) · [Chat, Paperclip and workflows](docs/business.md)
- [Monitoring and model gateway](observability/README.md) · [Queues](connectors/README.md) · [Backups and recovery](docs/recovery.md)

### Find out why a task is waiting

Administrators and operators can open **排队诊断** on desktop or under **更多** on a phone. Filter the whole queue by source, application, role, pinned Mac, skill or desktop requirement. Open **查看诊断** to see the Macs within the task's original scope. Expand a Mac to check each matching agent. Agents share the Mac's concurrency limit, and a job that needs exclusive desktop access can wait even when other slots are free.

In the [local demo](http://127.0.0.1:4311/#queue), let the sample jobs finish, refresh and select **体验排队诊断**. Submit the draft manually and check why all three simulated Macs lack the required tag. Cancel the example from **任务详情**. In a live queue, use **重新检查** before acting. A snapshot reserves no capacity.

[Desktop view](docs/images/queue.png) · [Mobile view](docs/images/queue-mobile.png) · [Queue API](docs/api.md#全队列诊断) · [Rollout checks](docs/acceptance.md#验证排队诊断)

### Track maintenance across a group of Macs

In the [local demo](http://127.0.0.1:4311/#commands) open **发起运维**, choose two simulated Macs and confirm **刷新设备信息**. Select **查看本批次** to check both results. Each device has a separate operation ID. Operators and administrators can search the full history, including records outside the 500 most recent operations. A single Mac's history links to its full batch.

If your phone lost the response, sign in with the same account and use **查回执** with the original request ID. Confirm the current result for each device before taking further action. Pending approvals and uncertain results require individual decisions. A stale confirmation cannot revoke a request that someone else has just approved.

[Desktop view](docs/images/operations.png) · [Mobile view](docs/images/operations-mobile.png) · [Operations API](docs/api.md#运维批次与处理记录) · [Rollout checks](docs/acceptance.md#验证运维批次)

### Build a branching workflow

In the [workflow studio](docs/studio.md), drag an output onto empty space to add a branch, insert a node on an edge, or select a group to move or duplicate it. Use a text transformation to read a JSON field, trim whitespace or replace literal text. Search for agents by device or name and verify the full device/agent pair before saving. [Desktop](docs/images/studio-targets.png) · [Mobile](docs/images/studio-targets-mobile.png)

Drag a connection to route it around a card. Click the connection and drag either end to another node or port. Changing the source updates direct references in the destination template. If you change the destination, check the previous destination for unresolved references. Click a bend point to remove it, or use the plus menu to restore automatic routing for that connection. Undo and redo apply to these edits. Save a version to keep the routes when you reopen the graph.

### Design a step-by-step workflow

The standard workflow editor runs steps or parallel groups in sequence. Use [Workflow Studio](docs/studio.md#调整连线) for freeform branches and editable routes.

Select a device and agent together to pin a step. Automatic routing still accepts any eligible device with that agent ID. Existing workflows keep their routing policy.

Drag a card to reposition it. Drag a blue output onto a different card to make it the next step, or use the arrow buttons in the form. Click a connector’s plus sign to insert a step. Switching views keeps the current draft. The [Dify](https://github.com/langgenius/dify) canvas was a design reference. Use 2–12 steps. Parallel groups can share a start and join after all members succeed. You can delay the next group, require administrator approval or select a fallback instruction based on one earlier result.

![Parallel join and approval](docs/images/workflow-groups.png)

![Standard workflow editor on desktop](docs/images/flow-canvas.png)

### Pass results and files to another agent

Open **结果中心 → 查看结果 → 交给下一位** on one of your own successful manual jobs or workflow steps with a complete result. Select the next agent or role, write a new instruction and review the inputs before submitting. The selected result includes its text and any requested output file. ClawPool does not automatically transfer earlier instructions, input documents, workspaces or browser sessions.

In **新建任务 → 交接资料与产出文件**, add context, select up to six previous results and six library documents, or request one output file by name. Each handoff allows up to 128,000 characters including source labels and up to six attachments totaling 5 MiB. Drafts, templates and **编辑为新任务** do not carry these selections forward.

In a workflow, set **共享背景及资料** for common inputs. Use **交接与产出** on each step to choose earlier results or opt out of shared inputs. For example, one Mac produces `summary.xlsx`, another checks the figures, and a third takes both results to prepare a brief. See the [three-step example](docs/business.md#让不同步骤收到不同资料).

Receiving attachments or delivering a file requires an updated Worker with attachment support. The demo handles text only. A requested file must be at most 1 MiB and accompany a complete text response. Only the author can download or remove it. Removal keeps the text, prevents reuse of that result and stops queued tasks that depend on the file. Tasks already claimed can finish. See the [handoff guide and limits](docs/business.md#跨设备交接结果与资料).

### Follow a workflow across Macs

Open [the local workflow demo](http://127.0.0.1:4311/#workflows) and select **体验示例**. Check the routing of both steps, then confirm **启动工作流**. The `brief` role on `mini-03` passes a simulated summary to `writer` on `mini-02`. The draft and individual routing previews do not start any work.

On desktop or mobile, administrators and operators can search all workflows by name, initiator, workflow ID or any step's task ID. **步骤轨迹** shows the requested target, actual Mac and agent for each step. A task detail links back to its parent workflow. If a submission response gets lost, use the original account and request ID to check the receipt. Review the current step before cancelling. Work already running can still finish.

[Desktop view](docs/images/flows.png) · [Mobile view](docs/images/flows-mobile.png) · [Workflow API](docs/api.md#多步工作流) · [Rollout checks](docs/acceptance.md#验证多步工作流)

### Find agents and check role coverage

Open the [demo directory](http://127.0.0.1:4311/#agents) or select **智能体目录** from the mobile menu. Administrators and operators can filter by department, pool, device, role, available skill or desktop requirement. The **岗位** tab highlights roles that depend on a single eligible Mac. Busy Macs count toward coverage. The free slot total accounts for machine limits, work outside the filter and shared desktops.

Choose **查看成员** on `brief` in the idle demo. Four agents share three Macs. The directory shows four free positions for ordinary work and three for exclusive desktop tasks. Select **派单** to review a draft pinned to the exact Mac and agent, with the chosen skill and desktop setting. Only administrators can edit concurrency and role bindings. Use [dispatch preview](docs/dispatch.md#派单预检) to check application or employee permissions separately.

[Desktop view](docs/images/directory.png) · [Mobile view](docs/images/directory-mobile.png) · [Directory API](docs/api.md#智能体目录) · [Rollout checks](docs/acceptance.md#验证智能体目录)

### Per-Mac agent routing and recovery

Use the agent panel to pause individual agents, set concurrent limits, assign roles, and manage each workspace's skill list. Pin a task to one Mac and choose a role to share work between compatible local agents. Each workflow step supports the same routing options. Usage follows the agent that actually ran the task.

<img src="./docs/images/agents.png" width="100%" alt="Simulated agent-level routing and limits">

[Power operations](docs/power.md) require explicit local authorization. [NanoMDM with Apple LOM](docs/lom.md) or a preconfigured Home Assistant outlet can provide a separate start path on supported hardware. [Bitwarden and SSH](docs/start-and-unlock.md) support administrator-assisted recovery. ClawPool stores item references only. FileVault still requires authorized authentication, and a per-user Worker needs a logged-in user session.

### Fleet-wide agent policies

Save a [blueprint](docs/blueprints.md) from a working agent, compare differences and apply routing roles and concurrency to up to 50 existing agents per batch. Required skills are checked against each agent's own verified inventory. Pauses, workspaces, credentials and installed tools remain untouched. Only administrators can commit changes. Operators can inspect differences and recent rollouts. A conflicting edit invalidates the preview and protects the newer settings.

<img src="./docs/images/blueprints.png" width="100%" alt="Simulated cross-Mac agent policy comparison">

### Prepare Macs for maintenance

On a phone or desktop, open **节点管理**, select up to 50 Macs and tap **维护检查**. The controller evaluates the entire batch together. Check pinned work, queued requests, pending approvals and active schedules. Each estimate considers one task at a time. Several tasks can share the same potential replacement.

Tap **暂停并跟踪** after reviewing the selection. Existing tasks keep running. A Mac clears the check after a fresh heartbeat confirms no running work or outstanding deliveries, and the controller has no conflicting operations or unresolved outcomes. An offline Mac cannot pass. The check covers only ClawPool work. It never restarts a Mac or resumes intake automatically.

![Maintenance on three simulated Macs](docs/images/maintenance.png)

[Phone view](docs/images/maintenance-mobile.png) · [Operator guide](docs/operations.md#维护检查) · [Management API](docs/api.md#维护检查)

### Check routing before dispatch

In **新建任务**, select an agent or role and tap **派单预检**. No prompt is required. The controller checks live capacity, agent-specific skills, device policies, role assignments and desktop locks. Expand a Mac to see eligible agents and suggestions for resolving blockers. The results are a snapshot. The check creates no jobs, calls no models and reserves no slots.

Administrators can also check an employee's current department and permissions, the Mac selection in an application draft or the scope, quotas and approval policy of an existing capability. Operators can preview manual assignments. External callers retain the limited capability catalog.

![Routing preview on a synthetic fleet](docs/images/preflight.png)

[Try a preflight](docs/dispatch.md#派单预检) · [Management API](docs/api.md#派单预检)

### Dispatching jobs from a phone or desktop

Save a private instruction template, then select an authorized agent and review the inputs for each submission. A lost reply triggers a read-only receipt lookup. In the original tab, a user can explicitly resend the same request with the same key if the first one cannot be found. Reloading keeps the request ID only, so a reload supports lookup but disables resending.

Employees can search their full job history by ID, agent or the first 320 characters of the instruction. Operators and administrators can also search routing and application metadata. Batch pause and resume apply to up to 50 Macs in one transaction and leave running jobs untouched. See the [dispatch guide](docs/dispatch.md).

### Compare workloads across Macs and agents

Open **节点管理 → 负载分析** on mobile or desktop as an administrator or operator. Compare the previous 24 hours, 7 days or 30 days. Select **无执行** for roster members without recorded work, then check connectivity and dispatch rules before changing capacity. Choose **查看成员** to compare agents on one Mac. Overlapping runs count once toward busy time. Cumulative duration counts each run separately. The percentage uses the full time window, including any downtime. [Read the metrics](./docs/operations.md#负载分析)

**排队诊断 → 查看诊断** shows who holds the desktop and links to their running attempts. From a monthly usage entry choose **本次轨迹** to inspect that exact attempt, then close it to return to your page.

### Monthly usage and model rates

On a phone open **更多 → 用量统计 → 用量月报**. Operators and administrators can group by department, Mac, agent, model, task source, application or capability and compare unpriced results with missing reports. Only administrators can export the matching groups or change model rates. The [monthly report](docs/ledger.md) uses the department and rates at claim time and counts reports in the month they arrive. Historical claims without a snapshot have no monthly price estimate. The cumulative report continues to use current rates. Check estimates against provider invoices.

### Monthly department budgets

Open **更多 → 用量统计 → 部门预算** on a phone or **用量统计 → 部门预算** on a desktop. Administrators set monthly USD or token limits, or both, and choose a warning percentage. The previous month's values can be copied into a draft. Each Shanghai calendar month has its own settings. The overview links operators to a department, then to the agents, Macs and models in its usage report. Missing prices and reports stay visible alongside threshold warnings. Alerts never block dispatch.

![Department budget example with synthetic usage](docs/images/budgets.png)

[How to set a budget](docs/ledger.md#设置部门月预算) · [Budget API](docs/api.md#部门月预算) · [Upgrade notes](CHANGELOG.md)

### Scheduled dispatch

Open **任务队列 → 定时派单** on a phone or desktop. Pick an agent or a role, set a named time zone, choose weekdays and set a limit of 1 to 90 runs. Review the next dates and confirm before enabling a plan. The controller runs it even when the browser is closed. Use `{{date}}` for the scheduled date. Plans are never created automatically during an upgrade.

Scheduled jobs use the owner's authority and do not retry. A missed window of at least 10 minutes counts as skipped. Jobs still waiting after 30 minutes are cancelled. A failure or uncertain result holds future runs for review. Administrators can pause other users' plans. Only the creator can resume or archive a plan. Recovery archives reusable plans. See the [schedule guide](docs/schedules.md).

### On-call operations

The overview highlights unresolved work, tasks waiting longer than five minutes, pending approvals, backup issues and expiring app tokens. Open a queued job to compare eligible Macs and check agent capacity, skills and desktop contention. Administrators can search and export the current page of audit metadata in JSON. The [Prometheus and Grafana guide](observability/README.md) includes 32 alert rules and 40 dashboard panels.

The [device tracking guide](docs/tracking.md) covers jobs outside the recent activity list, previous attempts on other Macs, and requeues after an uncertain result. An interrupted CLI run normally requires review. Only explicitly replayable work with remaining attempts and valid permissions can be requeued automatically after an inconclusive result. Worker reports are deduplicated at the controller. A successful later attempt cannot prove that earlier business operations had no effect.

The console checks the current attempt before retrying or cancelling. Jobs owned by disabled users, closed workflow steps and historical jobs quarantined during recovery cannot be replayed directly. Check the original business outcome before starting a new task.

### Check each Mac and agent before rollout

Open **节点管理 → 投产检查** on mobile or desktop. The read-only report includes registered Macs that have never sent a heartbeat, compares Worker versions with the controller, checks delivery queues and lists missing agent evidence first. The browser can export a JSON report with device and agent aliases. Administrators can withdraw a stalled enrollment before the first heartbeat if the original registration cannot be completed.

Sending a trial requires separate confirmation. Select up to ten authorized Mac and agent pairs, verify their permissions and allow for model charges. Each task requests a single `CLAWPOOL_OK` response. The controller rejects stale selections and cancels trials still waiting after ten minutes. If a response is lost, check the original batch in **我的试单**. Enable **仅查标准试单** or the CLI's `--require-trials` to check the latest matching trials. Demo mode always fails production acceptance. See the [acceptance guide](docs/acceptance.md).

### Result delivery across restarts

Upgrade the controller first. Starting with rc.8, the Worker CLI stores unconfirmed results in an encrypted local queue by default. On restart it waits for an authenticated heartbeat before sending saved results. An active lease allows normal completion. A late report can add evidence and usage to the original attempt without changing its outcome, later attempts, or human decisions. Operators can review metadata on mobile or desktop. Each administrator read of the raw late report is audited.

Keep `ops/worker-results.key` and `data/worker-results` together on the original Mac. Each Worker identity has a limit of 256 entries. The next queue access removes entries aged 24 hours or more. Changing the controller origin, token or node ID selects a separate queue. Drain it before changing settings. For memory-only operation set `WORKER_OUTBOX=0`. The optional `--require-outbox` acceptance check requires reporting and healthy, empty queues on all selected nodes. See the [delivery guide](docs/delivery.md) for recovery and retention of controller-side reports.

## Verification

Run `node qa/doc-images.mjs` to check the current screenshot index. After release, add `--tags` in a clone with release tags to compare the current screenshots with the published files and check each historical image path in its original Git tree.

Run `npm test` from the repository root to exclude third-party checkouts. Use `npm ci --ignore-scripts` and `npm test` inside `connectors`. For the browser suite, install the locked dependencies in `qa` and run `npm run smoke` with Chrome available. To include mobile navigation, enrollment, batch history, scheduled dispatch, employee access, token rotation, dispatch preflight, application grant changes, approval decisions and recovery, maintenance checks, monthly reports, department budgets and rate editing in WebKit, install the matching Playwright WebKit browser under the project directory and run `CLAWPOOL_TEST_WEBKIT=1 npm run verify` with `PLAYWRIGHT_BROWSERS_PATH` pointing to it.

After installing the locked test dependencies, run `npm run verify` for local checks or `npm run verify -- --release` to build and exercise the three archives from a clean revision. These checks use simulated devices.

This release candidate uses a single SQLite controller. Store snapshot keys and encrypted copies separately. Failover between execution nodes can restart expressly replayable work. Controller recovery is manual. Use the [acceptance checks](docs/acceptance.md) on the target network before sending live workloads.

## Copyright and licensing

Copyright © 2026 ClawPool contributors.

Original ClawPool code is licensed under the [Apache License, Version 2.0](LICENSE). Use, modification, commercial use and redistribution are permitted under its terms. When redistributing, include the license, retain applicable copyright and attribution notices including the [NOTICE](NOTICE) file, and mark changed files prominently. See the license for the patent grant, trademark limitations and warranty disclaimer.

Third-party components retain their respective terms. The browser uses Chen, Yi-Cyuan’s [js-sha256](https://github.com/emn178/js-sha256) 0.11.1 under the MIT license for incremental file checks. [The QR code module](web/qrcode.js) adapts Project Nayuki’s QR Code generator v1.8.0 under the MIT license and preserves the original notice. See [third-party notices](THIRD_PARTY_NOTICES.md) for attribution and links to the licenses at the [pinned commits](upstream/sources.lock.json). Redis 7.4.12 uses RSALv2 or SSPLv1. Grafana and RustDesk include AGPL code. Some LiteLLM and Bitwarden directories have separate licenses. Check the terms for the exact build you deploy, modify or redistribute.

## Acknowledgments

Thank you to the maintainers and contributors of OpenClaw, Paperclip, BullMQ, ioredis, Redis, Temporal, LiteLLM, PostgreSQL, Prometheus, Grafana, Caddy, RustDesk, NanoMDM, Home Assistant, Bitwarden and ntfy. We also thank Project Nayuki for local QR generation, Microsoft Playwright for browser testing, and [Tencent WeKnora](https://github.com/Tencent/WeKnora) for the README layout reference. The [attribution table](THIRD_PARTY_NOTICES.md) distinguishes bundled code, optional integrations, tools and design references.

[Release and verification guide](docs/releases.md)

See the [functional acceptance checklist](docs/acceptance.md#平台功能核对) for all sixteen modules, prerequisites and validation boundaries.

## Release notes

[v1.0.0-rc.117](CHANGELOG.md#v100-rc117) adds [optional preauthorization](docs/worker-updates.md#一次委托与批量预置) for a fixed management profile on verified upgrades. Organizations can provision it through their existing device management service. Mac Workers limit parallel CLI probes and distinguish timeouts from missing agents. [Delegation screen](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.117/docs/images/upgrade-delegation.png)

[v1.0.0-rc.116](CHANGELOG.md#v100-rc116) adds late activation checks, explicit retries, signed runtime repair and a local permission review after upgrade. [OpenClaw batches](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.116/docs/images/openclaw-batch.png) group devices by target version, with up to 50 per batch. New enrollments default to hourly address refresh.

[v1.0.0-rc.115](CHANGELOG.md#v100-rc115) lets administrators select the machine and storage location in the left pane, browse the read-only startup disk root and show ordinary dotfiles separately on each side. Update both Workers after the controller. Existing access settings are preserved.

[v1.0.0-rc.114](CHANGELOG.md#v100-rc114) opens file transfers from a device’s detail page. The Worker panel now separates local setup, files and networking, and administration. Managed Macs report disk inventory by default. Reading or adding files needs one device-level setting.

[v1.0.0-rc.113](CHANGELOG.md#v100-rc113) adds resumable transfers with 4 MiB chunks and SHA-256 checks. Upgrade participating Workers after the controller. Administrators can configure file types, sizes, parallelism and rate limits.

[v1.0.0-rc.112](CHANGELOG.md#v100-rc112) supports selecting files and folders together, copying directory trees in both directions and sending a local folder directly from the browser. Existing folders are skipped. Upgrade the controller first, then the Workers.

[v1.0.0-rc.111](CHANGELOG.md#v100-rc111) adds recursive folder search, two-pane transfers in the controller and optional scheduled address updates via Apple Maps. Upgrade the controller first and then each Worker.

[v1.0.0-rc.110](CHANGELOG.md#v100-rc110) fixes concurrent backup rotation, false task completion, stale folder confirmations and remote desktop launch. Refresh the console after upgrading the controller. Update each Worker to apply the OpenClaw result checks. See the [release gallery](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.110/docs/screenshots.md).

[v1.0.0-rc.109](CHANGELOG.md#v100-rc109) corrects shared desktop and browser capacity estimates, workflow approval completion, retry alerts and schedule recovery. Backup verification now covers all pages. Studio warns before leaving an unsaved edit. [Review](docs/usability-review.md) · [Release gallery](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.109/docs/screenshots.md)

[v1.0.0-rc.108](CHANGELOG.md#v100-rc108) adds queue settings for agents and browsers, system instructions, retrieval and loop limits, ordered merges, time units, resource refresh and a read-only configuration check. [All 15 node types](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.108/docs/images/studio-settings.png) · [Release gallery](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.108/docs/screenshots.md)

[v1.0.0-rc.107](CHANGELOG.md#v100-rc107) fixes accidental deletion of a previously selected node when disconnecting a wire. All disconnect actions preserve the nodes and their settings. The editors now explain when to use ordered steps or a branching graph. [Release gallery](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.107/docs/screenshots.md)

[v1.0.0-rc.106](CHANGELOG.md#v100-rc106) lets you reshape connections and reconnect either end in Workflow Studio. Save a version to keep manual routes. The standard editor still runs steps or parallel groups in sequence. [Release](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.106) · [Gallery](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.106/docs/screenshots.md)

[v1.0.0-rc.105](CHANGELOG.md#v100-rc105) adds device-specific agent selection to both workflow editors, freeform connections, multi-select, undo and redo, automatic layout and text transformations. [Release gallery](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.105/docs/screenshots.md)

[v1.0.0-rc.104](CHANGELOG.md#v100-rc104) keeps the same navigation on the management overview and its subpages, fixes stale content on return visits, and consolidates shortcuts and refresh controls across desktop and mobile. [Navigation review](docs/usability-review.md) · [Release](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.104) · [Gallery](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.104/docs/screenshots.md)

[v1.0.0-rc.103](CHANGELOG.md#v100-rc103) prevents duplicate workflow runs after lost responses, rechecks device reports after reconnect, streamlines team and project navigation and aligns common controls across screen sizes. [Release](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.103) · [Gallery](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.103/docs/screenshots.md)

[v1.0.0-rc.102](CHANGELOG.md#v100-rc102) fixes duplicate handoffs after lost replies, protects drafts and recipients during chat transitions, restores operation history on reconnect and aligns mobile shortcuts and controls. [Usability review in Chinese](docs/usability-review.md) · [Release](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.102) · [Gallery](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.102/docs/screenshots.md)

[v1.0.0-rc.101](CHANGELOG.md#v100-rc101) checks the matching Worker tag when release listings lag, recognizes the current Caddy ingress, adds personal outage reviews and aligns empty project columns. [Release](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.101) · [Screenshots](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.101/docs/screenshots.md)

[v1.0.0-rc.100](CHANGELOG.md#v100-rc100) adds [group chats](docs/conversations.md#智能体群聊) and a [project board](docs/teams.md#项目管理) to the desktop and mobile menus. [Release](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.100) · [Screenshots](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.100/docs/screenshots.md)

[v1.0.0-rc.99](CHANGELOG.md#v100-rc99) adds profile handoffs, scoped model comparisons and after-hours application queuing. [Release](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.99) · [Screenshots](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.99/docs/screenshots.md)

[v1.0.0-rc.98](CHANGELOG.md#v100-rc98) introduces the internal marketplace, eight starter forms, versioned publishing and employee submissions. [Release](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.98) · [Screenshots](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.98/docs/screenshots.md)

[v1.0.0-rc.97](CHANGELOG.md#v100-rc97) adds usage, costs, staff performance, interactive trends and audited CSV exports. [Release](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.97) · [Screenshots](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.97/docs/screenshots.md)

[v1.0.0-rc.96](CHANGELOG.md#v100-rc96) adds a personal inbox, reminders, approval links and opt-in mobile notifications. [Release](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.96) · [Screenshots](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.96/docs/screenshots.md)

[v1.0.0-rc.95](CHANGELOG.md#v100-rc95) adds time, condition and event triggers for personal alerts and versioned workflows. [Release](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.95) · [Screenshots](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.95/docs/screenshots.md)

[v1.0.0-rc.94](CHANGELOG.md#v100-rc94) adds an employee workspace with six starter prompts, personal shortcuts, target checks and task activity. [Release](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.94) · [Screenshots](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.94/docs/screenshots.md)

[v1.0.0-rc.93](CHANGELOG.md#v100-rc93) adds versioned instruction skills, review, preflight checks and targeted deployment. Worker permission is off by default. [Release](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.93) · [Screenshots](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.93/docs/screenshots.md)

[v1.0.0-rc.92](CHANGELOG.md#v100-rc92) adds API Management and versioned business forms. Application integrations received static review and sample screenshots only. [Release](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.92) · [Screenshots](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.92/docs/screenshots.md)

[v1.0.0-rc.91](CHANGELOG.md#v100-rc91) adds batch inventory reads and individually confirmed changes for Mac and OpenClaw. All new permissions start disabled. [Release](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.91) · [Gallery](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.91/docs/screenshots.md)

[v1.0.0-rc.90](CHANGELOG.md#v100-rc90) adds Workflow Studio, per-node execution, approval checkpoints, pinned subflows, a template catalog and immutable version history.

[v1.0.0-rc.89](CHANGELOG.md#v100-rc89) adds scoped knowledge bases, document parsing, local OCR, folder sync, source citations and permission checks at dispatch time.

[v1.0.0-rc.88](CHANGELOG.md#v100-rc88) adds unified chat, project teams, staff profiles, model routing and shared files. The on-call assistant supports streaming, reports and batch previews. Upgrade Workers for native chat sessions and opt-in directory sharing.

[v1.0.0-rc.87](CHANGELOG.md#v100-rc87) uses available capacity to set quota ranges, converts storage units, aligns action groups and improves cleanup of interrupted Worker upgrades.

[v1.0.0-rc.86](CHANGELOG.md#v100-rc86) estimates available disk space after pending reservations, supports drafting runtime templates from device reports and aligns user and node controls on mobile.

[v1.0.0-rc.85](CHANGELOG.md#v100-rc85) restores mobile management routes for device settings, backup, updates and workflows. Run `npm run verify:deployment -- --github` from the release checkout to compare controller files, GitHub revisions and release assets.

[v1.0.0-rc.84](CHANGELOG.md#v100-rc84) adds six duty presets, a [model connection editor](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.84/docs/images/oncall-model.png), credential rotation, verified fallback and a mobile management route.

[v1.0.0-rc.83](CHANGELOG.md#v100-rc83) adds [condition-based follow-up](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.83/docs/images/oncall.png) for online, ready, idle and empty outbox states. Two fresh readings are required before the assistant reports success.

[v1.0.0-rc.82](CHANGELOG.md#v100-rc82) adds [controller failover](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.82/docs/images/availability.png), PostgreSQL storage, planned handoffs, offline import and an encrypted pre-upgrade check.

[v1.0.0-rc.81](CHANGELOG.md#v100-rc81) adds the [on-call assistant](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.81/docs/images/oncall.png) with device permissions, background monitoring, confirmed operations and optional analysis by a dedicated OpenClaw instance.

[v1.0.0-rc.80](CHANGELOG.md#v100-rc80) adds [parallel steps](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.80/docs/images/workflow-groups.png), ordered joins, timed waits, review gates, conditional prompts, and isolated branch recovery. See the [on-call agent comparison](docs/operations-agent.md).

[v1.0.0-rc.79](CHANGELOG.md#v100-rc79) adds [OpenClaw management](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.79/docs/images/openclaw-center.png), versioned runtime templates and supervised migration of model references, existing skill selections and routing. Workspace files, credentials and sessions stay on the source.

[v1.0.0-rc.78](CHANGELOG.md#v100-rc78) adds [adaptive concurrency](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.78/docs/images/elastic.png) with per-device thresholds, browser limits, desktop locks and estimated spare capacity. The policy is opt-in.

[v1.0.0-rc.77](CHANGELOG.md#v100-rc77) adds [recovery drills](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.77/docs/images/recovery-drill.png) and verified encrypted copies on a separately mounted filesystem. [Standby preparation](docs/recovery.md#恢复演练与异机副本) requires manual fencing and traffic cutover.

[v1.0.0-rc.76](CHANGELOG.md#v100-rc76) adds [staged Worker and OpenClaw updates](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.76/docs/images/rollouts.png) with a single pilot, observation windows and stop conditions. The [Docker host utility](docs/operations.md#调度端升级和镜像回退) verifies an encrypted backup before switching images. Other software versions are inventory only.

[v1.0.0-rc.75](CHANGELOG.md#v100-rc75) adds business references, manual reconciliation, checkpoint recovery and an intake hold after SQLite reports full storage.

[v1.0.0-rc.74](CHANGELOG.md#v100-rc74) adds opt-in device protection, bounded Gateway recovery and per-device diagnostic records. Existing devices stay opted out.

[v1.0.0-rc.73](CHANGELOG.md#v100-rc73) adds fleet diagnostics, configuration change history and per-field checks for target, saved and observed values. Restoring a runtime setting requires a new, authorized change.

[v1.0.0-rc.72](CHANGELOG.md#v100-rc72) shows the installed version, latest version, upgrade policy and status. Pinned versions are under Advanced settings. Enrolled Workers reload the list on each heartbeat and recheck permissions before upgrading.

[v1.0.0-rc.71](CHANGELOG.md#v100-rc71) clarifies device IP labels, supports on-demand address lookup via Apple Maps and explains upgrade eligibility for each Mac.

[v1.0.0-rc.70](CHANGELOG.md#v100-rc70) adds native macOS location, one primary device IP, signed panel synchronization for compatible installations and batch upgrades for delegated OpenClaw stable releases.

[v1.0.0-rc.69](CHANGELOG.md#v100-rc69) adds admin-only IP observations, an editable installation site and optional browser location sharing. Update both the Worker and its local panel to use all three.

[v1.0.0-rc.68](CHANGELOG.md#v100-rc68) keeps [Worker certificate history](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.68/docs/images/certificate-monitor.png) visible during compatible collector and controller upgrades. The dashboard distinguishes missing or invalid reports from renewal failures. Workflow handoffs now flag unassigned shared material and account for pending attachments.

Administrators can [pause new submissions](docs/apps.md#暂停与恢复新单), retain access to existing receipts and [record the platform, environment and owner](https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.68/docs/images/app-settings.png). This release used static review and sample screenshots for app integrations. End-to-end integration checks are still pending.

[v1.0.0-rc.67](CHANGELOG.md#v100-rc67) adds per-device delegation for agent creation, roster and concurrency grants, configured models, installed skills and stable OpenClaw updates. All six scopes default to off. See the [Worker management guide](docs/worker-management.md).

[v1.0.0-rc.66](CHANGELOG.md#v100-rc66) lets administrators accept selected changes to reported agents, tags and local concurrency for one device or restore the original expectations. The original receipt and dispatch permissions stay intact. See the [standalone Worker migration guide](docs/worker-updates.md).

The [v1.0.0-rc.65 changes](CHANGELOG.md#v100-rc65) include device configuration, scoped key rotation, batch model settings and temporary idle sleep prevention. See the [release history](https://github.com/HappyStupidChild/clawpool/releases) for published builds.
