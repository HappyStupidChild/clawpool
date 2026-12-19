#!/bin/zsh
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null; then
  echo '请先安装 Node.js 24.2 或更高版本。'
  exit 1
fi
if [[ ! -f ops/lan/listener.env ]]; then
  echo '请先在调度服务器打开「启动局域网控制台.command」，确认内网 IP 和证书，再配置远程入口。'
  exit 1
fi
exec node ops/access.mjs
