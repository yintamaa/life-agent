#!/bin/sh
# Package a fresh allowlist only. Never zip the user's working directory.
set -eu
os=$(uname -s)
case "$os" in
  Darwin) launch=Start.command ;;
  Linux) launch=start.sh ;;
  *) echo "需要 macOS 或 Linux" >&2; exit 1 ;;
esac
tmp=$(mktemp -d "${TMPDIR:-/tmp}/moki.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
name="life-agent-$os-$(uname -m)"
dir="$tmp/$name"
mkdir -p "$dir/bin"
cp bin/lifeagent "$dir/bin/"
git show HEAD:config.example.yaml > "$dir/config.example.yaml"
mkdir -p "$dir/docs"
git show HEAD:docs/workflow-meego.json > "$dir/docs/workflow-meego.json"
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
未自动打开时，请在浏览器打开 http://127.0.0.1:7788/#/today
工作台网页默认只监听本机。首次运行会创建 config.yaml，后续沿用配置。
在「会话」中按标题或工具名查找本机的 agy、Claude Code 和 Codex 原窗口及历史。
支持直连的窗口默认可以从工作台和已授权手机操作，沿用原进程权限。
在本目录运行 ./bin/lifeagent agy-shell --help，按说明一次设置后，在新终端直接输入 agy 就能配对。
未配对窗口请先等本轮结束并退出 agy，再从新终端的原目录用工作台「如何接入」里的命令续聊。
仅查看请设 node.outside.control 为 false，关闭发现请设 node.outside.disabled 为 true。新版会自动重读，首次迁移见下方说明。
手机和电脑节点使用单独的加密直连端口。局域网默认可以发现本机的随机标记。要停止公告，打开「设备配对」点「隐藏本机」。
两端使用同一 Tailscale 账号时，在手边的电脑或手机上选中自己的电脑，点「确认连接」即可。
使用局域网时，在电脑点「生成配对码」，用 Android 或 iOS App 扫码或输入 12 位码，回电脑核对数字。
新版客户端自动尝试局域网、Tailscale 和已配置的公网中继。跨网也能输入 9 位匹配码和中继地址。
电脑「设备配对」和 App「手机设置」可分别查看连接状态。
可选工具的公开安装来源见 https://github.com/yintamaa/moki-xiaoci/blob/main/docs/knowledge/public-dependencies.md
飞书项目使用官方 meegle，默认不启用。只读清单位于 docs/workflow-meego.json，GitHub 发布需要另外配置。
Android 安装包见设备配对页。iPhone 需从 Xcode 安装，步骤见 https://github.com/yintamaa/moki-xiaoci/blob/main/docs/ios.md
普通会话可在输入区选择思考等级。电脑点「查找会话 → 会话动态」，手机点「会话 → 会话动态」查看回复、审批和失败提醒，无需授权手机采集。
「消息」显示已接入的聊天、邮件和通知。以前使用过飞书，可以在「消息 → 渠道管理」核对状态和恢复方法。
本机 Node 默认接入本机 Hub。在「设备配对 → 本机接任务」可以连接另一台电脑的 Hub。
在「新建会话 → 选择工作区」选本机或已配对的电脑。点「添加工作区」浏览目录或新建项目，再选工具发送。
想另开一个工作台？Mac 双击「连接项目.command」，选择已登录的工具和已有提交的 Git 项目文件夹。
也可以从本目录运行 ./bin/lifeagent -open -agent codex -project "/项目根目录"
项目会在 7791 端口另开工作台，和原来的待办、消息分开保存。下次用同一工具和文件夹继续。
已有配置可参考「设置 → 配置说明」。首次从不支持节点热加载的旧版迁移前，等任务、待发、审批和配对结束，正常停机并备份 config.yaml 和 data。
之后在原安装目录执行 ./bin/lifeagent hub status-node，查看接单版本 current、仍在收尾的版本 draining 和配置错误 config_error。
保存并发数、审批等待时长、工具路径、模型、外部会话的发现、历史和直连开关会自动重读。也可运行 ./bin/lifeagent hub reload。
更新程序先保留旧文件，把新程序原子替换到原安装路径，再运行 ./bin/lifeagent hub upgrade-node。新任务使用新版本，旧任务和审批继续。用 ./bin/lifeagent hub rollback-node 回退执行器。
只更新 Hub 时，先运行 ./bin/lifeagent hub status 核对进程。保留旧程序，将新包的 bin/lifeagent 原子替换到原安装目录，再在原目录运行 ./bin/lifeagent hub upgrade。
本机执行任务继续，页面和手机连接会短暂重连。本次运行可用 ./bin/lifeagent hub rollback 回退 Hub。回退不改磁盘文件，完整启动前要核对安装版本。
本机测试包，未经公证。只运行自己信任的构建。不要分享已经启动过的目录。
TXT
(cd "$tmp" && zip -qr "$name.zip" "$name")
mv "$tmp/$name.zip" "bin/$name.zip"
echo "bin/$name.zip"
