#!/bin/zsh
set -eu
cd "$(dirname "$0")"
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
unset NODE_TLS_REJECT_UNAUTHORIZED NODE_EXTRA_CA_CERTS NODE_OPTIONS
unset POOL_URL WORKER_TOKEN WORKER_ID AGENTS TAGS SLOTS WORKER_INTERNAL_CA
unset WORKER_SLOT_CEILING WORKER_FOLLOW_AGENTS
unset WORKER_MANAGED WORKER_MODELS WORKER_POWER WORKER_REMOVABLE WORKER_SKILLS WORKER_UPGRADES WORKER_OUTBOX
if (( $# != 0 )); then
  echo '请直接打开脚本，勿将接入码放在参数中。'
  exit 1
fi
if ! command -v node >/dev/null || ! command -v openclaw >/dev/null; then
  echo '请先确认本机已安装 Node.js 24.2 以上版本和 OpenClaw。'
  exit 1
fi
if [[ -L ops ]]; then
  echo '请使用解压后的 ops 目录，不能使用链接。'
  exit 1
fi
# Only the validated ID and CA selection are returned. The code stays on stdin.
launch=$(node ops/onboard.mjs --launch) || exit 1
id=${launch%:*}
internal=${launch##*:}
if [[ ! "$id" =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$ || "${id:l}" = server ||
      "$internal" != [01] || ! -f "ops/$id.env" || -L "ops/$id.env" ]]; then
  echo '未找到有效的本机配置，请先核对登记状态。'
  exit 1
fi
# A login service owns the Worker process. Never start a second instance
# on success or if launchctl reports a partial installation.
if [[ "$OSTYPE" == darwin* && -t 0 && -t 1 && -f ops/worker-service.mjs ]]; then
  print -r -- "可让 $id 登录后自动运行，断线后重连，异常退出后重启。开机后仍需先登录此账号。"
  print -rn -- '输入 yes 安装登录服务，直接回车仅在本窗口运行  '
  IFS= read -r service_choice || exit 1
  if [[ "$service_choice" == yes ]]; then
    if node ops/worker-service.mjs install "$id"; then
      print -r -- '登录服务已启用。可关闭此窗口，使用「管理自启.command」查看状态。'
      exit 0
    fi
    print -ru2 -- '登录服务安装未完成，请运行「管理自启.command」核对状态。未另行启动前台实例。'
    exit 1
  fi
  [[ -z "$service_choice" ]] || { print -r -- '已取消启动。'; exit 1; }
fi
if [[ "$internal" == 1 ]]; then
  if [[ ! -f ops/root.crt || -L ops/root.crt ]]; then
    echo '当前选择了内部 CA，请先核对指纹并放置 ops/root.crt。'
    exit 1
  fi
  export NODE_EXTRA_CA_CERTS="$PWD/ops/root.crt"
fi
echo '正在连接调度服务器。按 Control+C 停止接单。'
exec node --env-file="ops/$id.env" worker.mjs
