# 第三方版权与鸣谢 · Third-party notices

ClawPool 原创代码见 [Apache-2.0](LICENSE) 与 [NOTICE](NOTICE)。以下第三方作品保留各自条款。

感谢以下作者与社区。下表按 [ClawPool 源码清单](upstream/sources.lock.json) 的提交号链接到各版本的仓库、许可和关键声明。表中的作者和版权行用于识别项目，完整署名、文件级例外及再分发条件请查阅对应原文。

**分块文件校验**　控制台中的 `web/sha256.js` 来自 [js-sha256](https://github.com/emn178/js-sha256) 的 [npm 0.11.1 版](https://www.npmjs.com/package/js-sha256/v/0.11.1)，采用包内 `build/sha256.min.js`，文件头附原版 MIT 许可全文。Copyright (c) 2014-2025 Chen, Yi-Cyuan。原始 npm 包的完整性摘要为 `sha512-o6WSo/LUvY2uC4j7mO50a2ms7E/EAdbP0swigLV+nzHKTTaYnaLIWJ02VdXrsJX0vGedDESQnLsOekr94ryfjg==`。

**随控制台交付的代码**　[web/qrcode.js](web/qrcode.js) 改编自 Project Nayuki 的 QR Code generator v1.8.0。保留源文件头中的 MIT 版权、授权和免责声明。ClawPool 只保留接入二维码需要的功能，未将本项目的许可套用到这段上游代码。

**知识库解析**　默认 Docker 构建从 Debian 安装 [Tesseract OCR](https://github.com/tesseract-ocr/tesseract)、中英文语言包和 [Poppler](https://poppler.freedesktop.org/) 命令行工具。Tesseract 由 Hewlett Packard、Google 等贡献，采用 Apache-2.0。Poppler 及组件包含 GPL 授权的代码。各软件包完整署名、许可和适用文件范围见镜像内 `/usr/share/doc/<包名>/copyright`。源码可按镜像中的包版本在 [Debian Sources](https://sources.debian.org/) 查找。ClawPool 通过独立命令调用这些工具。感谢相关项目及 Debian 维护者。

**调度主备**　[pg 与 node-postgres](https://github.com/brianc/node-postgres) 8.23.1 采用 MIT 许可证，Copyright (c) 2010 - 2021 Brian Carlson。直接及间接依赖按 [enterprise/package-lock.json](https://github.com/HappyStupidChild/clawpool/blob/befc9592f1d46b88953dd07c675461d9f5135778/enterprise/package-lock.json) 固定。构建的主备镜像保留各依赖自带的许可证文件。感谢 PostgreSQL、SQLite、node-postgres 和 Caddy 的维护者。

**按需安装或单独运行的项目**　克隆目录、node_modules 和外部服务镜像不随 ClawPool 的 ZIP 或私有 npm 包一起分发。安装包附带依赖清单、连接器和部署配置。实际安装的间接依赖、镜像内的软件与商标分别遵循其权利人的条款。分发自建镜像或修改后的组件时，另行核对对应版本的源码提供、许可证、NOTICE 和修改标注要求。Redis 7.4.12 为源码可用版本，LiteLLM 企业目录、Bitwarden 特定目录有单独授权。

**开发工具与参考**　感谢 [Node.js](https://github.com/nodejs/node/blob/main/LICENSE)、[npm CLI](https://github.com/npm/cli/blob/latest/LICENSE)、[Docker Compose](https://github.com/docker/compose/blob/main/LICENSE) 和 [Shields.io](https://github.com/badges/shields) 社区。WeKnora 提供主页编排与知识管理设计参考。Dify 源码仅用于界面设计参考，ClawPool 不分发其前端代码或素材。对接 Dify 的示例通过独立的 HTTP 接口运行。提及项目名称不表示原作者为 ClawPool 背书。

ClawPool adapts Project Nayuki’s QR Code generator under the MIT license. Its original notice and permission text are preserved in the distributed file and reproduced below. Other entries identify optional integrations, separately installed packages, testing tools and design references. Their licenses remain independent. Review the actual distribution, including any third-party notices and file-specific exceptions.

| 上游与版本 / Project | 用途 / Role | 主要署名 / Attribution | 许可与声明 / Terms |
| --- | --- | --- | --- |
| [nayuki/QR-Code-generator](https://github.com/nayuki/QR-Code-generator/tree/720f62bddb7226106071d4728c292cb1df519ceb) v1.8.0 | 控制台本地生成接入二维码，已适配 | © Project Nayuki | [MIT](https://github.com/nayuki/QR-Code-generator/blob/720f62bddb7226106071d4728c292cb1df519ceb/typescript-javascript/qrcodegen.ts) |
| [openclaw/openclaw](https://github.com/openclaw/openclaw/tree/012a4574c4f1eb233ebdcdf75fc0b4fcd9786c76) v2026.12.16 | Mac 上的智能体与 Gateway | © 2026 OpenClaw Foundation | [MIT](https://github.com/openclaw/openclaw/blob/012a4574c4f1eb233ebdcdf75fc0b4fcd9786c76/LICENSE) · [第三方声明](https://github.com/openclaw/openclaw/blob/012a4574c4f1eb233ebdcdf75fc0b4fcd9786c76/THIRD_PARTY_NOTICES.md) |
| [paperclipai/paperclip](https://github.com/paperclipai/paperclip/tree/39ab339c76103f7731d7c6a9e81910985f3516a5) v2026.1214.0 | 可选的企业任务入口与回写 | © 2025 Paperclip AI | [MIT](https://github.com/paperclipai/paperclip/blob/39ab339c76103f7731d7c6a9e81910985f3516a5/LICENSE) |
| [taskforcesh/bullmq](https://github.com/taskforcesh/bullmq/tree/d4d536705f40f6d7da6b83e1cebd3d00c8174c6f) v6.7.15 | 任务队列客户端与 Worker | © 2018 BullForce Labs AB and contributors | [MIT](https://github.com/taskforcesh/bullmq/blob/d4d536705f40f6d7da6b83e1cebd3d00c8174c6f/LICENSE) |
| [redis/ioredis](https://github.com/redis/ioredis/tree/fb224a7609b6d25959e06e31fdab2460d1f75691) v5.11.1 | Redis 连接 | © 2015–2022 Zihua Li | [MIT](https://github.com/redis/ioredis/blob/fb224a7609b6d25959e06e31fdab2460d1f75691/LICENSE) |
| [redis/redis](https://github.com/redis/redis/tree/f9bc2f89232fa3fc6147ee732309d2616117b85e) 7.4.12 | BullMQ 存储服务 | Redis Ltd. 及贡献者 | [RSALv2 或 SSPLv1](https://github.com/redis/redis/blob/f9bc2f89232fa3fc6147ee732309d2616117b85e/LICENSE.txt) |
| [temporalio/sdk-typescript](https://github.com/temporalio/sdk-typescript/tree/6f38a51a0b3cea6eb412bf392644522c1607e49a) v1.28.0 | 工作流客户端、Worker 和 Workflow | © 2021–2025 Temporal Technologies Inc. | [MIT](https://github.com/temporalio/sdk-typescript/blob/6f38a51a0b3cea6eb412bf392644522c1607e49a/LICENSE) |
| [temporalio/temporal](https://github.com/temporalio/temporal/tree/27a8c6b8ba594e23f2664f08d59dc4c5255c8c5b) v1.33.0 | 可选工作流服务 | © 2025 Temporal Technologies Inc.、© 2020 Uber Technologies, Inc. | [MIT](https://github.com/temporalio/temporal/blob/27a8c6b8ba594e23f2664f08d59dc4c5255c8c5b/LICENSE) |
| [temporalio/cli](https://github.com/temporalio/cli/tree/956fa894aeadb1b4697efa33d41fe0eaa71878c1) v1.11.0 | 开发服务与验收 | © 2024 Temporal Technologies Inc. | [MIT](https://github.com/temporalio/cli/blob/956fa894aeadb1b4697efa33d41fe0eaa71878c1/LICENSE) |
| [BerriAI/litellm](https://github.com/BerriAI/litellm/tree/f9258a05f27a345f7adbe33398af236babb1e221) v1.113.6 | 可选模型网关 | © 2023 Berri AI | [MIT，企业目录除外](https://github.com/BerriAI/litellm/blob/f9258a05f27a345f7adbe33398af236babb1e221/LICENSE) · [企业许可](https://github.com/BerriAI/litellm/blob/f9258a05f27a345f7adbe33398af236babb1e221/litellm/enterprise/LICENSE.md) |
| [postgres/postgres](https://github.com/postgres/postgres/tree/c0534eb02de050ac1035ad7b3ad7c3f02980f153) REL_16_16 | 网关数据库与可选主备共享状态 | © 1996–2026 PostgreSQL Global Development Group、© 1994 The Regents of the University of California | [PostgreSQL License](https://github.com/postgres/postgres/blob/c0534eb02de050ac1035ad7b3ad7c3f02980f153/COPYRIGHT) |
| [prometheus/prometheus](https://github.com/prometheus/prometheus/tree/8d4afb1da02452495817b84b30206c3ef13415e2) v3.13.7 | 指标抓取与告警 | © 2012–2015 The Prometheus Authors，含 SoundCloud Ltd. 等贡献 | [Apache-2.0](https://github.com/prometheus/prometheus/blob/8d4afb1da02452495817b84b30206c3ef13415e2/LICENSE) · [NOTICE](https://github.com/prometheus/prometheus/blob/8d4afb1da02452495817b84b30206c3ef13415e2/NOTICE) |
| [grafana/grafana](https://github.com/grafana/grafana/tree/4382f47d9e675888cc1d547a3c6dd559b255a358) v13.4.0 | 监控面板 | © 2014–2021 Grafana Labs，基于 Kibana © 2012–2013 Elasticsearch BV | [AGPL-3.0-only](https://github.com/grafana/grafana/blob/4382f47d9e675888cc1d547a3c6dd559b255a358/LICENSE) · [例外目录](https://github.com/grafana/grafana/blob/4382f47d9e675888cc1d547a3c6dd559b255a358/LICENSING.md) · [NOTICE](https://github.com/grafana/grafana/blob/4382f47d9e675888cc1d547a3c6dd559b255a358/NOTICE.md) |
| [caddyserver/caddy](https://github.com/caddyserver/caddy/tree/0d98caea58f794f88e709b1bef2880996a471bca) v2.11.9 | HTTPS 和反向代理 | © 2015 Matthew Holt and The Caddy Authors | [Apache-2.0](https://github.com/caddyserver/caddy/blob/0d98caea58f794f88e709b1bef2880996a471bca/LICENSE) |
| [binwiederhier/ntfy](https://github.com/binwiederhier/ntfy/tree/69eb1dca47729c30849bb688e521f7c95dd2aba9) v2.38.4 | 手机通知服务 | © 2021 Philipp C. Heckel | [Apache-2.0](https://github.com/binwiederhier/ntfy/blob/69eb1dca47729c30849bb688e521f7c95dd2aba9/LICENSE) · [或 GPL-2.0-or-later](https://github.com/binwiederhier/ntfy/blob/69eb1dca47729c30849bb688e521f7c95dd2aba9/LICENSE.GPLv2) · [其他资源](https://github.com/binwiederhier/ntfy/blob/69eb1dca47729c30849bb688e521f7c95dd2aba9/README.md) |
| [rustdesk/rustdesk](https://github.com/rustdesk/rustdesk/tree/c8fcee54fa301850cbe22190e0c2dc38ba4f67bf) 1.5.5 | 远程桌面客户端 | Purslane Tech Pte. Ltd. 及贡献者 | [AGPLv3](https://github.com/rustdesk/rustdesk/blob/c8fcee54fa301850cbe22190e0c2dc38ba4f67bf/LICENCE) |
| [rustdesk/rustdesk-server](https://github.com/rustdesk/rustdesk-server/tree/73523b31cfd25d77dee862e6fc9f5e1fb5e485ef) 1.1.16 | 远程桌面注册和中继服务 | © 2022 open-trade 及贡献者 | [AGPLv3](https://github.com/rustdesk/rustdesk-server/blob/73523b31cfd25d77dee862e6fc9f5e1fb5e485ef/LICENSE) · [Debian 版权说明](https://github.com/rustdesk/rustdesk-server/blob/73523b31cfd25d77dee862e6fc9f5e1fb5e485ef/debian/copyright) |
| [micromdm/nanomdm](https://github.com/micromdm/nanomdm/tree/54b9eaf13b03e5f5b64965469964717347660fa5) v0.9.0 | 受管环境的开机请求 | © 2021 Jesse Peterson | [MIT](https://github.com/micromdm/nanomdm/blob/54b9eaf13b03e5f5b64965469964717347660fa5/LICENSE) |
| [home-assistant/core](https://github.com/home-assistant/core/tree/88cf139e2cae5a6b00e7c4ee747b0cf28178b572) 2026.12.3 | 受控电源服务 | The Home Assistant Authors | [Apache-2.0](https://github.com/home-assistant/core/blob/88cf139e2cae5a6b00e7c4ee747b0cf28178b572/LICENSE.md) |
| [bitwarden/clients](https://github.com/bitwarden/clients/tree/07abacdd9dd21011647c7b679b7ce9a6a7b725a7) desktop-v2026.11.2 | 外部保管库项目引用 | Bitwarden Inc. 及贡献者 | [默认 GPLv3](https://github.com/bitwarden/clients/blob/07abacdd9dd21011647c7b679b7ce9a6a7b725a7/LICENSE.txt) · [指定目录另有许可](https://github.com/bitwarden/clients/blob/07abacdd9dd21011647c7b679b7ce9a6a7b725a7/LICENSE_BITWARDEN.txt) |
| [microsoft/playwright](https://github.com/microsoft/playwright/tree/4222ebe7f99e30789ee65f29b14ac9f29f7ff9bd) v1.66.1 | 浏览器和移动端自动化验收 | © Microsoft Corporation，含 Puppeteer 衍生代码 | [Apache-2.0](https://github.com/microsoft/playwright/blob/4222ebe7f99e30789ee65f29b14ac9f29f7ff9bd/LICENSE) · [NOTICE](https://github.com/microsoft/playwright/blob/4222ebe7f99e30789ee65f29b14ac9f29f7ff9bd/NOTICE) |
| [langgenius/dify](https://github.com/langgenius/dify/tree/2f409bc90a333987e460be51f9a14b4953d8cb43) 1.21.0 | 仅作界面设计参考 | © 2025 LangGenius, Inc. | [Dify Open Source License，基于 Apache-2.0，附多租户和前端标识等条件，另有交互设计外观专利声明](https://github.com/langgenius/dify/blob/2f409bc90a333987e460be51f9a14b4953d8cb43/LICENSE) |
| [Tencent/WeKnora](https://github.com/Tencent/WeKnora/tree/71c32af9273482e0dad013d0e3bea2f4d719516c) v0.9.1 | 项目主页排版参考 | © 2026 Tencent | [MIT，第三方组件除外](https://github.com/Tencent/WeKnora/blob/71c32af9273482e0dad013d0e3bea2f4d719516c/LICENSE) · [第三方声明](https://github.com/Tencent/WeKnora/blob/71c32af9273482e0dad013d0e3bea2f4d719516c/THIRD_PARTY_NOTICES.md) |

## Project Nayuki · MIT

```text
/*
 * QR Code generator library (TypeScript)
 *
 * Copyright (c) Project Nayuki. (MIT License)
 * https://www.nayuki.io/page/qr-code-generator-library
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of
 * this software and associated documentation files (the "Software"), to deal in
 * the Software without restriction, including without limitation the rights to
 * use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
 * the Software, and to permit persons to whom the Software is furnished to do so,
 * subject to the following conditions:
 * - The above copyright notice and this permission notice shall be included in
 *   all copies or substantial portions of the Software.
 * - The Software is provided "as is", without warranty of any kind, express or
 *   implied, including but not limited to the warranties of merchantability,
 *   fitness for a particular purpose and noninfringement. In no event shall the
 *   authors or copyright holders be liable for any claim, damages or other
 *   liability, whether in an action of contract, tort or otherwise, arising from,
 *   out of or in connection with the Software or the use or other dealings in the
 *   Software.
 */
```
