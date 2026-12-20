#!/bin/sh
# macOS helper packaged alongside Start.command.
set -eu
cd "$(dirname "$0")"
umask 077
export PATH="$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin"
set --
choice=$(/usr/bin/osascript <<'APPLESCRIPT'
set chosen to choose from list {"Codex", "Claude Code", "Antigravity", "T3 Code", "TRAE CLI"} with prompt "选一个已在这台 Mac 上登录的命令行工具" default items {"Codex"}
if chosen is false then return ""
return item 1 of chosen
APPLESCRIPT
)
case "$choice" in
  "Codex") tool=codex ;;
  "Claude Code") tool=claude ;;
  "Antigravity") tool=agy ;;
  "TRAE CLI") tool=traecli ;;
  "T3 Code")
    tool=t3
    model=$(/usr/bin/osascript -e 'text returned of (display dialog "请先启动 T3 Code，输入其中已启用的 Codex 模型 ID。任务会登记项目，沿用 T3 权限。" default answer "")') || exit 1
    [ -n "$model" ] || exit 1
    set -- -t3-model "$model" ;;
  *) exit 0 ;;
esac
project=$(/usr/bin/osascript -e 'POSIX path of (choose folder with prompt "选择允许 AI 处理的 Git 项目文件夹（至少有一次提交）。项目会在单独的工作台打开。")') || exit 1
[ -n "$project" ] || exit 1
./bin/lifeagent init
exec ./bin/lifeagent -open -agent "$tool" -project "$project" "$@"
