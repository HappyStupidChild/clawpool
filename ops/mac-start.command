#!/bin/zsh -f
emulate -LR zsh
set -eu
umask 077
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
unset NODE_OPTIONS NODE_EXTRA_CA_CERTS NODE_TLS_REJECT_UNAUTHORIZED
unset POOL_URL WORKER_TOKEN WORKER_ID AGENTS TAGS SLOTS WORKER_INTERNAL_CA WORKER_MANAGED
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
if [[ -e "ops/$id.env" ]]; then
  print "已登记，请输入 $id 使用原配置。若已有运行中的 Worker，请勿重复启动。"
  exec ./接入或启动执行机.command
fi
response=$(node ops/onboard.mjs --bundle)
[[ "$response" == "$id:1" && -f "ops/$id.env" && ! -L "ops/$id.env" ]] || exit 1
if ask '允许调度器管理本机 OpenClaw 吗？需单独核对授权清单。'; then
  print "请先输入 $id 并选择 1。模型、技能、解绑、升级清单留空表示未开放这些操作。"
  node ops/worker-settings.mjs
fi
print '已完成登记。请保留本窗口，按 Control+C 停止接单。'
export NODE_EXTRA_CA_CERTS="$PWD/ops/root.crt"
exec node --env-file="ops/$id.env" worker.mjs
