# 版本管理与发布核对

日常开发提交同步到 `main`。每次更改版本号都必须创建与该提交对应的 Git 标签 `v<package.json 的 version>`，同时在 GitHub 发布同名 Release。调度端单独升级也遵循这条规则。候选版标记为预发布。已发布标签和附件保持不变，修复另发新版。

## 发布前

1. 核对调度端、Worker 协议版本、执行机控制台、引导包下载地址、中英文 README、版本动态、变更记录和图册。按实际版本重拍界面，历史图片引用对应标签。执行 `node qa/doc-images.mjs`。
2. 若修改专用入口，需人工审核模板、端口和路由后更新 `ops/caddy-control.mjs` 的固定摘要。运行 `node --test test/caddy-control.test.mjs` 及 `node qa/caddy-control.mjs`。ZIP 和 npm 打包时会核对模板与控制程序。完成相关单元测试、桌面与手机界面检查和安装包检查。记录所选测试、跳过的范围和仍需现场核验的项目。
3. 从干净的提交执行 `node qa/source-sync.mjs`、`node ops/distribute.mjs`、`node ops/sign-worker.mjs` 和 `npm run pack:private`。用 `node qa/release.mjs --archives-only` 静态检查压缩包、文档链接和签名。仅发布签名结果与公开材料，私钥、环境配置和数据库留在部署环境。
4. 从同一提交构建镜像，完成隔离验证。按[部署指南](docker-stack.md)升级调度端，保留数据备份和可回滚的镜像。核对现有入口和设备心跳。Worker 的实际升级单独安排，遵循各设备授权。

## 发布与核验

确认远端尚无重名标签后创建本地标签，执行 `node qa/doc-images.mjs --tags`。推送经核对的 `main` 和同一提交的标签。创建 Release 草稿并核对以下八份附件的名称、大小和 SHA-256，再发布。

- 控制端、Worker、Worker 引导包和应用接入包四份 ZIP
- Worker 签名更新文件和 `SHA256SUMS`
- npm 安装包和对应的 `.tgz.sha256`

发布后在完整检出子模块的本机运行 `npm run verify:deployment -- --github`。它核对本地 HEAD、运行中调度端镜像的提交与文件、GitHub main、本地及远端版本标签、控制端 ZIP 提交和线上八份附件。任一检查失败都应先排查，不能单凭 main 已推送判定发布完成。后续开发提交会使 main 领先标签，此时应回到发布时的核对记录查看版本状态。
