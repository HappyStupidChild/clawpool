<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/hero-dark.svg">
    <img src="./docs/images/hero-light.svg" alt="ClawPool · Manage OpenClaw across a fleet of Mac minis" width="100%">
  </picture>
</p>

<p align="center"><a href="./README.md">简体中文</a> · <b>English</b></p>
<p align="center"><a href="#overview">Overview</a> · <a href="#quick-start">Quick start</a> · <a href="#operations">Operations</a> · <a href="#verification">Verification</a></p>

## Overview

ClawPool schedules OpenClaw tasks across a fleet of Macs. Each Mac runs one Worker and can offer several agents. Workers pull tasks over HTTPS. The dashboard distinguishes an online Worker from a healthy OpenClaw Gateway with authorized agents.

<img src="./docs/images/overview.png" width="100%" alt="ClawPool console with simulated devices and workload">

## Quick start

Use Node.js 24.2 or newer. Run `node demo.mjs` and open [the demo](http://127.0.0.1:4311). All three demo workers are simulated, the database is in memory, and no model is called. Keep this unauthenticated preview on loopback.

For real devices, run one controller. [Download the release](https://github.com/HappyStupidChild/clawpool/releases/tag/v1.0.0-rc.8) and follow the Chinese guides for [LAN](docs/lan.md), [VPN or public HTTPS](docs/network.md) or [mixed ingress](docs/mixed.md). Open [the local dashboard](http://127.0.0.1:4310) with the ADMIN_TOKEN from the controller's private `ops/server.env`. Give each Mac its own 30-minute enrollment code and the clean Worker archive. If using an internal CA, distribute only the verified public root certificate.

## Mobile and external applications

The [mobile console](docs/access.md) runs in a browser. After LAN initialization, use `配置远程入口.command` on the controller, select an endpoint, save, drain active jobs and restart `启动局域网控制台.command`. Keep management on a trusted private network or VPN, verify the certificate and sign in with an individual credential.

| Default port | Audience | Purpose |
| --- | --- | --- |
| 9445 | Authorized operators | Responsive dashboard, jobs, devices and role-based approvals |
| 9444 | Other agent platforms | Scoped MCP at `/mcp`, OpenAPI schema at `/api/v1/openapi.json` |
| 9443 | Each Mac running a Worker | Enrollment, heartbeats, assignments and results |

The first two listeners are opt-in. An administrator publishes a capability for selected Macs and agents, adds approval and usage limits, and issues one application token per caller. Keep that credential in the calling service. Use [the first job walkthrough](docs/apps.md), [MCP and CLI instructions](docs/mcp.md) or [OpenClaw, Dify, n8n, Coze and Python examples](docs/platforms.md). Agents process free-form input, so enforce actual tool and data permissions in the execution environment.

## Operations

A locally authorized Worker can inspect agents and skills, control the Gateway, change permitted models, maintain the main config and upgrade to an approved version. Operations drain ongoing tasks before starting. An unknown outcome requires review. Desktop tasks marked exclusive run one at a time per Mac. RustDesk connections require separate client authorization.

<img src="./docs/images/device.png" width="100%" alt="Device overview in the simulated ClawPool environment">

- [Worker guide](docs/worker-quickstart.md) · [Permissions and device controls](docs/worker-management.md) · [RustDesk OSS](docs/remote.md)
- [Roles and scheduling](docs/operations.md) · [API](docs/api.md) · [Chat, Paperclip and workflows](docs/business.md)
- [Monitoring and model gateway](observability/README.md) · [Queues](connectors/README.md) · [Backups and recovery](docs/recovery.md)

### Per-Mac agent routing and recovery

Use the agent panel to pause individual agents, set concurrent limits, assign roles, and manage each workspace's skill list. Pin a task to one Mac and choose a role to share work between compatible local agents. Each workflow step supports the same routing options. Usage follows the agent that actually ran the task.

<img src="./docs/images/agents.png" width="100%" alt="Simulated agent-level routing and limits">

[Power operations](docs/power.md) require explicit local authorization. [NanoMDM with Apple LOM](docs/lom.md) or a preconfigured Home Assistant outlet can provide a separate start path on supported hardware. [Bitwarden and SSH](docs/start-and-unlock.md) support administrator-assisted recovery. ClawPool stores item references only. FileVault still requires authorized authentication, and a per-user Worker needs a logged-in user session.

### Fleet-wide agent policies

Save a [blueprint](docs/blueprints.md) from a working agent, compare differences and apply routing roles and concurrency to up to 50 existing agents per batch. Required skills are checked against each agent's own verified inventory. Pauses, workspaces, credentials and installed tools remain untouched. Only administrators can commit changes. Operators can inspect differences and recent rollouts. A conflicting edit invalidates the preview and protects the newer settings.

<img src="./docs/images/blueprints.png" width="100%" alt="Simulated cross-Mac agent policy comparison">

### Dispatching jobs from a phone or desktop

Save a private instruction template, then select an authorized agent and review the inputs for each submission. A lost reply triggers a read-only receipt lookup. In the original tab, a user can explicitly resend the same request with the same key if the first one cannot be found. Reloading keeps the request ID only, so a reload supports lookup but disables resending.

Employees can search their full job history by ID, agent or the first 320 characters of the instruction. Operators and administrators can also search routing and application metadata. Batch pause and resume apply to up to 50 Macs in one transaction and leave running jobs untouched. See the [dispatch guide](docs/dispatch.md).

### On-call operations

The overview highlights unresolved work, tasks waiting longer than five minutes, pending approvals, backup issues and expiring app tokens. Open a queued job to compare eligible Macs and check agent capacity, skills and desktop contention. Administrators can search and export the current page of audit metadata in JSON. The [Prometheus and Grafana guide](observability/README.md) includes 19 alert rules and 31 dashboard panels.

The [device tracking guide](docs/tracking.md) covers jobs outside the recent activity list, previous attempts on other Macs, and requeues after an uncertain result. An interrupted CLI run normally requires review. Only explicitly replayable work with remaining attempts and valid permissions can be requeued automatically after an inconclusive result. Worker reports are deduplicated at the controller. A successful later attempt cannot prove that earlier business operations had no effect.

The console checks the current attempt before retrying or cancelling. Jobs owned by disabled users, closed workflow steps and historical jobs quarantined during recovery cannot be replayed directly. Check the original business outcome before starting a new task.

### Result delivery across restarts

Upgrade the controller first. Starting with rc.8, the Worker CLI stores unconfirmed results in an encrypted local queue by default. On restart it waits for an authenticated heartbeat before sending saved results. An active lease allows normal completion. A late report can add evidence and usage to the original attempt without changing its outcome, later attempts, or human decisions. Operators can review metadata on mobile or desktop. Each administrator read of the raw late report is audited.

Keep `ops/worker-results.key` and `data/worker-results` together on the original Mac. Each Worker identity has a limit of 256 entries. The next queue access removes entries aged 24 hours or more. Changing the controller origin, token or node ID selects a separate queue. Drain it before changing settings. For memory-only operation set `WORKER_OUTBOX=0`. The optional `--require-outbox` acceptance check requires reporting and healthy, empty queues on all selected nodes. See the [delivery guide](docs/delivery.md) for recovery and retention of controller-side reports.

## Verification

Run `node --test` from the repository root. Use `npm ci --ignore-scripts` and `npm test` inside `connectors`. For the browser suite, install the locked dependencies in `qa` and run `npm run smoke` with Chrome available.

After installing the locked test dependencies, run `npm run verify` for local checks or `npm run verify -- --release` to build and exercise the three archives from a clean revision. These checks use simulated devices.

This release candidate uses a single SQLite controller. Store snapshot keys and encrypted copies separately. Failover between execution nodes can restart expressly replayable work. Controller recovery is manual. Use the [acceptance checks](docs/acceptance.md) on the target network before sending live workloads.
