#!/bin/zsh
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null || ! command -v openssl >/dev/null; then
  echo '请安装 Node.js 24.2+ 和 OpenSSL 后再启动。'
  exit 1
fi
if [[ ! -f ops/lan/listener.env ]]; then
  echo '选择这台调度服务器的内网地址。其他 Mac 通过 HTTPS 访问它的 9443 端口。'
  node --input-type=module <<'JS'
import {networkInterfaces} from 'node:os';
for (const [name,list] of Object.entries(networkInterfaces()))
  for (const {address} of list) if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address))
    console.log(name,address);
JS
  read 'ip?输入上方局域网 IPv4 地址，按回车确认并生成证书：'
  node ops/lan.mjs "$ip"
fi
if [[ ! -f ops/server.env ]]; then
  endpoint=$(node --env-file=ops/lan/listener.env -p 'process.env.WORKER_URL')
  node ops/init.mjs "$endpoint"
fi
echo '管理员在本机打开 http://127.0.0.1:4310，使用 ops/server.env 中的 ADMIN_TOKEN 登录。'
echo '仅向受管终端分发 ops/lan/root.crt。执行机放入项目的 ops/root.crt，手机由 IT 核验并配置信任。严禁分发 server.env 和私钥。'
echo '可另行双击「配置远程入口.command」，按需启用局域网手机管理或第三方应用。'
echo '按 Control+C 停止。'
exec node --env-file=ops/server.env --env-file=ops/lan/listener.env ops/access.mjs --launch
