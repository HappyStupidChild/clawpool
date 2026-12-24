# 源码、npm 与 Docker 三种使用方式

### 如何选择调度端部署方式

| 方式 | 启动入口 | 适用场景 |
| --- | --- | --- |
| 源码或控制端 ZIP | 首次生成配置后运行 `npm start` | 需要直接调试和修改源码。ZIP 用户从包内的源码锁定清单按需补齐上游 |
| [私有 npm 包](npm-package.md) | 用随包 CLI 的 `setup` 解出独立运行目录，在该目录配置并运行 `npm start` | 内部或离线分发，接收方无需克隆 Git 仓库 |
| [Docker Compose](docker-stack.md) | 使用 `ops/compose.yaml` 或 `npm run docker:stack` 管理调度服务 | 需要容器化、持久卷或按需组合网关和监控 |

前两种使用相同的 Node.js 运行时。离线镜像是 Docker 的交付形式，主备属于拓扑选择，局域网、VPN、公网和混合入口属于网络选择。执行机独立安装 Worker，主机管理、自动体检及桌面操作依赖对应的宿主服务和授权。不要让两套调度端同时操作同一份运行目录。

### 上游组件的三种使用方式

从 ClawPool 根目录执行命令。三种方式可组合。企业里通常只部署一个控制端，各台 Mac 运行 Worker 和自己的一套 OpenClaw。源码放在开发机，队列连接器放在能访问控制端的主机，容器按需启动。已有 OpenClaw 的执行机不必另装一份。只管理现有集群时，也无需在每台 Mac 下载所有项目。

