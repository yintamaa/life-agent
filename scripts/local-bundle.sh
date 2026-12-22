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
cat > "$dir/README.txt" <<TXT
解压至自己的可写目录。首次启动前请确认本机没有其他 Hub 占用 7788 端口。
在终端进入本目录并运行 ./$launch ，Mac 也可以双击 Start.command。
未自动打开时，请在浏览器打开 http://127.0.0.1:7788/?ui=2#/today
默认只监听本机，不连接外部账号。首次运行会创建 config.yaml，后续沿用配置。
要使用已登录的 Codex，可在第一次启动前先运行下方命令，替换为自己的 Git 项目。
./bin/lifeagent init -agent codex -project "/可信项目根目录"

已经启动过且默认配置未改过？无需编辑 YAML。先安装并登录工具。
等任务结束，在原终端按 Ctrl+C 停止原工作台。在解压目录运行下方命令，
替换为可信且已有提交的 Git 根目录。codex 可换成 claude 或 agy。
./bin/lifeagent -open -agent codex -project "/项目根目录"
每个项目和工具组合使用独立数据。重复命令继续，停止后用 ./$launch 返回原工作台。
已有自定义配置请按设置 → 接入指南手工接入。

端口占用时，只停止确认属于自己的原工作台。其他程序或来源不明时不要停止它。
确认该项目工作台未运行后，核对日志中 data/local-…/config.yaml 的项目和工具，
只将这份独立配置的 listen 改为本机空闲端口（例如 127.0.0.1:7790），不要改默认 config.yaml。
用日志中的实际路径替换下面的路径，以后也用这条命令启动：
./bin/lifeagent -open -config "data/local-…/config.yaml"

升级前请停止服务并备份 config.yaml 和 data。
本机测试包，未经公证。只运行自己信任的构建。不要分享已经启动过的目录。
TXT
(cd "$tmp" && zip -qr "$name.zip" "$name")
mv "$tmp/$name.zip" "bin/$name.zip"
echo "bin/$name.zip"
