#!/bin/zsh
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null; then
  echo '请安装 Node.js 24.2+ 后再运行。'
  exit 1
fi
exec node --env-file-if-exists=ops/server.env ops/ntfy.mjs --setup