| 你要做的事 | 入口 | 影响 |
| --- | --- | --- |
| 修改 ClawPool | [GitHub 仓库](https://github.com/HappyStupidChild/clawpool) | 仓库内是调度器、界面、Worker 和连接器 |
| 修改或核对上游实现 | `npm run upstream -- fetch openclaw paperclip` | 只获取选定源码，不执行安装脚本 |
| 按版本安装官方包 | `npm run deps -- install connectors` | 用锁文件重建指定组件的 node_modules |
| 给其他机器发离线安装包 | [ClawPool 私有 npm 包](npm-package.md) | 包含本项目文件与依赖锁，第三方软件另行安装 |
| 独立部署和验证接口 | [Docker 分组指南](docker-stack.md) | 每次只启动指定服务组，部署前先准备配置 |

## 1. 拉取源码与二次开发

先取得 ClawPool。以下步骤在一台新开发机上执行，已克隆的项目直接进入根目录。

```sh
git clone https://github.com/HappyStupidChild/clawpool.git
cd clawpool
```

**在本机启动**　使用 `node ops/init.mjs http://127.0.0.1:4310` 首次生成 `ops/server.env`，然后运行 `npm start`，访问 <http://127.0.0.1:4310>。已有控制端时不要同时启动第二份。多机环境请先选好执行机能访问的 HTTPS 入口，详见[部署文档](../ops/README.md)。控制端使用[控制端模板](../ops/server.env.example)中的字段，执行机通过一次性接入码生成与[执行机模板](../ops/worker.env.example)相同类型的私有配置。

**选取上游源码**　GitHub 仓库通过 Git 子模块指向各项目的确切提交。普通 clone 和下载的 ZIP 可能只包含空目录。Git 用户可执行 `git submodule update --init --depth 1` 获取这 23 份源码，或采用下面的下载工具。安装 ClawPool 无需下载所有上游源码。

请使用 Git、Node.js 24.2+ 和 npm。首次下载需要连接 GitHub。完整检出约 4 GB，编译和安装依赖另需磁盘空间。

```sh
npm run upstream -- list
npm run upstream -- fetch --all
npm run upstream -- verify --all
```

按需下载可将 `--all` 换成一个或多个名称。每份代码位于 `upstream/src/<名称>`，有独立的 `.git` 和官方 `origin`。默认是锁定版本的浅检出，未递归获取子模块或 LFS 大文件。脚本在临时目录中核对标签和提交后才移动源码。网络中断后可重新运行同一命令。已有目录的来源、HEAD 或可见文件与锁不一致时会报错，保留本机修改。核对不包括被 Git 忽略的编译产物。

```sh
npm run upstream -- fetch openclaw
git -C upstream/src/openclaw switch -c local-development
```

创建分支后，按对应仓库的构建指南开发。请将对上游的改动提交到自己的分支并另行备份。ClawPool 管理子模块引用及[固定版本和提交号](../upstream/sources.lock.json)。上游目录里的未提交改动只存在于本机，开发分支需要单独管理。要让修改生效，必须构建修改版并显式替换对应的 CLI、包或镜像。开发时请用根目录的 `npm test`，避免无范围的测试发现命令运行第三方用例。

### 用刚拉取的 Redis 源码跑真实队列

以下是 macOS 上的可复现示例。需先安装命令行编译工具，准备 [Temporal CLI 1.11.0](../connectors/README.md)，确保 `temporal` 在 PATH 中。示例复制一份锁定源码用于编译，保留原目录。请先审查要执行的第三方构建脚本。

```sh
(
  set -eu
  npm run upstream -- fetch redis
  npm run deps -- install connectors
  mkdir -p .local/tmp
  build="$(mktemp -d "$PWD/.local/tmp/redis-build.XXXXXX")"
  export TMPDIR="$build" CLANG_MODULE_CACHE_PATH="$build/modules"
  git clone --no-local --depth 1 --branch 7.4.12 upstream/src/redis "$build/src"
  test "$(git -C "$build/src" rev-parse HEAD)" = "$(git -C upstream/src/redis rev-parse HEAD)"
  make -C "$build/src" -j3 redis-server
  REDIS_SERVER_BIN="$build/src/src/redis-server" npm --prefix connectors run verify:services
)
```

这会在回环地址临时启动真实的 Redis、Temporal 开发服务和 ClawPool HTTP 服务，验证 BullMQ、Temporal、去重、冲突和并发领取。测试程序代替 Mac 上报心跳及结果。完整说明见[连接器](../connectors/README.md)。业务环境中，不同权限的连接器请配置不同的 `CONNECTOR_QUEUE`。

## 检查仓库同步

在有 Git 历史的 ClawPool 源码根目录执行 `npm run verify:sources`，比对子模块的路径、上游 URL、锁定提交、公开配置模板及禁止进入版本库的文件路径。维护者在推送后执行 `npm run verify:sources -- --remote`，确认 `origin/main` 和本地 HEAD 一致。再用 `git status --short` 查看未提交的本地修改。只有已提交的文件能够通过 Git 同步。

真实 `.env`、模型凭据、内部证书、数据库、运行日志、本机测试目录和下载缓存不向公开仓库同步。备份和恢复步骤见[恢复指南](recovery.md)。子模块引用指向各自的上游仓库，GitHub 源码 ZIP 不能代替离线源码备份。

### 核对标准 Docker 调度端

在本机已完整检出子模块且工作区干净的 main 分支执行 `npm run verify:deployment`。命令通过本机 Docker 套接字检查 `clawpool-pool-1` 的健康状态、镜像提交和实际运行文件的 SHA-256。只读取构建清单中的代码、静态资源及随包文件，不读取业务数据卷或部署密钥。

发布机另可运行 `npm run verify:deployment -- --github`。需要可读取仓库的 GitHub CLI、unzip 和本版本完整的 dist 发布附件。额外核对 HappyStupidChild/clawpool 的 main、版本标签、控制端 ZIP 内的提交号，以及八个附件的上传状态、大小及摘要。出现差异时返回非零状态，命令不会更新任何部署。执行机版本另在「设备版本」查看。主备部署和其他 Compose 项目需独立验收。

## 2. 安装官方 npm 包

只装队列依赖时使用 `connectors`。另可单选 `openclaw` 或 `paperclipai`，也可一次装齐。锁定的 OpenClaw 要求 Node.js 24.16.0 至 24.x 或 26.1.0 以上，Paperclip 要求至少 24.11.0。请勿在运行中的服务目录执行安装。脚本使用 [npm ci](https://docs.npmjs.com/cli/v11/commands/npm-ci/)，初次安装前先核对锁文件及本地平台要求。

```sh
npm run deps -- install --all
npm run deps -- verify --all
npm run verify:official
```

- 两个 CLI 安装在各自的 `upstream/npm/<包名>/node_modules/.bin`。安装时关闭通用生命周期脚本，只为当前平台的 Paperclip 内嵌 PostgreSQL 包执行重建以恢复链接。原生模块、插件或其他平台如有额外构建要求，请按上游文档处理。
- `verify` 核对直接依赖版本、CLI 版本并运行所选连接器测试。`verify:official` 在独立临时配置中使用 ClawPool 管理代码添加并移除 OpenClaw 智能体，对照 CLI 回读清单，同时检查 Paperclip 版本和初始化命令。它不连接业务 Gateway，不使用模型密钥。
- 额外运行 `npm run verify:official -- --services` 可在临时目录启动 OpenClaw Gateway、Paperclip 与 PostgreSQL。需使用非 root 账号。该测试让 Worker 调用真实 CLI，用本机模拟模型验证请求与结果解析，不验证外部模型。安装时显式包含当前平台所需的原生可选包。
- 需要使用项目内的 OpenClaw 时，在启动 Worker 的同一终端执行下列命令。确认版本、配置和 Gateway 与现场一致后，再按[执行机接入指南](worker-quickstart.md)登记机器。更换 CLI 不会自动替换已运行的后台服务。

```sh
export PATH="$PWD/upstream/npm/openclaw/node_modules/.bin:$PATH"
openclaw --version
openclaw agents list --json
```

首次配置参见 [OpenClaw 安装说明](https://docs.openclaw.ai/install)。Paperclip 可用 `./upstream/npm/paperclipai/node_modules/.bin/paperclipai onboard --help` 检查初始化选项。按 [Paperclip 指南](https://github.com/paperclipai/paperclip#quickstart) 初始化后再配置[进程适配器与结果回写](business.md)。只安装 CLI 不会启用业务派单。

## 3. Docker 服务和 API

```sh
npm run docker:stack -- check
npm run docker:stack -- pull redis
npm run docker:stack -- up redis
npm run docker:stack -- status redis
```

第一条执行 [Compose 配置检查](https://docs.docker.com/reference/cli/docker/compose/config/)。后三条需已运行的 Docker Engine，会拉取镜像、启动并验证 Redis。控制端、Temporal、监控、模型网关、RustDesk 的凭据、端口与探测方式见[分组指南](docker-stack.md)。Temporal 示例仅适合开发验证。对外请按[混合接入指南](mixed.md)配置 HTTPS 入口。

## 如何判断已接通

| 检查 | 能证明什么 | 还需检查什么 |
| --- | --- | --- |
| Git 核对 | 来源、提交和工作区符合清单 | 实际运行的程序是否使用了该版本 |
| npm 安装与 CLI 回读 | 依赖可加载、智能体配置能读写 | 实际 Gateway、模型、权限和并发 |
| 队列实测 | 真实队列与调度接口可以交互 | 真实设备的执行结果及业务副作用 |
| Compose 配置检查 | 模板和本地挂载源可解析 | 镜像拉取、实际启动、鉴权和接口响应 |
| 服务状态检查 | 指定服务响应了对应探测 | 跨网接入、业务链路与灾备恢复 |

[第三方版权与许可](../THIRD_PARTY_NOTICES.md)列出各项目用途。源码提交、npm 包和容器镜像分开管理。相同版本标签也不保证构建内容相同，部署时请记录实际镜像摘要。
