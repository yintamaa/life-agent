#!/bin/sh
# Run from the Life Agent root with a local checkout of github.com/nwverse/persona.
set -eu
rev=adb7866e8abf66e5e0380132ccdaf3a3e0a098e8
esbuild="$PWD/web/node_modules/.pnpm/esbuild@0.21.5/node_modules/esbuild/bin/esbuild"
out="$PWD/internal/node/agyacp"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git -C "${1:-../persona}" archive "$rev" LICENSE integrations/antigravity integrations/runtime-sdk > "$tmp/src.tar"
cd "$tmp"
tar xf src.tar
cat >entry.mjs <<'JS'
export { AgyAcpClient } from './integrations/antigravity/lib/acp.js';
export { PromptSession } from './integrations/antigravity/lib/prompt-session.js';
export { mapPermissionToolCall, mapElicitationRequest, mapElicitationAnswer } from "./integrations/antigravity/lib/map.js";
JS
"$esbuild" entry.mjs --bundle --platform=node --format=esm --target=node22 --outfile="$out/persona.mjs" \
  --banner:js="// Generated from nwverse/persona $rev (MIT, see LICENSE). Run vendor.sh to regenerate."
cp LICENSE "$out/LICENSE"
