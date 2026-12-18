#!/bin/zsh
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
unset NODE_EXTRA_CA_CERTS NODE_TLS_REJECT_UNAUTHORIZED
exec node ops/worker-settings.mjs
