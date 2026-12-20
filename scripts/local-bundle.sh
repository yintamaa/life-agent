#!/bin/sh
# Package a fresh allowlist only. Never zip the user's working directory.
set -eu
os=$(uname -s)
case "$os" in
  Darwin) launch=Start.command ;;
  Linux) launch=start.sh ;;
  *) echo "需要 macOS 或 Linux" >&2; exit 1 ;;
esac
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
name="life-agent-$os-$(uname -m)"
dir="$tmp/$name"
mkdir -p "$dir/bin"
cp bin/lifeagent "$dir/bin/"
git show HEAD:config.example.yaml > "$dir/config.example.yaml"
cat > "$dir/$launch" <<'LAUNCH'
#!/bin/sh
set -eu
cd "$(dirname "$0")"
umask 077
./bin/lifeagent init
echo "请打开下方 listening 日志中的地址。按 Ctrl+C 停止。"
if [ "${LIFEAGENT_NO_OPEN:-}" != 1 ]; then set -- -open; else set --; fi
exec ./bin/lifeagent -config config.yaml "$@"
LAUNCH
chmod 755 "$dir/$launch"
if [ "$os" = Darwin ]; then
  cp scripts/connect-project.command "$dir/连接项目.command"
  chmod 755 "$dir/连接项目.command"
fi
cat > "$dir/README.txt" <<TXT
解压至自己的可写目录。首次启动前请确认本机没有其他 Hub 占用 7788 端口。
在终端进入本目录并运行 ./$launch ，Mac 也可以双击 Start.command。
未自动打开时，请在浏览器打开 http://127.0.0.1:7788/?ui=2#/today
默认只监听本机，不连接外部账号。首次运行会创建 config.yaml，后续沿用配置。
手机和电脑连接同一个 Wi-Fi。在电脑工作台右上角点「设备配对 → 生成配对码」，用 Android App 扫码或输入 12 位码，再回电脑确认。
本机 Node 默认接入本机 Hub。在「设备配对 → 这台电脑的 Node」可以连接另一台电脑的 Hub。
默认工作台想用 AI？Mac 双击「连接项目.command」，选择已登录的工具和已有提交的 Git 项目文件夹。
也可以从本目录运行 ./bin/lifeagent -open -agent codex -project "/项目根目录"
项目会在 7791 端口另开工作台，和原来的待办、消息分开保存。下次用同一工具和文件夹继续。
已有配置按设置中的接入指南调整。升级前请停止服务并备份 config.yaml 和 data。
本机测试包，未经公证。只运行自己信任的构建。不要分享已经启动过的目录。
TXT
(cd "$tmp" && zip -qr "$name.zip" "$name")
mv "$tmp/$name.zip" "bin/$name.zip"
echo "bin/$name.zip"
