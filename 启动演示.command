#!/bin/zsh
set -e
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null || ! node -e 'const [m,n] = process.versions.node.split(".").map(Number); process.exit(m>24 || (m===24 && n>=2) ? 0 : 1)'; then
  echo '请先安装 Node.js 24.2 或更高版本。'
  exit 1
fi
echo '请点击下方网址打开控制台。按 Control+C 停止演示。'
node demo.mjs
