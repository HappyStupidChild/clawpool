# Mac 节点批量维护

用现有 MDM 分发已审查的代码与模板，先在一台测试机验证，再按设备组分批执行。脚本仅调用本机 OpenClaw，无远程命令接口。所有命令均在项目根目录运行，默认只显示计划，不调用 OpenClaw。正式执行需要 Node.js 24.2+，并以配置了 OpenClaw 的普通用户身份运行。MDM 需提供可信的 PATH 与正确的用户环境。

## 复制岗位和技能

示例模板位于 [templates/analyst](templates/analyst)。只复制岗位说明 `AGENTS.md` 和各个 `skills/<技能名>/SKILL.md`。模板、技能名和新 Agent ID 使用小写字母开头，可含小写字母、数字和短横线。不会复制历史会话、凭据、模型设置或自动化脚本。

```sh
node fleet/manage.mjs agent analyst weekly
```

检查文件内容，记录计划返回的 `sha256`。将**已审核的固定摘要**随 MDM 指令分发，禁止在目标机自动计算并批准。应用示例中的占位符需替换为该摘要。

```sh
node fleet/manage.mjs agent analyst weekly --apply --approve '<已审核的摘要>'
```

脚本为新岗位创建独立的 `fleet/.local/weekly`，随后使用 `openclaw agents add` 注册。再次运行时会拒绝覆盖已有 Agent 或目录。使用其他 ID 可以复制同一个岗位。若注册失败，请检查 Agent 列表与保留的工作目录后再处理。MDM 更新源码时请保留各 Mac 的 `fleet/.local` 及原安装路径。

在 OpenClaw 中核对工具权限和沙箱配置。岗位说明只提供文字指导。确认新 Agent 可用后，将其 ID 加到对应 Worker 环境文件的 `AGENTS` 列表，等节点排空后重启 Worker。参见 [OpenClaw 工作区](https://docs.openclaw.ai/concepts/agent-workspace) 与 [Skills](https://docs.openclaw.ai/tools/skills)。

## 固定版本更新

在控制台暂停本批节点，等待在途任务结束并备份配置、工作区。下列版本仅作语法示例，请替换为已审查的正式版。

```sh
node fleet/manage.mjs update 2026.12.14
node fleet/manage.mjs update 2026.12.14 --apply
```

脚本读取当前版本，拒绝降级、浮动标签和无法识别的版本。目标版本相同会跳过。更新使用 `openclaw update --tag <版本> --no-restart --yes --json`，结束后再次核对 CLI 版本。包管理器仍可能触发网关重启。维护人员需确认网关实际版本、模型与技能，再恢复派单。若任一机器失败，暂停下一批次并按现有恢复流程处理。详见 [OpenClaw 更新说明](https://docs.openclaw.ai/cli/update)。

可在本机执行 `node --test fleet/manage.test.mjs` 验证模拟 CLI，不涉及真实安装。
