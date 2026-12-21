#!/bin/zsh -f
set -eu
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
unset NODE_OPTIONS NODE_EXTRA_CA_CERTS NODE_TLS_REJECT_UNAUTHORIZED
umask 077
if ! command -v node >/dev/null; then
  echo '需要 Node.js 24.2 或更新版本。'
  exit 1
fi
exec node ops/worker-service.mjs menu
