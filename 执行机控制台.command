#!/bin/zsh -f
emulate -LR zsh
set -eu
umask 077
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
unset NODE_OPTIONS NODE_EXTRA_CA_CERTS NODE_TLS_REJECT_UNAUTHORIZED
unset POOL_URL WORKER_TOKEN WORKER_ID AGENTS TAGS SLOTS WORKER_INTERNAL_CA
unset WORKER_SLOT_CEILING WORKER_FOLLOW_AGENTS
unset WORKER_MANAGED WORKER_MODELS WORKER_POWER WORKER_REMOVABLE WORKER_SKILLS WORKER_UPGRADES WORKER_OUTBOX
if ! command -v node >/dev/null || ! node -e 'const [v,m]=process.versions.node.split(".").map(Number);process.exit(v>24||v===24&&m>=2?0:1)'; then
  print '需要安装 Node.js 24.2 或更高版本，再打开执行机控制台。'
  exit 1
fi
exec node ops/worker-panel.mjs
