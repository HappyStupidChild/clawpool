#!/bin/zsh -f
# Use only the bundled, unmodified macOS installer. Do not start RustDesk.
emulate -LR zsh
set -eu
setopt pipefail
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin

fail() {
  print -ru2 -- "$1"
  exit 1
}

(( $# <= 1 )) || fail '用法 install-rustdesk.command [--check]'
case "${1:-}" in
  '') check_only=0 ;;
  --check) check_only=1 ;;
  *) fail '用法 install-rustdesk.command [--check]' ;;
esac

readonly folder="${0:A:h}"
readonly disk="$folder/rustdesk-1.5.5-aarch64.dmg"
readonly target=/Applications/RustDesk.app
readonly expected=9ba7e31579d205f8e45aa2701f476f0bd42800f816a98167adec51202c98eb0a
[[ "$(/usr/sbin/sysctl -n hw.optional.arm64 2>/dev/null)" == 1 ]] ||
  fail '该安装包适用于 Apple 芯片的 Mac。请核对处理器类型。'
[[ -f "$disk" && ! -L "$disk" ]] ||
  fail '请完整解压安装包，检查脚本旁是否有 rustdesk-1.5.5-aarch64.dmg 原文件。'

print -r -- '正在核验 RustDesk 1.5.5 安装镜像和应用签名。macOS 可能需要联网验证公证状态。'
digest=$(/usr/bin/shasum -a 256 < "$disk") || fail '读取镜像失败。'
[[ "${digest%% *}" == "$expected" ]] || fail '镜像 SHA-256 不符。请停止安装并重新获取完整的 ClawPool 安装包。'

mount_dir=''
stage=''
mounted=0
cleanup() {
  if (( mounted )); then
    /usr/bin/hdiutil detach "$mount_dir" >/dev/null ||
      print -ru2 -- "请在 Finder 中推出 RustDesk 安装镜像。挂载位置为 $mount_dir"
  fi
  if [[ -n "$mount_dir" && -d "$mount_dir" ]]; then
    /bin/rmdir "$mount_dir" 2>/dev/null || true
  fi
  if [[ -n "$stage" && -d "$stage" ]]; then
    /bin/rm -rf "$stage"
  fi
}
trap cleanup EXIT
trap 'exit 130' INT HUP TERM

# The mount point belongs to this run. Never recursively delete a mount point.
mount_dir=$(/usr/bin/mktemp -d "$folder/.clawpool-mount.XXXXXXXX") ||
  fail '无法创建临时挂载点。请先把安装包解压到可写的文件夹。'
/usr/bin/hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$mount_dir" "$disk" >/dev/null ||
  fail '挂载只读镜像失败。'
mounted=1

verify_app() {
  local bundle="$1" metadata
  [[ -d "$bundle" && ! -L "$bundle" ]] || fail '镜像中缺少有效的 RustDesk.app。'
  /usr/bin/codesign --verify --deep --strict "$bundle" || fail '应用签名验证失败。'
  metadata=$(/usr/bin/codesign -dv --verbose=3 "$bundle" 2>&1) || fail '读取应用签名失败。'
  /usr/bin/grep -Fxq 'Identifier=com.carriez.rustdesk' <<< "$metadata" || fail '应用标识不匹配。'
  /usr/bin/grep -Fxq 'TeamIdentifier=HZF9JMC8YN' <<< "$metadata" || fail '开发者团队标识不匹配。'
  /usr/sbin/spctl --assess --type execute "$bundle" ||
    fail 'macOS 未通过应用安全检查。请检查网络或联系设备管理员。'
}

verify_app "$mount_dir/RustDesk.app"
print -r -- '镜像、签名、开发者身份与系统安全检查均已通过。'
if (( check_only )); then
  print -r -- '仅校验安装包，未安装或启动应用。'
  exit 0
fi

check_destination() {
  [[ ! -e "$target" && ! -L "$target" ]] ||
    fail '「应用程序」里已有 RustDesk.app，已保留原文件。请由管理员核对现有版本。'
}
check_destination
if [[ ! -d /Applications || ! -w /Applications ]]; then
  fail '当前用户无权写入「应用程序」。请在 Finder 中打开同目录的 DMG，将 RustDesk 拖入「应用程序」，按系统提示请管理员确认。'
fi

print -r -- '将安装独立应用到 /Applications/RustDesk.app。安装后需自行配置服务器并确认屏幕录制与辅助功能权限。'
print -rn -- '输入 yes 并回车安装，其他输入取消  '
read -r answer || exit 0
[[ "$answer" == yes ]] || { print -r -- '已取消。'; exit 0; }

# Verify the copy before publishing it on the same filesystem.
stage=$(/usr/bin/mktemp -d /Applications/.clawpool-rustdesk.XXXXXXXX) ||
  fail '无法写入「应用程序」。请在 Finder 中打开同目录的 DMG，请管理员协助安装。'
/usr/bin/ditto "$mount_dir/RustDesk.app" "$stage/RustDesk.app" || fail '复制应用失败。请检查可用空间。'
verify_app "$stage/RustDesk.app"
check_destination
/bin/mv -n "$stage/RustDesk.app" "$target" || fail '安装失败。请核对「应用程序」目录。'
[[ ! -e "$stage/RustDesk.app" ]] || fail '安装位置发生变化，已停止。请检查现有应用。'
print -r -- 'RustDesk 已安装。请在「应用程序」中打开它，按随包说明配置自建服务器。'
