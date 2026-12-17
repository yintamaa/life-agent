#!/bin/sh
# Install an audited snapshot, not a symlink to a mutable working tree.
set -eu
umask 077
cd "$(dirname "$0")"
target="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/life-agent-input"
if test -e "$target" || test -L "$target"; then
  echo "已有 $target，未覆盖。请核对已安装版本。" >&2
  exit 1
fi
mkdir -p "$(dirname "$target")"
mkdir "$target"
cp -R .claude-plugin hooks LICENSE "$target/"
echo "已安装 life-agent-input，新 Claude Code 会话将自动加载。"
