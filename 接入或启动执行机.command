#!/bin/zsh
set -eu
unset NODE_TLS_REJECT_UNAUTHORIZED NODE_EXTRA_CA_CERTS
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null || ! command -v openclaw >/dev/null; then
  echo '请先确认本机已安装 Node.js 24.2 以上版本和 OpenClaw。'
  exit 1
fi
read 'id?请输入管理员分配的节点 ID（如 mini-01）：'
if [[ ! "$id" =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$ || "${id:l}" = server ]]; then
  echo '设备 ID 无效。'
  exit 1
fi
if [[ ! -e "ops/$id.env" ]]; then
  read 'endpoint?调度服务器地址（包括 https:// 和端口）：'
  read 'agents?本机已配置的智能体 ID，逗号分隔（默认 main）：'
  read 'tags?本机标签，逗号分隔（可留空）：'
  read 'slots?并发上限（默认 2，桌面操作建议 1）：'
  enrollArgs=(--url "$endpoint" --id "$id" --agents "${agents:-main}" --slots "${slots:-2}")
  if [[ -n "$tags" ]]; then enrollArgs+=(--tags "$tags"); fi
  if [[ -f ops/root.crt && "$endpoint" = https:* ]]; then
    read 'useCA?使用已核对指纹的 ops/root.crt 内网证书吗？公网证书请填 n [y/N]：'
    if [[ "${useCA:l}" = y ]]; then enrollArgs+=(--ca ops/root.crt); fi
  fi
  node ops/enroll.mjs "${enrollArgs[@]}"
  if [[ "${useCA:-n}" = [yY] ]]; then echo 'WORKER_INTERNAL_CA=1' >> "ops/$id.env"
  else echo 'WORKER_INTERNAL_CA=0' >> "ops/$id.env"; fi
fi
if grep -qx 'WORKER_INTERNAL_CA=1' "ops/$id.env" && [[ ! -f ops/root.crt ]]; then
  echo '当前选择了内部 CA，请先核对指纹并放置 ops/root.crt。'
  exit 1
fi
if [[ -f ops/root.crt ]] && ! grep -qx 'WORKER_INTERNAL_CA=0' "ops/$id.env"; then
  export NODE_EXTRA_CA_CERTS="$PWD/ops/root.crt"
fi
echo '正在连接调度服务器。按 Control+C 停止接单。'
exec node --env-file="ops/$id.env" worker.mjs
