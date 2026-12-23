#!/usr/bin/env bash
# Only run against a trusted checkout. This builds and executes upstream code.
set -euo pipefail
cd "$(dirname "$0")/.."
# Prefer the public monorepo. Never execute a different checkout when a path is supplied.
checkout=${1:-../persona}
if [[ $# -eq 0 && ! -f "$checkout/extensions/larkx/persona-extension.json" ]]; then
  checkout=../persona-extensions
fi
if [[ ! -f "$checkout/extensions/larkx/persona-extension.json" ]]; then
  echo '请先检出 https://github.com/nwverse/persona，并指定已审核的检出目录' >&2
  exit 1
fi
repo="$(cd "$checkout" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
pkg="$work/feishu-sidebar"
mkdir -p "$pkg/bin"
cp "$repo/extensions/feishu-sidebar/persona-extension.json" "$pkg/"
go -C "$repo/extensions/feishu-sidebar" build -mod=readonly -o "$pkg/bin/feishu-sidebar-$(go env GOOS)-$(go env GOARCH)" .
go build -o "$work/lifeagent" ./cmd/lifeagent
settings='{"hub_url":"https://demo.example.org"}'
"$work/lifeagent" extension check -settings "$settings" "$pkg" | grep -F '"name": "feishu_sidebar_link"'
"$work/lifeagent" extension tool -settings "$settings" "$pkg" feishu_sidebar_link '{"path":"/"}' | grep -F 'https://applink.feishu.cn/client/web_url/open?' | grep -F 'demo.example.org'
"$work/lifeagent" extension inspect "$repo/extensions/larkx" | grep -F '"id": "larkx"'
LIFEAGENT_TEST_LARKX="$repo/extensions/larkx" go test -v -count=1 ./internal/extension -run '^TestOriginalLarkx$'
python3 scripts/test-larkx-messages.py "$work/lifeagent" "$repo/extensions/larkx"
python3 scripts/test-larkx-messages.py "$work/lifeagent" "$repo/extensions/larkx" --qr
