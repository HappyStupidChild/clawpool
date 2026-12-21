#!/bin/zsh -f
emulate -LR zsh
set -eu
umask 077
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
unset NODE_OPTIONS NODE_EXTRA_CA_CERTS NODE_TLS_REJECT_UNAUTHORIZED
unset POOL_URL WORKER_TOKEN WORKER_ID AGENTS TAGS SLOTS WORKER_INTERNAL_CA
unset WORKER_SLOT_CEILING WORKER_FOLLOW_AGENTS
unset WORKER_MANAGED WORKER_MODELS WORKER_POWER WORKER_REMOVABLE WORKER_SKILLS WORKER_UPGRADES WORKER_OUTBOX
if ! command -v node >/dev/null; then
  print '请先准备 Node.js 24.2 或更新版本。RustDesk 也可以单独从 RustDesk 目录安装。'
  exit 1
fi
node ops/mac-client.mjs check
id=$(node ops/mac-client.mjs id)
if [[ "$#" == 1 && "$1" == --check ]]; then
  ./RustDesk/install-rustdesk.command --check
  exit 0
fi
(( $# == 0 )) || exit 1
if [[ ! -e "ops/$id.env" ]]; then
  node ops/worker-preflight.mjs --check-directory
fi
ask() {
  local reply
  print -rn -- "$1 输入 yes 确认，按回车跳过  "
  read -r reply && [[ "$reply" == yes ]]
}
app=/Applications/RustDesk.app
if [[ ! -e "$app" ]] && ask '需要安装随包的 RustDesk 吗？'; then
  ./RustDesk/install-rustdesk.command
fi
if [[ -d "$app" ]] && ask '启用本机的远程协助引导吗？首次配置将使用上述自建服务器。'; then
  /usr/bin/codesign --verify --deep --strict -R='identifier "com.carriez.rustdesk" and anchor apple generic and certificate leaf[subject.OU] = "HZF9JMC8YN"' "$app"
  print '首次配置可选择逐次确认或无人值守。已有 RustDesk 设置会保留。'
  node ops/mac-client.mjs seed
  /usr/bin/open "$app"
  print '请核对 RustDesk 设置 → 网络。被控时须在系统设置中允许 RustDesk 录制屏幕和使用辅助功能。'
  if ask '打开系统设置中的屏幕录制页面吗？'; then
    /usr/bin/open 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture' || true
  fi
  if ask '打开辅助功能页面吗？'; then
    /usr/bin/open 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility' || true
  fi
fi
if ! command -v openclaw >/dev/null; then
  print '请先安装并配置 OpenClaw，再次打开本向导。'
  exit 1
fi
if [[ -x ./执行机控制台.command && -t 0 ]] && ask '在本机浏览器打开图形界面配置 Worker 吗？按回车继续使用终端向导。'; then
  exec ./执行机控制台.command
fi
if [[ -e "ops/$id.env" ]]; then
  print "已登记，可选择 $id 复用原配置。若已启用登录服务，请用「管理自启.command」查看运行状态。"
  exec ./接入或启动执行机.command
fi
response=$(node ops/onboard.mjs --bundle)
[[ "$response" == "$id:1" && -f "ops/$id.env" && ! -L "ops/$id.env" ]] || exit 1
if ask '允许调度器管理本机 OpenClaw 吗？需单独核对授权清单。'; then
  print "请先输入 $id 并选择 1。模型、技能、解绑、升级清单留空表示未开放这些操作。"
  node ops/worker-settings.mjs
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
print '已完成登记。请保留本窗口，按 Control+C 停止接单。'
export NODE_EXTRA_CA_CERTS="$PWD/ops/root.crt"
exec node --env-file="ops/$id.env" worker.mjs
