#!/bin/sh
# Run from the Moki root with a local checkout of github.com/nwverse/persona.
set -eu
rev=adb7866e8abf66e5e0380132ccdaf3a3e0a098e8
esbuild="$PWD/web/node_modules/.pnpm/esbuild@0.21.5/node_modules/esbuild/bin/esbuild"
out="$PWD/internal/node/agyacp"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git -C "${1:-../persona}" archive "$rev" LICENSE integrations/antigravity integrations/runtime-sdk > "$tmp/src.tar"
cd "$tmp"
tar xf src.tar
# Only change host identity in the pinned source. Keep protocol names intact.
node <<'JS'
const fs = require("node:fs");
const file = "integrations/antigravity/lib/acp.js";
let source = fs.readFileSync(file, "utf8");
for (const [from, to] of [
  ['clientInfo:{name:"persona",', 'clientInfo:{name:"moki",title:"Moki",'],
  ['"persona-agy-"', '"moki-agy-"'],
  ['".persona-owner"', '".moki-owner"'],
  ['"persona-usage-agy-"', '"moki-usage-agy-"'],
  ["could not load Persona tools", "could not load MCP tools"],
]) {
  if (source.split(from).length !== 2) throw new Error("Check upstream ACP identity: " + from);
  source = source.replace(from, to);
}
fs.writeFileSync(file, source);
JS
cat >entry.mjs <<'JS'
export { AgyAcpClient } from './integrations/antigravity/lib/acp.js';
export { PromptSession } from './integrations/antigravity/lib/prompt-session.js';
export { mapPermissionToolCall, mapElicitationRequest, mapElicitationAnswer } from "./integrations/antigravity/lib/map.js";
JS
"$esbuild" entry.mjs --bundle --platform=node --format=esm --target=node22 --outfile="$out/acp.mjs" \
  --banner:js="// Generated from nwverse/persona $rev (MIT, see LICENSE). Run vendor.sh to regenerate."
cp LICENSE "$out/LICENSE"
