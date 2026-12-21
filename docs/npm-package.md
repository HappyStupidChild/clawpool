# 用 npm 安装 ClawPool 私有包

ClawPool 原创代码采用 Apache-2.0。安装包与部署目录均附 LICENSE、NOTICE 和 THIRD_PARTY_NOTICES.md。

适合内部交付。构建机需要 Git、tar、Node.js 24.2+ 和 npm。接收方只需同版本要求的 Node.js 和 npm，即可离线安装控制端与 Worker。执行真实任务的 Mac 还需要已配置的 OpenClaw、可用的 Gateway 和模型。完整部署还可参考[多智能体岗位管理](../fleet/README.md)、[第三方平台接入](platforms.md)和[监控服务](../observability/README.md)。

## 从 Git 构建

在经过审核的 ClawPool 仓库根目录运行。仅需生成包时选择第一条，第二条会重新打包并验收。

```sh
npm run pack:private
npm run verify:package
```

脚本按当前 Git 提交选择文件，导出到临时目录，再执行 `npm pack --offline --ignore-scripts`。未提交的修改、已安装的依赖、第三方源码检出目录、运行配置和数据库不会进入包。脚本检查 npm 实际收录的文件后，生成 `dist/clawpool-<版本>.tgz` 与同名的 `.sha256` 文件。根目录的 `prepack` 会阻止直接打包运行中的工作区。私有包保留 `private: true`，无需发布到 npm 公共仓库。

验收会建立临时安装目录，运行生产控制端，验证本地文档链接、岗位预览、网页资源、管理员鉴权、一次性接入码兑换、节点配置修改、依赖锁和损坏资源拦截。验收只监听本机回环地址，不会探测实体 Mac 或提交模型任务。临时配置和数据库在结束时清理。也可在源码根目录运行 `npm run verify:package -- ./dist/clawpool-<版本>.tgz`，把 `<版本>` 换成实际版本号，直接检查已有的可信包及同名摘要文件。演示、完整浏览器验收和重新打包请使用源码仓库。

## 收到安装包

**升级前先检查旧运行目录。** 如果旧版已把运行目录放进 `node_modules`，请先暂停派单，排空在途任务和待补传结果，停止服务并备份整个运行目录，再迁移到依赖目录外。直接重装或清理 npm 依赖可能删除旧数据库、密钥和节点配置。

每台机器只接收安装包和校验文件。把两者放进一个新建的专用文件夹，进入该文件夹，确认这里只有这一版 ClawPool 包。通过可信渠道核对发布人提供的 SHA-256，摘要文件与包一起被替换时本地校验无法识别。

```sh
umask 077
shasum -a 256 -c clawpool-*.tgz.sha256 &&
npm install --prefix ./tools --offline --ignore-scripts --no-audit --no-fund ./clawpool-*.tgz &&
./tools/node_modules/.bin/clawpool --version &&
./tools/node_modules/.bin/clawpool setup ./runtime &&
cd runtime
```

`setup` 校验包内每个资源，恢复依赖锁，创建权限为 700 的运行目录。已有同名目录时拒绝覆盖，也拒绝把运行目录放入 `node_modules`。请像示例一样让 `tools` 与 `runtime` 并列。之后都在 `runtime` 里操作。选下面对应的角色，整个集群只需一台控制端。

### 控制端

GitHub 和安装包提供[控制端示例](../ops/server.env.example)与[执行机示例](../ops/worker.env.example)。两份模板的密钥都留空。请用初始化或登记命令生成运行配置，不要复制示例或把真实凭据填入示例。请勿提交、打包或转发真实的 `ops/server.env`、节点配置和备份密钥。

仅在同机试运行时可使用回环地址。首次初始化会生成 `ops/server.env`，请在本机使用可信编辑器查看其中的 `ADMIN_TOKEN`，登录管理页面。

```sh
node ops/init.mjs http://127.0.0.1:4310
npm start
```

浏览器访问 `http://127.0.0.1:4310`。要让其他 Mac 接入，请先按 [局域网部署](lan.md) 或 [跨网络接入](network.md) 配置可达的 HTTPS Worker 入口。地址填写调度器的 Worker 入口。仅更改初始化地址不会自动创建证书或打开端口。Mac 上可直接运行 `./启动局域网控制台.command` 完成首次局域网初始化。

### 执行机

用运行 OpenClaw 的 macOS 账号操作。先核对 `openclaw agents list` 中的智能体 ID。在管理端「接入设备」为本机签发配置和一次性接入码。内网自签名部署需核对根证书指纹，将公开根证书保存到本机 `ops/root.crt`。执行下面的命令，按提示先粘贴单行配置，再单独输入接入码。

```sh
./接入或启动执行机.command
```

成功后会启动 Worker。再次启动时只输入节点 ID。也可参考 [多智能体接入](worker-quickstart.md)。每台执行机只持有自己的配置，禁止复制控制端的 `server.env`、证书私钥或其他节点的令牌。

手动登记可在执行机运行 `node ops/enroll.mjs --url https://pool.example.com --id mini-01`，先换成实际地址和节点 ID，内部 CA 另加 `--ca ops/root.crt`。按提示单独输入接入码后，脚本生成本机专属的 `ops/mini-01.env`。手动登记完成后，按[执行机说明](worker.md)启动。

调整本机智能体或并发时，先暂停派单、排空任务并退出 Worker。在运行目录执行 `./配置执行机.command`，选择「4 调整接单范围」，确认节点 ID 后保存并重新启动。可在管理端核对新清单和并发上限。

## 可选依赖和服务

安装包包含独立的 npm 依赖清单和锁文件。首次执行下列可选安装需要访问对应仓库或企业镜像。当前锁定的 OpenClaw 要求 Node.js 24.16+ 的 24.x 系列或 26.1+，Paperclip 要求 Node.js 24.11+。按需选择，已有 OpenClaw 的机器可沿用现有安装。

```sh
npm run deps -- install connectors
npm run deps -- install openclaw
npm run deps -- install paperclipai
npm run deps -- verify --all
npm run upstream -- list
```

安装全部三组后才可使用 `verify --all`。安装器会按锁文件重建所选目录的依赖，Paperclip 按当前系统单独重建其内置 PostgreSQL 依赖。详细说明见 [开源项目接入](opensource.md)。连接器的实际队列与工作流服务按 [BullMQ 与 Temporal 指南](../connectors/README.md) 配置。安装到子目录的 CLI 只在对应目录下可用。若 Worker 要使用本目录安装的 OpenClaw，在启动它的同一终端先运行 `export PATH="$PWD/upstream/npm/openclaw/node_modules/.bin:$PATH"`，检查 `openclaw --version` 并完成配置。

## 升级

先备份现有控制端数据库和密钥，暂停派单，确认执行机的在途任务和本地补传已经排空。每次升级用新目录安装并核对版本，停旧进程后再按原角色迁移原机的私有配置与数据，核实权限后启动。保留旧目录供回退，避免同一节点同时启动两个实例。不要转发已经初始化的运行目录。
