#!/usr/bin/env bash
# Use the existing signed app over USB without exposing the hub on the LAN.
# Set ANDROID_SERIAL if more than one device is connected.
set -eu

port=${1:-7789}
if [[ ! "$port" =~ ^[1-9][0-9]{0,4}$ ]] || ((port > 65535)); then
  echo '用法: android-usb.sh [本机 hub 端口]' >&2
  exit 2
fi
adb_bin=$(command -v adb || true)
if [[ -z "$adb_bin" ]]; then
  adb_bin="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}/platform-tools/adb"
fi
if [[ ! -x "$adb_bin" ]]; then
  echo '未找到 adb，请安装 Android SDK Platform-Tools。' >&2
  exit 1
fi
if ! "$adb_bin" get-state 2>/dev/null | grep -qx device; then
  echo '请用 USB 连接并授权一台 Android 设备。多台设备可用 ANDROID_SERIAL 指定。' >&2
  exit 1
fi
url="http://127.0.0.1:$port"
info=$(curl --noproxy '*' -fsS --max-time 5 "$url/api/device/info") || {
  echo "无法读取 $url 的设备接口，请检查服务和认证配置。" >&2
  exit 1
}
python3 -c '
import json, sys
d = json.load(sys.stdin)
if not (d.get("stream") and d.get("ingest")):
    sys.exit("请先在 hub 开启 device.enabled 并关闭 push.disabled。")
' <<< "$info"

# adb reverse is lost on disconnect. Never redirect an existing mapping.
target="tcp:$port"
mapping=$("$adb_bin" reverse --list | awk -v p="$target" '$2==p {print $3}')
if [[ -n "$mapping" && "$mapping" != "$target" ]]; then
  echo "手机端口 $port 已转发到其他服务，已保留原映射。" >&2
  exit 1
fi
if [[ -z "$mapping" ]]; then
  "$adb_bin" reverse --no-rebind "$target" "$target" >/dev/null
fi
echo "USB 已连接。Android 的 hub 地址为 $url，地址已正确时刷新即可。"
echo "断开 USB 后需要重新运行本脚本。手动断开可执行 adb reverse --remove $target。"
