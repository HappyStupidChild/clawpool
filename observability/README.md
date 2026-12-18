# 监控与模型网关

这两个 Compose 项目可以独立使用。所有命令均在仓库根目录执行，使用 Node.js 24.2+ 和支持环境变量来源 secrets 的 Docker Compose。部署前请核对镜像版本、架构和企业允许的上游模型。脚本只创建缺失的配置文件，不会改动 ClawPool 或 OpenClaw 配置。

## Prometheus 与 Grafana

前提是同一台 Docker 主机上已按 [调度器部署说明](../ops/README.md) 运行 `ops/compose.yaml`。Prometheus 通过 Docker 内网访问 `pool:4310/metrics`。若调整过 Compose 项目名，将实际网络名写入 `observability/monitor.env` 的 `POOL_NETWORK`。直接运行原生调度器时可参考 [独立采集配置](../ops/prometheus.yml)。

1. 若 `ops/server.env` 中已配置独立的 `METRICS_TOKEN`，复用该令牌并生成 Grafana 初始密码。

   ```sh
   node --env-file=ops/server.env observability/setup.mjs monitor
   ```

   如尚未配置，以上命令会为监控端生成新令牌。将 `observability/monitor.env` 中的 **METRICS_TOKEN 一行** 加入 `ops/server.env`。确认没有重复定义，暂停节点并等待当前任务结束，然后按原部署方式重新创建调度器容器，使环境变量生效。请勿复用管理令牌。

2. 启动监控。两个凭据将分别挂载到对应的容器中，Prometheus 使用 Bearer 认证。避免直接输出完整 Compose 配置。

   ```sh
   docker compose --env-file observability/monitor.env -f observability/compose.yaml config --quiet
   docker compose --env-file observability/monitor.env -f observability/compose.yaml up -d
   docker compose --env-file observability/monitor.env -f observability/compose.yaml ps
   ```

3. 打开 [本机 Grafana](http://127.0.0.1:3000)，以 `admin` 和 `GRAFANA_PASSWORD` 首次登录。打开 [节点与队列](http://127.0.0.1:3000/d/clawpool-fleet)。每 15 秒采样，保留 15 天。若首个面板显示失败，请核对 Docker 网络、调度器服务名和指标令牌。在 Explore 中查询 `up{job="clawpool"}` 应为 1。

面板使用调度器的实时指标。CPU 和内存排除掉线节点。可接单槽位排除暂停节点，不考虑特定任务标签或绑定。任务状态是各状态的当前记录数，失败记录数不代表时间窗口内的失败次数。暂停节点或删除数据库都会影响统计。Grafana 密码文件仅控制初始化，后续改密请通过 Grafana 管理界面操作。

## LiteLLM 与 PostgreSQL

这套网关只处理显式配置为 `litellm/pool-chat` 的调用。调度器和 Worker 不会自动修改节点的模型或凭据。提示和结果可能离开企业网络，启用前请核对公司数据规则。

1. 初始化并在本机用安全编辑器填写 `observability/gateway.env` 的 `OPENAI_API_KEY`。示例 [litellm.yaml](litellm.yaml) 使用 OpenAI 的 `gpt-5-mini`，可按供应商权限更换实际模型，保留对外别名 `pool-chat`。跨供应商变更时还需同步 API 密钥、模型参数及客户端能力配置。

   ```sh
   node observability/setup.mjs gateway
   docker compose --env-file observability/gateway.env -f observability/gateway.yaml up -d
   curl --fail http://127.0.0.1:4000/health/liveliness
   ```

   PostgreSQL 仅在该 Compose 内网提供服务，持久化虚拟密钥和费用数据。加密备份数据卷及 `gateway.env`，保留原有 `LITELLM_SALT_KEY`。Docker 管理员可以读取容器环境。上游 API 密钥、数据库凭据和网关管理密钥仅供网关主机使用。

2. 在网关主机上为每台 Mac 或每个部门创建虚拟密钥。例子给 mini-01 设置每 30 天 25 美元的预算。命令只向本机网关发送创建请求，不调用上游模型。

   ```sh
   node observability/setup.mjs key mini-01 25
   ```

   仅将 `observability/keys/mini-01.env` 中的 `LITELLM_API_KEY` 安全分发给对应节点。若创建请求超时，先在管理端核查别名，再决定是否重新签发。删除本地文件不会吊销已发出的密钥。

3. 网关仅监听宿主机回环端口。跨机器使用已有企业 HTTPS 反向代理，转发到本机 `127.0.0.1:4000`，保留认证请求头和流式响应。仅向受信任的节点网络开放所需的推理路由，例如 `/v1/chat/completions` 和 `/v1/models`。管理和密钥接口仅在网关主机使用。

4. 在目标 Mac 上将密钥注入 **OpenClaw Gateway** 的服务环境，或用 `openclaw onboard --auth-choice litellm-api-key` 配置。手动配置时，把 [provider 示例](openclaw.example.json) 中的 `models.providers.litellm` 合并进现有配置，替换域名。同机可使用 `http://127.0.0.1:4000/v1`。先只对一个测试 Agent 指定 `litellm/pool-chat`，确认工具调用、上下文和费用记录后再决定是否采用示例的全局默认模型。仅把密钥写入 Worker 的环境文件不会修改已启动的 Gateway。

5. 在本机 [LiteLLM 管理端](http://127.0.0.1:4000/ui) 核查虚拟密钥和用量。测试真实推理会计费。LiteLLM 根据上游返回的用量与配置的定价估算费用，模型映射、折扣、异步入账和并发会造成差异。预算按键累计，其他直连请求不会计入。建议在供应商侧同时设置限额，并以最终账单对账。Grafana 的节点面板不展示供应商账单。

配置参考 [Compose secrets](https://docs.docker.com/reference/compose-file/secrets/)、[Grafana 自动配置](https://grafana.com/docs/grafana/latest/administration/provisioning/)、[Prometheus 采集](https://prometheus.io/docs/prometheus/latest/configuration/configuration/)、[OpenClaw 模型接入](https://docs.openclaw.ai/providers/litellm)、[虚拟密钥](https://docs.litellm.ai/docs/proxy/virtual_keys) 和 [费用追踪](https://docs.litellm.ai/docs/proxy/cost_tracking)。
