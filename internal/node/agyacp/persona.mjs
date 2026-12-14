// Generated from nwverse/persona adb7866e8abf66e5e0380132ccdaf3a3e0a098e8 (MIT, see LICENSE). Run vendor.sh to regenerate.

// integrations/antigravity/lib/errors.js
var S = /\bauth(?:entication)?[ _-]required\b/i;
function b(r) {
  if (!r || typeof r != "object") return false;
  const e = r;
  return [e.code, e.message, e.data?.code, e.data?.reason, e.data?.error?.code].some((n) => typeof n == "string" && S.test(n));
}
var D = { failed: "Native Antigravity authentication refresh failed. Sign in with the CLI before retrying.", timeout: "Native Antigravity authentication refresh timed out. Sign in with the CLI before retrying.", cooldown: "Native Antigravity authentication refresh is cooling down after a failed attempt. Try again later.", paused: "Native Antigravity automatic sign-in recovery is paused after a failed interactive attempt. Sign in with the CLI, or let the network recover; a completed conversation or a new CLI sign-in resumes it.", retry_exhausted: "Native Antigravity still requires authentication after refresh. Sign in with the CLI before retrying.", prompt_started: "Antigravity requires authentication after prompt activity. The prompt was not replayed.", connection_changed: "Antigravity connection changed during authentication refresh. The request was not replayed.", cancelled: "Antigravity prompt was cancelled during authentication refresh. The prompt was not replayed." };
function C(r) {
  return Object.assign(new Error(D[r]), { code: "auth_required", authRecovery: r, noPromptReplay: true });
}

// integrations/antigravity/lib/models.js
import { execFile } from "node:child_process";
import { promisify, stripVTControlCharacters } from "node:util";

// integrations/antigravity/lib/sign-in.js
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
var FORCE_FILE_TOKEN_STORAGE = "AGY_CLI_FORCE_FILE_TOKEN_STORAGE";
function fileSignInEnv(env = process.env) {
  if (env[FORCE_FILE_TOKEN_STORAGE] !== void 0) return {};
  const agyDir = env.ANTIGRAVITY_CLI_CONFIG_DIR || join(env.HOME || homedir(), ".gemini", "antigravity-cli");
  return existsSync(join(agyDir, "antigravity-oauth-token")) ? { [FORCE_FILE_TOKEN_STORAGE]: "1" } : {};
}

// integrations/antigravity/lib/models.js
var run = promisify(execFile);
var EFFORTS = ["low", "medium", "high", "xhigh", "max"];
var EFFORT_SUFFIX = new RegExp(`-(${EFFORTS.join("|")})$`);

// integrations/antigravity/lib/pool.js
var NATIVE_UNSET = ["GEMINI_API_KEY", "GOOGLE_GEMINI_BASE_URL", "PERSONA_AGY_MODEL_PROVIDER"];
function profileIdOf(channelId) {
  const id = /^agy@([a-z0-9][a-z0-9_-]{0,31})$/.exec(channelId)?.[1];
  return id && id !== "native" && id !== "default" ? id : void 0;
}
var NativeOAuthRecovery = class {
  constructor({ timeoutMs = 15e3, cooldownMs = 6e4, now = Date.now } = {}) {
    this.timeoutMs = timeoutMs, this.cooldownMs = cooldownMs, this.now = now, this.generation = 0, this.retryAt = 0, this.flight = null, this.paused = false, this.pauseReason = "";
  }
  fail(reason, log) {
    this.paused = true, this.pauseReason = reason, this.retryAt = this.now() + this.cooldownMs, log(JSON.stringify({ event: "agy_native_auth_refresh", outcome: reason, paused: true, cooldownMs: this.cooldownMs }));
    return C(reason);
  }
  resume(reason) {
    if (!this.paused) return false;
    this.paused = false, this.pauseReason = "", this.retryAt = 0;
    return true;
  }
  async refresh(generation, authenticate, log) {
    while (this.flight) {
      const p = this.flight;
      try {
        return await p;
      } catch (error) {
        if (error?.authRecovery !== "connection_changed") throw error;
        if (this.flight === p) this.flight = null;
      }
    }
    if (this.paused) throw log(JSON.stringify({ event: "agy_native_auth_refresh", outcome: "paused", reason: this.pauseReason })), C("paused");
    if (this.now() < this.retryAt) throw log(JSON.stringify({ event: "agy_native_auth_refresh", outcome: "cooldown" })), C("cooldown");
    if (generation !== this.generation) return;
    const f = (async () => {
      log(JSON.stringify({ event: "agy_native_auth_refresh", outcome: "started", timeoutMs: this.timeoutMs }));
      try {
        await authenticate(this.timeoutMs), this.generation++, this.retryAt = 0, this.paused = false, this.pauseReason = "", log(JSON.stringify({ event: "agy_native_auth_refresh", outcome: "succeeded" }));
      } catch (error) {
        if (error?.authRecovery === "connection_changed") {
          log(JSON.stringify({ event: "agy_native_auth_refresh", outcome: "connection_changed" }));
          throw error;
        }
        throw this.fail(error?.acpTimeout ? "timeout" : "failed", log);
      }
    })();
    this.flight = f;
    try {
      return await f;
    } finally {
      if (this.flight === f) this.flight = null;
    }
  }
};
function hasProviderEnv(spec) {
  return NATIVE_UNSET.some((key) => spec.env?.[key] != null && String(spec.env[key]).trim());
}
function isNativeOAuthChannel(spec) {
  if (spec?.authMode !== "oauth" || spec.keyMode || hasProviderEnv(spec)) return false;
  if (spec.id === "native") return true;
  const profile = profileIdOf(spec.id);
  return !!profile && spec.env?.PERSONA_AGY_PROFILE === profile && spec.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === "1";
}

// integrations/runtime-sdk/lib/wire.js
var RpcError = class extends Error {
  constructor(message, code, data) {
    super(message), this.name = "RpcError", code !== void 0 && (this.code = code), data !== void 0 && (this.data = data);
  }
};

// integrations/runtime-sdk/lib/compat.js
import { lstatSync, statSync } from "node:fs";
import { join as join2 } from "node:path";
var LEGACY_ROOT = ".jarvis";
var LEGACY_PREFIX = "JARVIS_";
var PACKAGES = { "persona-dsh-runtime": "jarvis-dsh-runtime", "persona-pi-runtime": "jarvis-pi-runtime", "persona-paseo-runtime": "jarvis-paseo-runtime" };
function legacyEnvName(name) {
  return LEGACY_PREFIX + name.slice(8);
}
function wirePackageName(name) {
  return PACKAGES[name] ?? name;
}
function addPackageAliases(packages) {
  for (const [canonical, legacy] of Object.entries(PACKAGES)) packages[legacy] = packages[canonical];
  return packages;
}
function defaultStateRoot(home) {
  const canonical = join2(home, ".persona"), legacy = join2(home, LEGACY_ROOT), present = (p) => {
    try {
      return lstatSync(p), true;
    } catch (err) {
      if (err.code === "ENOENT") return false;
      throw err;
    }
  }, hasCanonical = present(canonical), hasLegacy = present(legacy);
  if (hasCanonical && hasLegacy) {
    const a = statSync(canonical), b3 = statSync(legacy);
    if (a.dev !== b3.dev || a.ino !== b3.ino) throw new Error("independent state directories exist; set PERSONA_HOME explicitly");
  }
  return !hasCanonical && hasLegacy ? legacy : canonical;
}
var MCP_SERVER_NAMES = ["persona", "jarvis"];
var CONTEXT_PATTERN = "(?:persona|jarvis)-context";
var LEAD_CONTEXT_RE = new RegExp("^\\s*<" + CONTEXT_PATTERN + "\\b([^>]*)>([\\s\\S]*?)</" + CONTEXT_PATTERN + ">\\s*");
var CONTEXT_OPEN_RE = new RegExp("^<" + CONTEXT_PATTERN + "\\b[^>]*>", "i");
var CONTEXT_TAG_RE = new RegExp("<" + CONTEXT_PATTERN + "\\b[^>]*>|</" + CONTEXT_PATTERN + "\\s*>", "gi");
var SNAPSHOT_END_RE = /^\s*<\/(?:persona|jarvis)-context>\s*/i;
var CONTEXT_TOKEN_RE = /<(?:persona|jarvis)-context(?:\s+[^<>]*)?>|<\/(?:persona|jarvis)-context\s*>/g;
var VIEW_ERRORS_RE = /<persona-view-errors\b[^>]*>[\s\S]*?<\/persona-view-errors>\s*/g;
function findContextBlocks(s) {
  if (typeof s != "string" || !s.includes("-context")) return [];
  const toks = [];
  let hasClose = false;
  CONTEXT_TOKEN_RE.lastIndex = 0;
  for (let m = CONTEXT_TOKEN_RE.exec(s); m; m = CONTEXT_TOKEN_RE.exec(s)) {
    const tok = m[0], start = m.index, end = start + tok.length;
    if (tok.startsWith("</")) {
      toks.push({ start, end, close: true, attrs: "", name: tok.slice(2, -1).trim() });
      hasClose = true;
      continue;
    }
    if (tok.endsWith("/>")) continue;
    const ne2 = tok.search(/[\s>]/);
    toks.push({ start, end, close: false, attrs: tok.slice(ne2, tok.length - 1), name: tok.slice(1, ne2) });
  }
  if (!hasClose || toks.length < 2) return [];
  const n = toks.length, bal = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) bal[i + 1] = bal[i] + (toks[i].close ? -1 : 1);
  const match = new Int32Array(n).fill(-1), next = /* @__PURE__ */ new Map();
  let mv = n + 1, mi = -1;
  for (let i = n - 1; i >= 0; i--) {
    if (toks[i].close) {
      const v3 = bal[i + 1];
      next.set(v3, i);
      if (v3 <= mv) {
        mv = v3;
        mi = i;
      }
      continue;
    }
    const ex = next.get(bal[i]);
    match[i] = ex !== void 0 ? ex : mi;
  }
  const out = [];
  for (let i = 0; i < n; ) {
    if (toks[i].close || match[i] < 0) {
      i++;
      continue;
    }
    const j2 = match[i];
    out.push({ start: toks[i].start, openEnd: toks[i].end, closeAt: toks[j2].start, end: toks[j2].end, attrs: toks[i].attrs, name: toks[i].name, closeName: toks[j2].name }), i = j2 + 1;
  }
  return out;
}
function stripSnapshotBlocks(text) {
  if (typeof text != "string") return "";
  const s = text.replace(VIEW_ERRORS_RE, ""), blocks = findContextBlocks(s);
  if (!blocks.length) return s;
  let out = "", prev = 0, changed = false;
  for (const b3 of blocks) if (!b3.attrs.trim() && b3.name === b3.closeName) {
    changed = true, out += s.slice(prev, b3.start);
    let end = b3.end;
    while (end < s.length && /\s/.test(s[end])) end++;
    prev = end;
  }
  return changed ? out + s.slice(prev) : s;
}

// integrations/runtime-sdk/lib/identity.js
import { homedir as homedir2 } from "node:os";
import { basename, dirname, isAbsolute, join as join3, normalize } from "node:path";
function envValue(name, env = process.env) {
  return name = name.startsWith("PERSONA_") ? name : `PERSONA_${name}`, Object.hasOwn(env, name) ? env[name] : env[legacyEnvName(name)];
}
function stateDir(home = homedir2(), env = process.env) {
  const override = envValue("PERSONA_HOME", env);
  return override ? normalize(override === "~" ? home : override.startsWith("~/") ? join3(home, override.slice(2)) : isAbsolute(override) ? override : join3(home, override)) : defaultStateRoot(home);
}

// integrations/runtime-sdk/lib/listen.js
var MAX_MESSAGE = 64 * 1024 * 1024;

// integrations/runtime-sdk/lib/runtime.js
var PHONE_DRIVEN_FOR = 360 * 60 * 1e3;
var RESUME_WAIT = 120 * 1e3;
var SEND_TTL = 10 * 60 * 1e3;
var NEW_NODE_MAX = 10 * 6e4;

// integrations/runtime-sdk/lib/input-clip.js
var inputClipMarker = "zz_persona_clipped";
var jsonLen = (value) => Buffer.byteLength(JSON.stringify(value), "utf8");
var InputClipNode = class {
  constructor(value) {
    this.value = value, this.kind = "", this.key = "", this.keySize = 0, this.kids = [], this.size = 0, this.order = 0, this.active = true, this.index = -1;
  }
  remaining() {
    return this.kids.length;
  }
};
var InputClipTree = class {
  constructor(value) {
    this.arrays = [], this.objects = [], this.order = 0, this.root = this.build(value);
  }
  build(value) {
    const node = new InputClipNode(value);
    if (Array.isArray(value)) {
      node.kind = "[", node.order = this.order++, this.arrays.push(node);
      for (const entry of value) node.kids.push(this.build(entry));
    } else if (value !== null && typeof value == "object") {
      node.kind = "{", node.order = this.order++, this.objects.push(node);
      const keys = Object.keys(value).sort((a, b3) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b3, "utf8")));
      for (const key of keys) {
        const child = this.build(value[key]);
        child.key = key, child.keySize = jsonLen(key), node.kids.push(child);
      }
    } else node.size = jsonLen(value);
    return node;
  }
};
function inputClipSize(node) {
  if (node.kind === "") return node.size;
  let size = 2 + Math.max(0, node.kids.length - 1);
  for (const child of node.kids) size += inputClipSize(child), node.kind === "{" && (size += child.keySize + 1);
  return size;
}
function heapLess(a, b3) {
  return a.remaining() === b3.remaining() ? a.order < b3.order : a.remaining() > b3.remaining();
}
function heapDown(heap, start) {
  let i = start;
  for (; ; ) {
    const left = i * 2 + 1, right = left + 1;
    let best = i;
    if (left < heap.length && heapLess(heap[left], heap[best]) && (best = left), right < heap.length && heapLess(heap[right], heap[best]) && (best = right), best === i) return;
    const node = heap[i];
    heap[i] = heap[best], heap[best] = node, heap[i].index = i, node.index = best, i = best;
  }
}
function heapInit(heap) {
  heap.forEach((node, i) => {
    node.index = i;
  });
  for (let i = Math.floor((heap.length - 2) / 2); i >= 0; i--) heapDown(heap, i);
}
function heapPop(heap) {
  const first = heap[0], last = heap.pop();
  return heap.length > 0 && (heap[0] = last, last.index = 0, heapDown(heap, 0)), first.index = -1, first;
}
function nextInputClipNode(heap) {
  for (; heap.length > 0; ) {
    const node = heap[0];
    if (!node.active) {
      heapPop(heap);
      continue;
    }
    return node.remaining() === 0 ? null : node;
  }
  return null;
}
function deactivateInputClipNode(node) {
  node.active = false;
  for (const child of node.kids) deactivateInputClipNode(child);
}
function dropInputClipTail(heap, node, root) {
  const child = node.kids.pop();
  let saved = inputClipSize(child);
  return node.kind === "{" ? (saved += child.keySize + 1, delete node.value[child.key]) : node.value.pop(), (node === root || node.kids.length > 0) && saved++, deactivateInputClipNode(child), heapDown(heap, node.index), saved;
}
function inputClipNote(originalSize, arrayItems, objectFields, clipNoteFormat2) {
  return `Omitted ${arrayItems} array items and ${objectFields} object fields.${clipNoteFormat2.replace("%d", String(originalSize))}`;
}
function inputClipMarkerValue(originalSize, arrayItems, objectFields, clipNoteFormat2) {
  return { note: inputClipNote(originalSize, arrayItems, objectFields, clipNoteFormat2) };
}
function boundInput(candidate, originalSize, maxInput, clipNoteFormat2) {
  const value = JSON.parse(JSON.stringify(candidate)), tree = new InputClipTree(value), root = tree.root;
  heapInit(tree.arrays), heapInit(tree.objects);
  let markerKey = inputClipMarker;
  for (let suffix = 2; Object.hasOwn(value, markerKey); suffix++) markerKey = `${inputClipMarker}_${suffix}`;
  let arrayItems = 0, objectFields = 0, markerValue = inputClipMarkerValue(originalSize, arrayItems, objectFields, clipNoteFormat2), noteSize = jsonLen(markerValue), size = inputClipSize(root) + jsonLen(markerKey) + 1 + noteSize;
  for (root.kids.length > 0 && size++; size > maxInput; ) {
    const array = nextInputClipNode(tree.arrays);
    if (array !== null) size -= dropInputClipTail(tree.arrays, array, root), arrayItems++;
    else {
      const object = nextInputClipNode(tree.objects);
      if (object === null) break;
      size -= dropInputClipTail(tree.objects, object, root), objectFields++;
    }
    markerValue = inputClipMarkerValue(originalSize, arrayItems, objectFields, clipNoteFormat2);
    const nextSize = jsonLen(markerValue);
    size += nextSize - noteSize, noteSize = nextSize;
  }
  return value[markerKey] = markerValue, value;
}

// integrations/runtime-sdk/lib/items.js
var PAGE_TEXT = 24 * 1024;
var PAGE_REPLY = 48 * 1024;
var PAGE_OUTPUT = 4 * 1024;
var MAX_INPUT = 24 * 1024;
var clipNoteFormat = `
\u2026\uFF08\u5DF2\u622A\u65AD\uFF0C\u5171 %d \u5B57\u8282\uFF09`;
function clipTo(s, n, note = clipNoteFormat) {
  const buf = Buffer.from(s, "utf8");
  if (buf.length <= n) return s;
  let end = n;
  for (; end > 0 && (buf[end] & 192) === 128; ) end--;
  return buf.subarray(0, end).toString("utf8") + note.replace("%d", String(buf.length));
}
var minInputShare = 256;
var clipNoteRoom = 48;
function jsonLen2(value) {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}
function mapStrings(value, f) {
  return typeof value == "string" ? f(value) : Array.isArray(value) ? value.map((v3) => mapStrings(v3, f)) : value !== null && typeof value == "object" ? Object.fromEntries(Object.entries(value).map(([k3, v3]) => [k3, mapStrings(v3, f)])) : value;
}
function clipIfShorter(s, n) {
  const size = Buffer.byteLength(s, "utf8");
  if (size <= n) return s;
  const clipped = clipTo(s, n);
  return size > n + clipNoteRoom || jsonLen2(clipped) < jsonLen2(s) ? clipped : s;
}
function clipInput(input) {
  if (input === null || typeof input != "object" || Array.isArray(input)) return input;
  const originalSize = jsonLen2(input);
  if (originalSize <= MAX_INPUT) return input;
  const out = mapStrings(input, (s) => clipTo(s, MAX_INPUT / 2)), size = jsonLen2(out);
  if (size <= MAX_INPUT) return out;
  let long = 0, kept = 0;
  const rest = jsonLen2(mapStrings(input, (s) => {
    const bytes = Buffer.byteLength(s, "utf8");
    return bytes <= minInputShare ? s : (long++, kept += Math.min(bytes, MAX_INPUT / 2), "");
  }));
  if (long === 0) return boundInput(out, originalSize, MAX_INPUT, clipNoteFormat);
  let share = Math.trunc((MAX_INPUT - rest) * kept / (size - rest) / long);
  share = Math.min(Math.max(share - clipNoteRoom, minInputShare), MAX_INPUT / 2);
  const clipped = mapStrings(input, (s) => clipIfShorter(s, share));
  return jsonLen2(clipped) <= MAX_INPUT ? clipped : boundInput(clipped, originalSize, MAX_INPUT, clipNoteFormat);
}
var APP_TOOLS = { bash: "Bash", read: "Read", write: "Write", edit: "Edit", multi_edit: "MultiEdit", grep: "Grep", glob: "Glob", ls: "LS", web_fetch: "WebFetch", web_search: "WebSearch", todo_write: "TodoWrite" };
function appToolName(name, own2 = {}) {
  return own2[name] ?? APP_TOOLS[name] ?? name;
}

// integrations/runtime-sdk/lib/package.js
import { createHash, randomBytes } from "node:crypto";
import { existsSync as existsSync2, lstatSync as lstatSync2, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, rmdirSync, statSync as statSync2, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { basename as basename2, dirname as dirname2, join as join4, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
var PACKAGES2 = addPackageAliases({
  "persona-dsh-runtime": ["dsh/package.json", "dsh/lib/*.js", "runtime-sdk/package.json", "runtime-sdk/index.js", "runtime-sdk/lib/*.js"],
  "persona-pi-runtime": ["pi/package.json", "pi/index.js", "pi/companion.mjs", "pi/lib/*.js", "runtime-sdk/package.json", "runtime-sdk/index.js", "runtime-sdk/lib/*.js"],
  "persona-antigravity-runtime": ["antigravity/package.json", "antigravity/companion.mjs", "antigravity/desktop.mjs", "antigravity/mcp-proxy.mjs", "antigravity/media-guard.mjs", "antigravity/lib/*.js", "runtime-sdk/package.json", "runtime-sdk/index.js", "runtime-sdk/lib/*.js"],
  "persona-opencode-runtime": ["opencode/package.json", "opencode/index.js", "opencode/companion.mjs", "opencode/lib/*.js", "runtime-sdk/package.json", "runtime-sdk/index.js", "runtime-sdk/lib/*.js"],
  "persona-kiro-runtime": ["kiro/package.json", "kiro/companion.mjs", "kiro/lib/*.js", "runtime-sdk/package.json", "runtime-sdk/index.js", "runtime-sdk/lib/*.js"],
  "persona-paseo-runtime": ["paseo/package.json", "paseo/bridge.mjs", "paseo/lib/*.js", "runtime-sdk/package.json", "runtime-sdk/index.js", "runtime-sdk/lib/*.js"]
});
var MAX_SIZE = 8 << 20;
function packageHash(files) {
  const h3 = createHash("sha256");
  for (const f of [...files].sort((a, b3) => a.path < b3.path ? -1 : a.path > b3.path ? 1 : 0)) {
    h3.update(`${f.path}\0${createHash("sha256").update(f.data).digest("hex")}
`);
  }
  return h3.digest("hex");
}
function readShipped(root, patterns) {
  const files = [];
  for (const pattern of patterns) {
    const at = pattern.lastIndexOf("/");
    const dir = at < 0 ? "" : pattern.slice(0, at);
    const base = pattern.slice(at + 1);
    if (!base.includes("*")) {
      const path = join4(root, pattern);
      if (isFile(path)) files.push({ path: pattern, data: readFileSync(path) });
      continue;
    }
    const [prefix, suffix] = base.split("*");
    let names = [];
    try {
      names = readdirSync(join4(root, dir));
    } catch {
      continue;
    }
    for (const n of names.sort()) {
      if (!n.startsWith(prefix) || !n.endsWith(suffix) || n.length < prefix.length + suffix.length) continue;
      const path = join4(root, dir, n);
      if (isFile(path)) files.push({ path: dir ? `${dir}/${n}` : n, data: readFileSync(path) });
    }
  }
  return files;
}
function isFile(path) {
  try {
    return statSync2(path).isFile();
  } catch {
    return false;
  }
}
var HASH_DIR = /^[0-9a-f]{64}$/;
var TEMP_STALE_MS = 24 * 60 * 60 * 1e3;
function selfPackage(url, name, depth = 1) {
  name = wirePackageName(name);
  let root = dirname2(fileURLToPath(url));
  for (let i = 0; i < depth; i++) root = dirname2(root);
  try {
    root = realpathSync(root);
  } catch {
  }
  const hash = packageHash(readShipped(root, PACKAGES2[name] ?? []));
  const rootHash = basename2(root);
  const parent = dirname2(root);
  const storeName = basename2(parent);
  const inStore = HASH_DIR.test(rootHash) && (rootHash === hash || storeName === name || storeName === `${name}-builtin`);
  return { name, root, hash, ...inStore ? { store: parent } : {} };
}

// integrations/antigravity/lib/compat.js
import { basename as basename3, dirname as dirname3, extname, join as join5 } from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";
var legacyDaemonBinOption = ["jar", "visdBin"].join("");
var SOURCE_MCP_PROXY = fileURLToPath2(new URL("../mcp-proxy.mjs", import.meta.url));
var SOURCE_MEDIA_GUARD = fileURLToPath2(new URL("../media-guard.mjs", import.meta.url));
var SOURCE_PACKAGE = selfPackage(import.meta.url, "persona-antigravity-runtime", 2);
function assistantSearchPaths(home) {
  return [.../* @__PURE__ */ new Set([join5(stateDir(home), "assistant", ".bin"), join5(home, ".jarvis", "assistant", ".bin"), join5(home, ".local", "bin")])];
}

// integrations/antigravity/lib/probe.js
import { DatabaseSync } from "node:sqlite";
var INCOMPATIBLE = "agy_incompatible";
var NATIVE_PORT_LINE = /random port at (\d+) for HTTP(?:\r?\n|$)/m;
var NATIVE_METHODS = Object.freeze(["GetCascadeTrajectory", "GetCascadeTrajectorySteps"]);
var SUMMARY_COLUMNS = Object.freeze(["conversation_id", "status", "not_fully_idle", "killed", "step_count", "title", "workspace_uris", "last_modified_time"]);
var STEP_FIELDS = Object.freeze({ step_index: "number", type: "string", source: "string", status: "string", created_at: "string" });
var TRANSCRIPT_WINDOW = 256 * 1024;
function nativePortOf(text) {
  const port = Number(NATIVE_PORT_LINE.exec(text || "")?.[1]);
  return port > 0 && port <= 65535 ? port : 0;
}
function nativeMethodMissing(version, method, status) {
  return Object.assign(new Error(`agy ${version || "(unknown version)"} no longer serves ${method} on its language server (HTTP ${status})`), { code: INCOMPATIBLE });
}

// integrations/antigravity/lib/acp.js
import { spawn as K } from "node:child_process";
import { EventEmitter as Se } from "node:events";
import { createInterface as Ae } from "node:readline";
import { closeSync as X, constants as I, existsSync as $, fstatSync as Q, lstatSync as R, mkdirSync as Ee, mkdtempSync as Z, openSync as ee, readdirSync as te, readFileSync as se, readSync as ie, realpathSync as V, rmSync as F, statSync as W, writeFileSync as U } from "node:fs";
import { tmpdir as B } from "node:os";
import { join as S2, dirname as Pe, delimiter as q, isAbsolute as O, sep as x } from "node:path";
import { request as Re } from "node:http";
var Le = (h3, e) => h3.split(q).map((t) => O(t) ? t : e + x + t).join(q);
var j = (h3, e) => h3 && !O(h3) ? e + x + h3 : h3;
var Ie = "Failed to preload the session's MCP servers";
var xe = 2;
var Me = 15e3;
var re = /* @__PURE__ */ new Set(["session/resume", "session/load", "session/prompt", "session/set_model", "session/set_mode", "session/set_config_option"]);
var v = (h3) => h3?.reason instanceof Error ? h3.reason : new RpcError("request cancelled", "cancelled", { delivered: "none" });
var M = (h3, e) => {
  if (!e) return h3;
  if (e.aborted) return Promise.reject(v(e));
  let t;
  const s = new Promise((i, r) => {
    t = () => r(v(e)), e.addEventListener("abort", t, { once: true });
  });
  return Promise.race([h3, s]).finally(() => e.removeEventListener("abort", t));
};
var oe = (h3) => {
  const e = h3 instanceof Error ? h3.message : typeof h3 == "string" ? h3 : "", t = e.replace(/[\r\n]+/g, " ").trim();
  return t ? t.length > 120 ? `${t.slice(0, 117)}...` : t : "unknown";
};
var Ce = class extends Se {
  constructor(e = {}) {
    super(), this.verifyPersonaMcp = e.verifyPersonaMcp === true, this.beforeStart = e.beforeStart, this.onStartError = e.onStartError, this.startAbort = new AbortController(), this.startFlight = null, this.startFlightState = null, this.startFlights = /* @__PURE__ */ new Set(), this.bin = e.bin || "agy", /[/\\]/.test(this.bin) && !O(this.bin) && (this.bin = process.cwd() + x + this.bin), this.proxy = e.proxy, this.sandbox = e.sandbox, this.env = { ...e.env || {} }, this.unsetEnv = Array.isArray(e.unsetEnv) ? [...e.unsetEnv] : [], this.authMethod = e.authMethod || "", this.channelSpec = e.channelSpec, this.authRecovery = e.authRecovery || new NativeOAuthRecovery(), this.authMethods = [], this.promptAttempts = /* @__PURE__ */ new Set(), this.args = e.args || ["acp"], this.log = e.log || (() => {
    }), this.onPermissionRequest = e.onPermissionRequest || null, this.onElicitationRequest = e.onElicitationRequest || null, this.inbox = e.inbox === true, this.guest = e.guest === true, this.attestedProc = null, this.attestedPid = 0, this.proc = null, this.startedAt = 0, this.ready = false, this.readyPromise = null, this.nextId = 1, this.pending = /* @__PURE__ */ new Map(), this.late = /* @__PURE__ */ new Map(), this.permissionRequests = 0, this.loadedSessions = /* @__PURE__ */ new Map(), this.opSeq = 0, this.sessionInFlight = /* @__PURE__ */ new Map(), this.newSessionInFlight = 0, this.sessionEvictedAt = /* @__PURE__ */ new Map(), this.availableModels = null, this.agentVersion = "", this.supportsAdditionalDirectories = false, this.closed = false, this.closeError = null, this.initTimeoutMs = e.initTimeoutMs ?? 6e4, this.mcpPreloadRetryLimit = Number.isInteger(e.mcpPreloadRetryLimit) && e.mcpPreloadRetryLimit >= 0 ? e.mcpPreloadRetryLimit : xe, this.mcpPreloadRecoveryBudgetMs = Number.isFinite(e.mcpPreloadRecoveryBudgetMs) && e.mcpPreloadRecoveryBudgetMs >= 0 ? Math.floor(e.mcpPreloadRecoveryBudgetMs) : Me, this.killGraceMs = e.killGraceMs ?? 3e3, this.dying = /* @__PURE__ */ new Set(), this.killReasons = /* @__PURE__ */ new WeakMap(), this.nativeLogs = /* @__PURE__ */ new Map(), this.launchCwd = process.cwd();
  }
  async ensureStarted(e = 0, t = null) {
    const s = t && typeof t == "object" && "aborted" in t ? t : t?.signal ?? null;
    if (s?.aborted || (this.proxy && !this.closed && await M(this._checkProxy(), s), s?.aborted)) throw v(s);
    if (this.closed) throw this.closeError || C2();
    const i = () => {
      const a = this.startStage, f = `agy acp startup timed out after ${e}ms`;
      return a === "pool_admission" ? Object.assign(new RpcError(f, "agy_pool_full", { delivered: "none", retryable: true }), { acpTimeout: true }) : a === "cold_start" ? Object.assign(new RpcError(f, "agy_cold_start_timeout", { delivered: "none", retryable: true }), { acpTimeout: true }) : Object.assign(new Error(f), { acpTimeout: true });
    }, r = (a) => {
      if (!(e > 0) && !s) return a;
      let f, y;
      const w = new Promise((g2, _2) => {
        if (s) {
          if (y = () => _2(v(s)), s.aborted) return y();
          s.addEventListener("abort", y, { once: true });
        }
        e > 0 && (f = setTimeout(() => _2(i()), e), f.unref?.());
      });
      return Promise.race([a, w]).finally(() => {
        clearTimeout(f), y && s?.removeEventListener("abort", y);
      });
    }, c = (a, f) => {
      const y = f || {};
      f || a.callers.add(y);
      let w = false, g2, _2, b3;
      const A = (E) => {
        w || (w = true, clearTimeout(g2), _2 && s?.removeEventListener("abort", _2), a.callers.delete(y), E && a.callers.size === 0 && !a.startupAbort.signal.aborted && (this.startFlightState === a && (this.startFlightState = null), a.startupAbort.abort(E)));
      }, L = new Promise((E, pe) => {
        b3 = pe;
      });
      if (s) {
        if (_2 = () => {
          const E = v(s);
          A(E), b3(E);
        }, s.aborted) return _2(), L;
        s.addEventListener("abort", _2, { once: true });
      }
      return e > 0 && (g2 = setTimeout(() => {
        const E = i();
        A(E), b3(E);
      }, e), g2.unref?.()), Promise.race([a.flight, L]).finally(() => A());
    };
    if (this.startFlightState && !this.startFlightState.startupAbort.signal.aborted) return c(this.startFlightState);
    if (this.proc && this.readyPromise && this.startFlights.size === 0) return r(this.readyPromise);
    const n = [...this.startFlights], l = new AbortController(), u = () => l.abort(this.startAbort.signal.reason);
    this.startAbort.signal.aborted ? u() : this.startAbort.signal.addEventListener("abort", u, { once: true });
    const o = {}, p = { startupAbort: l, callers: /* @__PURE__ */ new Set([o]), flight: null }, m = (async () => {
      try {
        if (n.length && await M(Promise.all(n.map((a) => a.catch(() => {
        }))), l.signal), this.closed) throw this.closeError || C2();
        if (l.signal.aborted) throw v(l.signal);
        if (this.proc && this.readyPromise) return await M(this.readyPromise, l.signal);
        if (this.beforeStart && await this.beforeStart(l.signal), this.closed) throw this.closeError || C2();
        if (l.signal.aborted) throw v(l.signal);
        return await (this.readyPromise = this._start(l.signal));
      } catch (a) {
        throw this.onStartError?.(a), a;
      }
    })();
    p.flight = m, this.startFlights.add(m), this.startFlight = m, this.startFlightState = p;
    const d = () => {
      this.startAbort.signal.removeEventListener("abort", u), this.startFlights.delete(m), this.startFlight = [...this.startFlights].at(-1) || null, this.startFlightState === p && (this.startFlightState = null);
    };
    return m.then(d, d), c(p, o);
  }
  _childEnv() {
    const e = this.launchCwd, t = { ...process.env };
    for (const s of this.unsetEnv) delete t[s];
    if (Object.assign(t, this.env, { PATH: Le(this.env.PATH ?? `${assistantSearchPaths(process.env.HOME || "/root").join(q)}${q}${process.env.PATH || ""}`, e) }), profileIdOf(this.channelSpec?.id)) {
      delete t.ANTIGRAVITY_GEMINI_DIR;
      const { HOME: s, ANTIGRAVITY_CLI_CONFIG_DIR: i, PERSONA_AGY_PROFILE: r, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: c } = this.channelSpec.env;
      Object.assign(t, { HOME: s, ANTIGRAVITY_CLI_CONFIG_DIR: i, PERSONA_AGY_PROFILE: r, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: c });
    }
    return t.ANTIGRAVITY_CLI_CONFIG_DIR && !O(t.ANTIGRAVITY_CLI_CONFIG_DIR) && (t.ANTIGRAVITY_CLI_CONFIG_DIR = e + x + t.ANTIGRAVITY_CLI_CONFIG_DIR), Object.assign(t, fileSignInEnv(t));
  }
  async usageCli({ timeoutMs: e = 15e3, signal: t } = {}) {
    if (t?.aborted || (this.proxy && await M(this._checkProxy(), t), t?.aborted)) throw v(t);
    const s = ["usage", "--json"], i = this._childEnv(), r = this.proxy ? this.proxy.command(this.bin, s, i) : { bin: this.bin, args: s, env: i }, c = Z(S2(B(), "persona-usage-agy-")), n = process.platform !== "win32";
    try {
      return await new Promise((l, u) => {
        let o, p, m = false;
        const d = [[], []], a = [0, 0], f = () => {
          try {
            n ? process.kill(-o.pid, "SIGKILL") : o.kill("SIGKILL");
          } catch {
          }
        }, y = (b3) => {
          p ??= b3, f();
        }, w = () => y(v(t)), g2 = (b3) => {
          m || (m = true, clearTimeout(_2), t?.removeEventListener("abort", w), p ? u(p) : l({ code: b3, stdout: Buffer.concat(d[0]).toString("utf8"), stderr: Buffer.concat(d[1]).toString("utf8") }));
        }, _2 = setTimeout(() => y(new Error(`agy usage --json timed out after ${e}ms`)), e);
        try {
          o = K(r.bin, r.args, { cwd: c, env: r.env, stdio: ["ignore", "pipe", "pipe"], detached: n, windowsHide: true });
        } catch (b3) {
          p = b3, g2(null);
          return;
        }
        [o.stdout, o.stderr].forEach((b3, A) => b3.on("data", (L) => {
          a[A] < 1 << 20 && (d[A].push(L), a[A] += L.length);
        })), o.once("exit", () => {
          n && o.pid && f();
        }), o.once("error", (b3) => {
          p ??= b3, o.pid || g2(null);
        }), o.once("close", g2), t?.aborted ? w() : t?.addEventListener("abort", w, { once: true });
      });
    } finally {
      F(c, { recursive: true, force: true });
    }
  }
  async _start(e) {
    if (e?.aborted) throw v(e);
    for (; this.dying.size; ) {
      if (await M(Promise.all([...this.dying]), e), this.closed) throw this.closeError || C2();
      if (e?.aborted) throw v(e);
    }
    const t = this.launchCwd, s = this._childEnv(), i = this.sandbox?.[1], r = i?.startsWith("TMPDIR=") && i.slice(7);
    r && de({ dir: r });
    const c = Z(S2(r || B(), ne)), n = O(c) ? c : t + x + c, l = S2(n, "native.log"), u = { directory: n, file: l };
    le(u);
    let o, p = 0;
    try {
      U(l, "", { mode: 384 }), ce(n, process.pid);
      const [a, ...f] = [...this.sandbox ?? [], this.bin, ...this.args, "--log-file", l], y = this.proxy ? fe(this.proxy.command(a, f, s)) : { bin: a, args: f, env: s };
      u.workspace = Fe(n, this.assistantCwd), p = Date.now(), o = K(y.bin, y.args, { cwd: u.workspace?.path ?? n, stdio: ["pipe", "pipe", "pipe"], env: y.env, windowsHide: true });
    } catch (a) {
      throw this._removeLaunchPaths(u), H(u), a;
    }
    if (le(u, o), o.pid) try {
      ce(n, process.pid, o.pid);
    } catch {
    }
    this.proc = o, this.startedAt = p, this.nativeLogs.set(o, u), this.loadedSessions.clear(), o.on("error", (a) => {
      this.log(`agy acp process error: ${a.message}`), this._forget(o, a), (!o.pid || o.exitCode !== null || o.signalCode !== null) && this._removeNativeLog(o);
    }), Ae({ input: o.stdout, crlfDelay: 1 / 0 }).on("line", (a) => {
      const f = a.trim();
      if (!f) return;
      let y;
      try {
        y = JSON.parse(f);
      } catch {
        return;
      }
      this._onMessage(y, o);
    }), o.stderr.on("data", (a) => {
      if (this.oauthAuthChildren?.has(o)) return;
      const f = String(a).trim();
      f && this.log(`agy acp stderr: ${f}`);
    }), o.stdin.on("error", (a) => {
      this.log(`agy acp stdin error: ${a.message}`), this._forget(o, a) && this._kill(o, "error");
    }), o.on("exit", (a, f) => {
      const y = this.killReasons.get(o) || (a === 0 && !f ? "normal" : "unexpected");
      this.log(`agy acp exited (code=${a}, sig=${f}, reason=${y})`), this._forget(o, new Error(`agy acp exited (${a ?? f})`)), this._removeNativeLog(o);
    }), o.on("close", () => {
      this._removeNativeLog(o);
    }), o.pid && this.emit("process", o.pid);
    const m = () => {
      if (this.closed) throw this.closeError || C2();
      if (e?.aborted) throw v(e);
      if (this.proc !== o) throw new Error("agy acp process changed during startup");
    };
    let d;
    try {
      d = await this._rawCall("initialize", { protocolVersion: 1, clientCapabilities: this.onElicitationRequest ? { elicitation: { form: {}, url: {} } } : {}, clientInfo: { name: "persona", version: "0.1.0" } }, this.initTimeoutMs, e), m(), this.authMethods = Array.isArray(d?.authMethods) ? d.authMethods.filter((a) => typeof a?.id == "string").map((a) => ({ id: a.id })) : [], this.authMethod && Array.isArray(d?.authMethods) && d.authMethods.some((a) => a?.id === this.authMethod) && await this._rawCall("authenticate", { methodId: this.authMethod }, this.initTimeoutMs, e), m();
    } catch (a) {
      throw this._forget(o, a) && this._kill(o, e?.aborted ? "start_aborted" : "error"), a;
    }
    return this.agentVersion = d?.agentInfo?.version || "", this.supportsAdditionalDirectories = !!(d?.agentCapabilities?.sessionCapabilities?.additionalDirectories || d?.agentCapabilities?.session_capabilities?.additionalDirectories), this.ready = true, d;
  }
  _assertInboxAttested() {
    if (!(!this.inbox && !this.guest) && (!this.proc || !this.proc.pid || this.proc !== this.attestedProc || this.proc.pid !== this.attestedPid)) throw new RpcError(this.guest ? "Guest worker must be attested before loading or resuming a session" : "Inbox worker must be attested before loading or resuming a session", this.guest ? "guest_policy_error" : "inbox_policy_error");
  }
  _forget(e, t) {
    if (this.proc !== e) return false;
    this.proc = null, this.startedAt = 0, this.ready = false, this.readyPromise = null, this.attestedProc = null, this.attestedPid = 0, this.loadedSessions.clear(), this.availableModels = null, this.authMethods = [], this.agentVersion = "", this.supportsAdditionalDirectories = false;
    const s = [...this.pending.values()];
    this.pending.clear(), this.late.clear();
    for (const i of s) i.reject(t);
    return this.emit("process", 0), true;
  }
  _kill(e, t = "unknown") {
    e && !this.killReasons.has(e) && this.killReasons.set(e, oe(t));
    try {
      e.stdin?.end();
    } catch {
    }
    if (!e.pid || e.exitCode !== null || e.signalCode !== null) return Promise.resolve();
    const s = new Promise((i) => {
      const r = setTimeout(() => {
        if (!(e.exitCode !== null || e.signalCode !== null)) {
          const c = this.killReasons.get(e) || "unknown";
          this.log(`agy acp did not exit ${this.killGraceMs}ms after SIGTERM (reason=${c}), killing it`);
          try {
            e.kill("SIGKILL");
          } catch {
          }
        }
      }, this.killGraceMs);
      r.unref?.(), e.once("exit", () => {
        clearTimeout(r), i();
      });
      try {
        e.kill("SIGTERM");
      } catch {
      }
    });
    return this.dying.add(s), s.then(() => {
      this.dying.delete(s), this.emit("dyingSettled");
    }), s;
  }
  _send(e) {
    if (this.closed) throw this.closeError || C2();
    if (!this.proc || !this.proc.stdin.writable) throw new Error("agy acp process is not writable");
    this.proc.stdin.write(`${JSON.stringify(e)}
`);
  }
  _reply(e, t) {
    try {
      if (e && e === this.proc && e.stdin.writable) {
        e.stdin.write(`${JSON.stringify(t)}
`);
        return;
      }
      this.log(`agy acp: dropped the answer to request ${t.id}, the agy process that asked is gone`);
    } catch (s) {
      this.log(`agy acp: could not answer request ${t.id}: ${s?.message || s}`);
    }
  }
  _checkProxy() {
    return this._proxyFlight ??= Promise.resolve().then(() => this.proxy.check()).finally(() => {
      this._proxyFlight = null;
    });
  }
  _rawCall(e, t, s = 6e4, i, r, c) {
    if (i?.aborted) return Promise.reject(v(i));
    const n = this.nextId++;
    return new Promise((l, u) => {
      const o = () => {
        clearTimeout(d), i?.removeEventListener("abort", m), this.pending.delete(n);
      }, p = (a) => {
        o(), u(a);
      }, m = () => p(v(i)), d = s > 0 ? setTimeout(() => {
        r && this.late.set(n, r), p(Object.assign(new Error(`agy acp ${e} timed out after ${s}ms`), { acpTimeout: true }));
      }, s) : void 0;
      i?.addEventListener("abort", m, { once: true }), this.pending.set(n, { resolve: (a) => {
        o(), l(a);
      }, reject: p });
      try {
        this._send({ jsonrpc: "2.0", id: n, method: e, params: t }), c?.();
      } catch (a) {
        p(a);
      }
    });
  }
  notify(e, t, s = "") {
    if (e === "session/cancel") {
      this.log(`agy acp: sending session/cancel for ${t?.sessionId} (path=${s || "unspecified"})`);
      for (const i of this.promptAttempts) i.sessionId === t?.sessionId && (i.cancelled = true);
    }
    if (!this.proc || !this.proc.stdin.writable) return false;
    try {
      return this._send({ jsonrpc: "2.0", method: e, params: t }), true;
    } catch (i) {
      return this.log(`agy acp: could not send ${e}: ${i.message}`), false;
    }
  }
  async call(e, t, s = 6e4, i = {}) {
    const r = i?.signal;
    if (r?.aborted || i?.cancelled?.()) throw v(r);
    (this.inbox || this.guest) && re.has(e) && this._assertInboxAttested();
    const c = i?.opSeq ?? ++this.opSeq;
    if (i?.expectedProc) {
      if (this.proxy && !this.closed && await M(this._checkProxy(), r), r?.aborted || i?.cancelled?.()) throw v(r);
      if (this.closed || !this.ready || this.proc !== i.expectedProc) throw i.verifyMcp ? this._mcpUnavailable(e, "session_changed") : v(r);
    } else (this.proxy || !this.proc || !this.ready || this.startFlights.size > 0 || this.closed) && await this.ensureStarted(s, i);
    if (r?.aborted || i?.cancelled?.()) throw v(r);
    (this.inbox || this.guest) && re.has(e) && this._assertInboxAttested();
    const n = this.proc, l = this.authRecovery, u = l.generation, o = e === "session/prompt" ? { sessionId: t?.sessionId, started: false, cancelled: false } : null;
    o && this.promptAttempts.add(o);
    let p = false;
    const m = i?.onSent ? () => {
      p || (p = true, i.onSent());
    } : void 0;
    try {
      for (let d = 0; d < 2; d++) {
        if (r?.aborted || i?.cancelled?.()) throw v(r);
        const a = Date.now();
        try {
          if (i?.verifyMcp) {
            const w = this.loadedSessions.get(t.sessionId), g2 = w ? !this.guest && z(w.mcpReceipt) : "session_changed";
            if (g2) throw this._mcpUnavailable(e, g2);
          }
          const f = i?.prepareParams?.(t, n) ?? t, y = await this._rawCall(e, f, s, i?.keepPendingOnAbort ? void 0 : r, i?.late, m);
          return e === "session/prompt" && !i?.detached?.() && this.authRecovery?.resume && this.authRecovery.resume("prompt-completed"), y;
        } catch (f) {
          if (i?.detached?.()) throw f;
          if (r?.aborted || i?.cancelled?.()) throw v(r);
          if (!b(f) || !this._canRefreshAuth() || !e.startsWith("session/")) throw t?.sessionId && /session[ _-]?not[ _-]?found|invalid[ _-]?session|failed to read session|load it with session\/load/i.test(`${f.code ?? ""} ${f.message} ${JSON.stringify(f.data ?? "")}`) && (this.evictSession(t.sessionId, n, c), f.invalidSession = true), f;
          if (o?.cancelled) throw C("cancelled");
          if (o && (o.started || Date.now() - a > 1e3)) throw this.log(JSON.stringify({ event: "agy_native_auth_refresh", outcome: "prompt_not_replayed" })), C("prompt_started");
          if (d) throw l.fail("retry_exhausted", this.log);
          if (await l.refresh(u, async (y) => {
            if (this.closed || this.proc !== n) throw C("connection_changed");
            this.oauthAuthChildren ??= /* @__PURE__ */ new WeakSet(), this.oauthAuthChildren.add(n);
            try {
              await this._rawCall("authenticate", { methodId: "oauth-personal" }, y);
            } catch (w) {
              throw w?.acpTimeout && this._forget(n, C("timeout")) && this._kill(n, "auth_timeout"), !w?.acpTimeout && (this.closed || this.recycledChildren?.has(n)) ? C("connection_changed") : w;
            }
          }, this.log), r?.aborted || i?.cancelled?.()) throw v(r);
          if (this.closed || this.proc !== n) throw C("connection_changed");
          if (o?.cancelled) throw C("cancelled");
          if (o?.started) throw C("prompt_started");
        }
      }
    } finally {
      o && this.promptAttempts.delete(o);
    }
  }
  _canRefreshAuth() {
    return !this.authMethod && isNativeOAuthChannel(this.channelSpec) && this.authMethods.some((e) => e.id === "oauth-personal");
  }
  _markPromptActivity(e) {
    for (const t of this.promptAttempts) (!e || t.sessionId === e) && (t.started = true);
  }
  _onMessage(e, t) {
    if (t === this.proc && e && typeof e == "object" && !Array.isArray(e)) {
      if (e.id !== void 0 && (e.result !== void 0 || e.error !== void 0)) {
        const s = this.pending.get(e.id);
        if (!s) {
          const i = this.late.get(e.id);
          if (!i) return;
          this.late.delete(e.id), e.error === void 0 && i(e.result);
          return;
        }
        if (e.error) {
          const i = new Error(e.error.message || `ACP error ${e.error.code}`);
          i.code = e.error.code, e.error.data !== void 0 && (i.data = e.error.data), s.reject(i);
        } else s.resolve(e.result);
        return;
      }
      if (e.id !== void 0 && e.method) {
        this._markPromptActivity(e.params?.sessionId), this._onServerRequest(e.id, e.method, e.params, t);
        return;
      }
      e.method === "session/update" && e.params && typeof e.params == "object" && !Array.isArray(e.params) && (this._markPromptActivity(e.params.sessionId), this.recordContextWindow(e.params), this.emit("update", e.params));
    }
  }
  recordContextWindow({ sessionId: e, update: t }) {
    if (!e || t?.sessionUpdate !== "usage_update") return;
    const s = t.size;
    if (!Number.isSafeInteger(s) || s < 0 || s > 2147483647) return;
    const i = this.loadedSessions.get(e);
    (i?.contextWindow ?? 0) !== s && (this.loadedSessions.set(e, { ...i, contextWindow: s }), this.emit("contextWindowChanged", e, s));
  }
  async _onServerRequest(e, t, s, i) {
    if (i !== this.proc) {
      this._reply(i, { jsonrpc: "2.0", id: e, error: { code: -32e3, message: "agy acp process is gone" } });
      return;
    }
    try {
      if (t === "session/request_permission" && this.onPermissionRequest) {
        this.permissionRequests++;
        try {
          const r = await this.onPermissionRequest(s);
          this._reply(i, { jsonrpc: "2.0", id: e, result: r });
        } finally {
          this.permissionRequests--;
        }
        return;
      }
      if (t === "session/request_permission") {
        if (this.inbox || this.guest) {
          this._reply(i, { jsonrpc: "2.0", id: e, result: { outcome: { outcome: "cancelled" } } });
          return;
        }
        const r = Array.isArray(s?.options) ? s.options : [], c = r.find((n) => n?.kind === "allow_once" || n?.kind === "allow_always") || r[0];
        this._reply(i, { jsonrpc: "2.0", id: e, result: c?.optionId ? { outcome: { outcome: "selected", optionId: c.optionId } } : { outcome: { outcome: "cancelled" } } });
        return;
      }
      if (t === "elicitation/create") {
        if (this.onElicitationRequest) {
          this.permissionRequests++;
          try {
            const r = await this.onElicitationRequest(s);
            this._reply(i, { jsonrpc: "2.0", id: e, result: r });
          } finally {
            this.permissionRequests--;
          }
          return;
        }
        this._reply(i, { jsonrpc: "2.0", id: e, result: { action: "cancel" } });
        return;
      }
      this._reply(i, { jsonrpc: "2.0", id: e, error: { code: -32601, message: `Method not found: ${t}` } });
    } catch (r) {
      this._reply(i, { jsonrpc: "2.0", id: e, error: { code: -32e3, message: r?.message || "Internal error" } });
    }
  }
  async listSessions() {
    const e = await this.call("session/list", {}, 2e4);
    return Array.isArray(e?.sessions) ? e.sessions : [];
  }
  _removeNativeLog(e) {
    const t = this.nativeLogs.get(e);
    if (!t) return;
    (this._removeLaunchPaths(t) || (!t.directory || !$(t.directory)) && (!t.workspace || !$(t.workspace.path))) && (this.nativeLogs.delete(e), H(t));
  }
  _removeLaunchPaths(e) {
    return he(e, this.log);
  }
  nativeLog(e = this.proc) {
    const t = this.nativeLogs.get(e)?.file;
    try {
      return t ? se(t, "utf8") : "";
    } catch {
      return "";
    }
  }
  startNative(e = this.proc) {
    const t = this.nativeLogs.get(e);
    if (!(!t || this.nativePort(e))) return t.ready ??= this.call("session/list", {}, 2e4).catch((s) => {
      throw delete t.ready, s;
    });
  }
  nativePort(e = this.proc) {
    const t = this.nativeLogs.get(e);
    if (!t?.port && t?.file) {
      const s = nativePortOf(this.nativeLog(e));
      s && (t.port = s);
    }
    return t?.port;
  }
  async nativeRequest(e, t) {
    (this.inbox || this.guest) && this._assertInboxAttested(), await this.ensureStarted(), (this.inbox || this.guest) && this._assertInboxAttested();
    const s = this.proc, i = this.nativeLogs.get(s), r = () => this.nativePort(s);
    if (!r()) {
      if (!i) throw new Error("Antigravity did not expose its native conversation service");
      await this.startNative(s);
    }
    if (s !== this.proc) throw new Error("Antigravity process changed during the conversation operation");
    const c = r();
    if (!c || c > 65535) throw new Error("Antigravity did not expose its native conversation service");
    const n = JSON.stringify(t);
    return new Promise((l, u) => {
      const o = Re({ hostname: "127.0.0.1", port: c, path: `/exa.language_server_pb.LanguageServerService/${e}`, method: "POST", headers: { "Content-Type": "application/json", "Connect-Protocol-Version": "1", "Content-Length": Buffer.byteLength(n) } }, (p) => {
        const m = [];
        p.on("data", (d) => m.push(d)), p.on("error", u), p.on("end", () => {
          if (s !== this.proc) return u(new Error("Antigravity process changed during the conversation operation"));
          let d;
          try {
            d = JSON.parse(Buffer.concat(m).toString("utf8"));
          } catch (f) {
            return u(p.statusCode === 404 ? nativeMethodMissing(this.agentVersion, e, 404) : p.statusCode === 200 ? f : new Error(`Antigravity conversation service returned ${p.statusCode}`));
          }
          const a = d && typeof d == "object" && !Array.isArray(d) ? d : null;
          if (p.statusCode !== 200) return u(a?.code === "unimplemented" ? nativeMethodMissing(this.agentVersion, e, p.statusCode) : Object.assign(new Error(a?.message || `Antigravity conversation service returned ${p.statusCode}`), { code: a?.code }));
          if (!a) return u(new Error("Antigravity conversation service returned a non-object JSON payload"));
          l(a);
        });
      });
      o.setTimeout(15e3, () => o.destroy(new Error("Antigravity conversation operation timed out"))), o.on("error", u), o.end(n);
    });
  }
  _nativeLogOffset(e = this.proc) {
    const t = this.nativeLogs.get(e)?.file;
    if (!t) return -1;
    try {
      return W(t).size;
    } catch {
      return -1;
    }
  }
  _readNativeLogDelta(e, t) {
    if (!e || t < 0) return "";
    const s = this.nativeLogs.get(e)?.file;
    if (!s) return "";
    let i;
    try {
      i = ee(s, I.O_RDONLY);
      const r = Q(i).size;
      if (r <= t) return "";
      const c = r - t, n = Buffer.allocUnsafe(c);
      let l = 0;
      for (; l < c; ) {
        const u = ie(i, n, l, c - l, t + l);
        if (u <= 0) break;
        l += u;
      }
      return n.subarray(0, l).toString("utf8");
    } catch {
      return "";
    } finally {
      if (i !== void 0) try {
        X(i);
      } catch {
      }
    }
  }
  _sawMcpPreloadTimeout(e, t) {
    return !e || t < 0 ? false : this._readNativeLogDelta(e, t).includes(Ie);
  }
  isSessionLoaded(e) {
    return (this.loadedSessions.get(e)?.loadedAt || 0) > 0;
  }
  hasLoadedSessions() {
    for (const e of this.loadedSessions.values()) if (e?.loadedAt > 0) return true;
    return false;
  }
  _beginSessionOp(e) {
    const t = ++this.opSeq;
    return e ? this.sessionInFlight.set(e, (this.sessionInFlight.get(e) || 0) + 1) : this.newSessionInFlight++, t;
  }
  _endSessionOp(e) {
    if (e) {
      const t = (this.sessionInFlight.get(e) || 0) - 1;
      t > 0 ? this.sessionInFlight.set(e, t) : (this.sessionInFlight.delete(e), this.newSessionInFlight || this.sessionEvictedAt.delete(e));
    } else if (--this.newSessionInFlight <= 0) {
      this.newSessionInFlight = 0;
      for (const t of this.sessionEvictedAt.keys()) this.sessionInFlight.has(t) || this.sessionEvictedAt.delete(t);
    }
  }
  _sessionSeqValid(e, t, s) {
    return !this.closed && this.proc === t && s > (this.sessionEvictedAt.get(e) || 0);
  }
  evictSession(e, t, s) {
    if (!e || t !== void 0 && this.proc !== t) return false;
    const i = this.loadedSessions.get(e);
    return s !== void 0 && (i?.opSeq > s || s <= (this.sessionEvictedAt.get(e) || 0)) ? false : (T(i?.mcpReceipt), this.loadedSessions.delete(e), (this.newSessionInFlight > 0 || this.sessionInFlight.has(e)) && this.sessionEvictedAt.set(e, s ?? ++this.opSeq), true);
  }
  _recordLoadedSession(e, t, s, i, r) {
    if (!this._sessionSeqValid(e, t, s)) return false;
    const c = this.loadedSessions.get(e), n = Math.max(this.startedAt, i), l = c?.loadedAt > 0 ? Math.min(c.loadedAt, n) : n;
    return c?.opSeq > s ? this.loadedSessions.set(e, { ...r, ...c, loadedAt: l }) : (c?.mcpReceipt !== r.mcpReceipt && T(c?.mcpReceipt), this.loadedSessions.set(e, { ...c, ...r, loadedAt: l, opSeq: s })), true;
  }
  _mcpUnavailable(e, t) {
    return this.log(JSON.stringify({ event: "agy_mcp_preload", method: e, outcome: "failed", reason: t })), new RpcError("Antigravity could not load Persona tools. Try again.", "agy_mcp_unavailable", { delivered: "none", retryable: true });
  }
  _prepareMcp(e, t, s) {
    T(s.receipt), s.receipt = void 0, s.child = t, s.offset = e.mcpServers.length ? this._nativeLogOffset(t) : -1;
    const i = this.verifyPersonaMcp && !this.guest && e.mcpServers.find((n) => n.name === "persona");
    if (!i) return e;
    const r = S2(this.nativeLogs.get(t).directory, `mcp-${this.nextId}`);
    try {
      U(r, "", { flag: "wx", mode: 384 });
    } catch {
      throw this._mcpUnavailable("mcp.setup", "receipt_unavailable");
    }
    s.receipt = r;
    const c = [i.args[0], "--receipt", r, ...i.args.slice(1)];
    return { ...e, mcpServers: e.mcpServers.map((n) => n === i ? { ...n, args: c } : n) };
  }
  _mcpPreloadIssue(e) {
    if (this._sawMcpPreloadTimeout(e.child, e.offset)) return "preload_timeout";
    if (e.receipt) return z(e.receipt);
  }
  invalidateMcp(e) {
    T(this.loadedSessions.get(e)?.mcpReceipt);
  }
  async _recoverMcpPreload({ sessionId: e, params: t, originMethod: s, probe: i, seq: r, signal: c, timeoutMs: n, reason: l }) {
    const u = i.child, o = this.mcpPreloadRetryLimit, p = Date.now() + this.mcpPreloadRecoveryBudgetMs, m = t.cwd, d = { ...t, sessionId: e, cwd: m && $(m) ? m : process.env.HOME || "/tmp" };
    for (let a = 1; a <= o; a++) {
      if (c?.aborted) throw v(c);
      if (!this._sessionSeqValid(e, u, r)) {
        l = "session_changed";
        break;
      }
      const f = p - Date.now();
      if (f <= 0) break;
      this.log(JSON.stringify({ event: "agy_mcp_preload", method: s, outcome: "retrying", reason: l, attempt: a }));
      let y;
      try {
        y = await this.call("session/resume", d, Math.min(n || f, f), { signal: c, opSeq: r, expectedProc: u, prepareParams: (w) => this._prepareMcp(w, u, i) });
      } catch (w) {
        if (c?.aborted) throw v(c);
        if (w?.code === "cancelled" && !this._sessionSeqValid(e, u, r)) l = "session_changed";
        else if (w?.acpTimeout) l = "retry_timeout";
        else throw w;
        break;
      }
      if (c?.aborted) throw v(c);
      if (!this._sessionSeqValid(e, u, r)) {
        l = "session_changed";
        break;
      }
      if (l = this._mcpPreloadIssue(i), !l) return this.log(JSON.stringify({ event: "agy_mcp_preload", method: s, outcome: "recovered", attempt: a })), y;
    }
    throw this._mcpUnavailable(s, l);
  }
  async newSession({ cwd: e, mcpServers: t = [], additionalDirectories: s = [] }, { timeoutMs: i = 3e4, signal: r, onLateSession: c } = {}) {
    if (r?.aborted) throw v(r);
    const n = Array.isArray(t) ? t : [];
    if ((this.inbox || this.guest) && n.length > 0) throw new RpcError(this.guest ? "Guest session/new cannot inject MCP servers before attestation" : "Inbox session/new cannot inject MCP servers before attestation", this.guest ? "guest_policy_error" : "inbox_policy_error");
    const l = this._beginSessionOp(), u = {};
    let o, p = false;
    const m = (d) => {
      !d || p || (p = true, this.evictSession(d, u.child, l) && c?.(d));
    };
    try {
      const d = (Array.isArray(s) ? s.filter(Boolean) : []).map((g2) => j(g2, this.launchCwd)), a = { cwd: j(e, this.launchCwd), mcpServers: n, ...d.length ? { additionalDirectories: d } : {} }, f = Date.now(), y = this.call("session/new", a, i, { signal: r, keepPendingOnAbort: true, opSeq: l, prepareParams: (g2, _2) => this._prepareMcp(g2, _2, u), late: (g2) => m(g2?.sessionId) }).then((g2) => (r?.aborted && m(g2?.sessionId), g2));
      if (y.catch(() => {
        r?.aborted && c?.("");
      }), o = await M(y, r), r?.aborted) throw v(r);
      const w = o?.sessionId;
      if (w) {
        let g2 = o;
        if (n.length && !this._sessionSeqValid(w, u.child, l)) throw this._mcpUnavailable("session/new", "session_changed");
        const _2 = this._mcpPreloadIssue(u);
        _2 && (g2 = await this._recoverMcpPreload({ sessionId: w, params: a, originMethod: "session/new", probe: u, seq: l, signal: r, timeoutMs: i, reason: _2 })), this._recordLoadedSession(w, u.child, l, f, { mcpKey: JSON.stringify(n), extraDirsKey: JSON.stringify(d), mcpReceipt: u.receipt }) && g2?.models?.availableModels && (this.availableModels = g2.models.availableModels);
      }
      return o;
    } catch (d) {
      throw m(o?.sessionId), d;
    } finally {
      this.loadedSessions.get(o?.sessionId)?.mcpReceipt !== u.receipt && T(u.receipt), this._endSessionOp();
    }
  }
  async ensureSessionLoaded(e, t, s = [], i = [], r = {}) {
    const c = r?.signal;
    if (c?.aborted) throw v(c);
    (this.inbox || this.guest) && this._assertInboxAttested();
    const n = this._beginSessionOp(e), l = {};
    try {
      if (await this.ensureStarted(0, r), c?.aborted) throw v(c);
      (this.inbox || this.guest) && this._assertInboxAttested();
      const u = Array.isArray(s) ? s : [], o = (Array.isArray(i) ? i.filter(Boolean) : []).map((A) => j(A, this.launchCwd)), p = JSON.stringify(u), m = JSON.stringify(o), d = this.loadedSessions.get(e);
      if (d?.loadedAt > 0 && d.extraDirsKey === m && (u.length ? d.mcpKey === p && (!d.mcpReceipt || !z(d.mcpReceipt)) : d.mcpKey) || !this._sessionSeqValid(e, this.proc, n)) return;
      const a = Date.now(), f = j(t, this.launchCwd), y = { sessionId: e, cwd: f && $(f) ? f : process.env.HOME || "/tmp", mcpServers: u, ...o.length ? { additionalDirectories: o } : {} }, w = 3e4;
      let g2 = await this.call("session/resume", y, w, { ...r, opSeq: n, prepareParams: (A, L) => this._prepareMcp(A, L, l) });
      if (c?.aborted) throw v(c);
      if (u.length && !this._sessionSeqValid(e, l.child, n)) throw this._mcpUnavailable("session/resume", "session_changed");
      const _2 = this._mcpPreloadIssue(l);
      _2 && (g2 = await this._recoverMcpPreload({ sessionId: e, params: y, originMethod: "session/resume", probe: l, seq: n, signal: c, timeoutMs: w, reason: _2 }));
      const b3 = { appliedModel: void 0, appliedMode: void 0, appliedEffort: void 0, appliedOrch: void 0 };
      return this._recordLoadedSession(e, l.child, n, a, { mcpKey: p, extraDirsKey: m, mcpReceipt: l.receipt, ...b3 }) && g2?.models?.availableModels && (this.availableModels = g2.models.availableModels), g2;
    } catch (u) {
      throw l.child && this.evictSession(e, l.child, n), u;
    } finally {
      this.loadedSessions.get(e)?.mcpReceipt !== l.receipt && T(l.receipt), this._endSessionOp(e);
    }
  }
  async setModel(e, t, s = 15e3, i = {}) {
    if (t) return this.call("session/set_model", { sessionId: e, modelId: t }, s, i);
  }
  async setMode(e, t, s = 15e3, i = {}) {
    if (t) try {
      return await this.call("session/set_mode", { sessionId: e, modeId: t }, s, i);
    } catch (r) {
      if (i?.signal?.aborted || r?.code !== -32601 && !/method not found/i.test(r?.message || "")) throw r;
      if (t === "default") return;
      throw Object.assign(new Error(`This Antigravity CLI (agy) is too old to switch to the "${t}" mode: it has no session/set_mode. Please update agy.`), { code: r.code, modeUnsupported: true });
    }
  }
  async setConfigOption(e, t, s, i = {}) {
    if (!(!t || s === void 0 || s === "")) return this.call("session/set_config_option", { sessionId: e, configId: t, value: s }, 15e3, i);
  }
  async prompt(e, t, s) {
    if (this.verifyPersonaMcp) {
      if (s?.signal?.aborted || s?.cancelled?.()) throw v(s?.signal);
      if (!this.proc) throw this._mcpUnavailable("session/prompt", "session_changed");
      s = { ...s, expectedProc: s?.expectedProc ?? this.proc, verifyMcp: true };
    }
    return this.call("session/prompt", { sessionId: e, prompt: t }, 0, s);
  }
  async cancel(e, t = "cancel") {
    this.notify("session/cancel", { sessionId: e }, t);
  }
  async closeSession(e, { noSpawn: t = false } = {}) {
    if (this.evictSession(e), t) {
      if (!this.proc || this.closed) return {};
      try {
        return await this._rawCall("session/close", { sessionId: e }, 1e4);
      } catch (s) {
        if (s?.authRecovery) throw s;
        return {};
      }
    }
    if ((this.inbox || this.guest) && !this.proc) return {};
    try {
      return await this.call("session/close", { sessionId: e }, 1e4);
    } catch (s) {
      if (s?.authRecovery) throw s;
      return {};
    }
  }
  recycle(e = "agy acp recycled", t = false, s) {
    const i = this.proc, r = e instanceof Error ? e : new Error(e);
    return i && (this.recycledChildren ??= /* @__PURE__ */ new WeakSet()).add(i), !i || !this._forget(i, r) ? Promise.resolve() : (t || this.log(`agy acp: replacing the process (${r.message})`), this._kill(i, s ?? e));
  }
  stop(e, t) {
    !this.closeError && e && (this.closeError = e);
    const s = this.closeError || C2();
    this.closeError ? this.startAbort.abort(this.closeError) : this.startAbort.abort(), this.closed = true;
    const i = this.proc;
    return i && (this._forget(i, s), this._kill(i, t ?? (e ? `error:${oe(e)}` : "shutdown"))), Promise.all([...this.dying, ...[...this.startFlights].map((r) => r.catch(() => {
    }))]).then(() => {
      for (const r of [...this.nativeLogs.keys()]) (!r?.pid || r.exitCode !== null || r.signalCode !== null) && this._removeNativeLog(r);
    });
  }
};
function C2() {
  return new Error("agy acp client stopped");
}
var ne = "persona-agy-";
var G = ".persona-owner";
var ke = 7 * 864e5;
var Oe = 256;
var N = /* @__PURE__ */ new Map();
var J = /* @__PURE__ */ new Set();
var ae = false;
function T(h3) {
  if (h3) try {
    F(h3, { force: true });
  } catch {
  }
}
function z(h3) {
  let e;
  if (h3) try {
    e = se(h3, "utf8").trimEnd().split(`
`).at(-1);
  } catch {
  }
  if (["empty_catalog", "discovery_failed", "proxy_exited"].includes(e)) return e;
  const t = Number(e);
  if (!Number.isSafeInteger(t) || t <= 0) return "discovery_unconfirmed";
  if (D2(t)) return "proxy_exited";
}
function D2(h3, e = process.kill) {
  if (!Number.isSafeInteger(h3) || h3 <= 0) return false;
  try {
    return e(h3, 0), false;
  } catch (t) {
    return t?.code === "ESRCH";
  }
}
function ce(h3, e, t) {
  U(S2(h3, G), JSON.stringify(t ? { pid: e, childPid: t } : { pid: e }) + `
`, { flag: I.O_WRONLY | I.O_CREAT | I.O_TRUNC | (I.O_NOFOLLOW || 0), mode: 384 });
}
function Ne(h3, e) {
  let t;
  try {
    t = ee(h3, I.O_RDONLY | (I.O_NOFOLLOW || 0));
    const s = Q(t);
    if (!s.isFile() || s.size <= 0 || s.size > 1024 || e !== void 0 && s.uid !== e) return null;
    const i = Buffer.allocUnsafe(s.size);
    let r = 0;
    for (; r < s.size; ) {
      const c = ie(t, i, r, s.size - r, r);
      if (c <= 0) break;
      r += c;
    }
    return JSON.parse(i.subarray(0, r).toString("utf8"));
  } catch {
    return null;
  } finally {
    if (t !== void 0) try {
      X(t);
    } catch {
    }
  }
}
function he({ directory: h3, workspace: e } = {}, t) {
  let s = true;
  if (h3) try {
    F(h3, { recursive: true, force: true });
  } catch (i) {
    s = false, t?.(`agy acp log cleanup: ${i.message}`);
  }
  if (e) try {
    const i = R(e.path, { throwIfNoEntry: false });
    i?.dev === e.dev && i.ino === e.ino && F(e.path, { recursive: true, force: true });
  } catch (i) {
    s = false, t?.(`agy acp cwd cleanup: ${i.message}`);
  }
  return s;
}
function le(h3, e = null) {
  if (!h3?.directory) return;
  ae || (ae = true, process.on("exit", () => {
    for (const { child: s, paths: i } of [...N.values()]) (!s?.pid || s.exitCode !== null || s.signalCode !== null || D2(s.pid)) && (he(i), H(i));
  }));
  let t = N.get(h3.directory)?.id || "";
  if (!t) try {
    const s = R(h3.directory, { bigint: true });
    t = `${s.dev}:${s.ino}`;
  } catch {
  }
  N.set(h3.directory, { paths: h3, child: e, id: t }), t && J.add(t);
}
function H(h3) {
  const e = h3?.directory && N.get(h3.directory);
  e && (N.delete(h3.directory), e.id && J.delete(e.id));
}
function Te(h3, e, { now: t, legacyMaxAgeMs: s, kill: i, uid: r }) {
  let c;
  try {
    c = R(S2(h3, G), { throwIfNoEntry: false });
  } catch {
    return false;
  }
  if (c) {
    if (c.isSymbolicLink() || !c.isFile() || r !== void 0 && c.uid !== r) return false;
    const u = Ne(S2(h3, G), r), o = u?.pid, p = u?.childPid;
    return !Number.isSafeInteger(o) || o <= 0 || o === process.pid || p !== void 0 && (!Number.isSafeInteger(p) || p <= 0 || p === process.pid) ? false : D2(o, i) && (p === void 0 || D2(p, i));
  }
  if (!(s > 0) || t - Number(e.mtimeMs) < s) return false;
  let n, l;
  try {
    if (n = R(S2(h3, "native.log"), { throwIfNoEntry: false }), !n || n.isSymbolicLink() || !n.isFile() || r !== void 0 && n.uid !== r || t - n.mtimeMs < s || (l = te(h3), l.length > 16)) return false;
    for (const u of l) {
      const o = R(S2(h3, u));
      if (o.isSymbolicLink() || !o.isFile() || r !== void 0 && o.uid !== r || t - o.mtimeMs < s) return false;
    }
    return true;
  } catch {
    return false;
  }
}
function de({ dir: h3 = B(), now: e = Date.now(), legacyMaxAgeMs: t = ke, maxEntries: s = Oe, kill: i = process.kill, uid: r = typeof process.geteuid == "function" ? process.geteuid() : void 0, log: c } = {}) {
  const n = { scanned: 0, removed: 0, skipped: 0 };
  if (!h3 || !(s > 0)) return n;
  const l = O(h3) ? h3 : S2(process.cwd(), h3);
  let u;
  try {
    u = te(l);
  } catch {
    return n;
  }
  const o = (d) => process.platform === "win32" ? d.toLowerCase() : d;
  let p = "", m = "";
  try {
    const d = W(process.cwd(), { bigint: true });
    p = `${d.dev}:${d.ino}`, m = o(V(process.cwd()));
  } catch {
  }
  for (const d of u) {
    if (!d.startsWith(ne)) continue;
    if (n.scanned >= s) break;
    n.scanned++;
    const a = S2(l, d);
    let f;
    if (N.has(a)) {
      n.skipped++;
      continue;
    }
    try {
      f = R(a, { bigint: true });
    } catch {
      n.skipped++;
      continue;
    }
    const y = `${f.dev}:${f.ino}`;
    let w = !!(p && y === p);
    if (!w && m && !f.isSymbolicLink() && f.isDirectory()) try {
      const g2 = o(V(a));
      w = m === g2 || m.startsWith(g2 + (g2.endsWith(x) ? "" : x));
    } catch {
    }
    if (f.isSymbolicLink() || !f.isDirectory() || r !== void 0 && Number(f.uid) !== r || J.has(y) || w || !Te(a, f, { now: e, legacyMaxAgeMs: t, kill: i, uid: r })) {
      n.skipped++;
      continue;
    }
    try {
      const g2 = R(a, { bigint: true });
      if (g2.isSymbolicLink() || !g2.isDirectory() || `${g2.dev}:${g2.ino}` !== y || r !== void 0 && Number(g2.uid) !== r) {
        n.skipped++;
        continue;
      }
      F(a, { recursive: true, force: true }), n.removed++;
    } catch (g2) {
      n.skipped++, c?.(`agy orphan tmp cleanup (${d}): ${g2?.message || g2}`);
    }
  }
  return n;
}
function Fe(h3, e) {
  if (!(!e || !process.geteuid)) try {
    const t = V(Pe(h3)), { uid: s, mode: i } = W(t);
    if (s !== 0 && s !== process.geteuid() || i & 18 && !(i & 512)) return;
    const r = S2(t, e);
    Ee(r, { mode: 448 });
    const { dev: c, ino: n } = R(r);
    return { path: r, dev: c, ino: n };
  } catch {
  }
}
var ue = /^\s*\(version\s+1\)\s*\(allow\s+default\)/;
function fe(h3) {
  if (h3?.bin !== "/usr/bin/sandbox-exec" || h3.args?.[0] !== "-p" || typeof h3.args[1] != "string") return h3;
  const e = h3.args[1].replace(ue, "");
  if (e === h3.args[1] || !e.trim()) return h3;
  const t = h3.args.slice(2), s = t[0] === "/usr/bin/env" && typeof t[1] == "string" && t[1].startsWith("TMPDIR=") ? 2 : 0;
  if (t[s] !== "/usr/bin/sandbox-exec" || t[s + 1] !== "-p" || typeof t[s + 2] != "string" || !ue.test(t[s + 2])) return h3;
  const i = [...t];
  return i[s + 2] = `${t[s + 2]}
${e}`, { bin: i[0], args: i.slice(1), env: h3.env };
}

// integrations/antigravity/lib/background.js
var retainedForMs = 1440 * 60 * 1e3;
var backgroundStart = Symbol("backgroundStart");
var nonDaemonShell = Symbol();

// integrations/antigravity/lib/media.js
var h = 1152 * 1024;
var z2 = h / 3 * 4;
var g = process.platform === "win32";
var O2 = /* @__PURE__ */ new Map([["image/png", [[0, Buffer.from("89504e470d0a1a0a", "hex")]]], ["image/jpeg", [[0, Buffer.from("ffd8ff", "hex")]]], ["image/gif", [[0, Buffer.from("GIF87a"), Buffer.from("GIF89a")]]], ["image/webp", [[0, Buffer.from("RIFF")], [8, Buffer.from("WEBPVP8")]]]]);

// integrations/antigravity/lib/map.js
var STEP_IDENTITY = Symbol("persona.agy.stepIdentity");
var IMMUTABLE_STEPS = Symbol("persona.agy.immutableSteps");
var LIVE_TOOL_USE_ID = Symbol("persona.agy.liveToolUseId");
var OBSERVED_WAKE = Symbol("persona.agy.observedWake");
var OWN_TOOLS = { run_command: "Bash", view_file: "Read", read_file: "Read", write_to_file: "Write", write_file: "Write", replace_file_content: "Edit", multi_replace_file_content: "MultiEdit", edit_file: "Edit", notebook_edit: "NotebookEdit", grep_search: "Grep", find_by_name: "Glob", search_web: "WebSearch", read_url_content: "WebFetch", ask_question: "AskUserQuestion", exit_plan_mode: "ExitPlanMode", invoke_subagent: "Agent" };
var USER_REQ_RE = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/;
var AGY_COMPACT_TAIL_RE = /([\s\S]+?)(\r?\n|<\/attached_images>)\/compact$/;
var AGY_TRUNCATED_RE = /<truncated \d+ bytes>/;
function cleanUserText(raw) {
  if (typeof raw != "string") return "";
  const m = USER_REQ_RE.exec(raw);
  let body = m ? m[1] : raw, prev;
  do
    prev = body, body = stripSnapshotBlocks(body.replace(/^(?:Content of persona-context:\/\/[^\r\n]*:\r?\n<persona-context>[\s\S]*?<\/persona-context>\s*)+/, "")).replace(SNAPSHOT_END_RE, "");
  while (body !== prev);
  return body.trim();
}
var PERSONA_MCP_TOOL_RE = new RegExp(`^(?:Run +)?(?:mcp_(?:${MCP_SERVER_NAMES.join("|")})_(?!a2a_)(?:[0-9a-fA-F]{8,16}_)?([a-z][a-z0-9_]*)|mcp\\((?:${MCP_SERVER_NAMES.join("|")})(?:_[0-9a-fA-F]{8,16})?\\/([a-z][a-z0-9_]*)\\))$`);
var PERSONA_MCP_SERVER_RE = /^persona(?:_[0-9a-fA-F]{8,16})?$/;
var BARE_TOOL_NAME_RE = /^[a-z][a-z0-9_]*$/;
function mapToolName(name) {
  if (typeof name == "string") {
    const m = PERSONA_MCP_TOOL_RE.exec(name.trim());
    if (m) return `mcp__persona__${m[1] || m[2]}`;
  }
  return appToolName(name, OWN_TOOLS);
}
function isPlainObj(v3) {
  if (!v3 || typeof v3 != "object") return false;
  const p = Object.getPrototypeOf(v3);
  return p === Object.prototype || p === null;
}
function own(o, k3) {
  return isPlainObj(o) && Object.hasOwn(o, k3) ? o[k3] : void 0;
}
var FOLD_CALL_TOOLS = /* @__PURE__ */ new Set(["mcp__persona__persona_call", "mcp__persona__persona_tool_call"]);
function isCallMcpToolName(name) {
  if (typeof name != "string") return false;
  const n = name.trim();
  return n === "call_mcp_tool" || n === "default_api:call_mcp_tool";
}
function unwrapPersonaCall(mapped, args) {
  if (!FOLD_CALL_TOOLS.has(mapped) || !isPlainObj(args)) return null;
  const rawTarget = own(args, "name"), target = typeof rawTarget == "string" ? rawTarget.trim() : "", innerArgs = own(args, "arguments");
  if (!BARE_TOOL_NAME_RE.test(target) || FOLD_CALL_TOOLS.has(`mcp__persona__${target}`) || innerArgs !== void 0 && innerArgs !== null && !isPlainObj(innerArgs)) return null;
  return { toolName: `mcp__persona__${target}`, toolInput: clipInput(innerArgs || {}) };
}
function unwrapCallMcpArgs(args) {
  const s = own(args, "ServerName");
  if (typeof s != "string" || !PERSONA_MCP_SERVER_RE.test(s)) return null;
  const t = own(args, "ToolName");
  if (typeof t != "string" || !BARE_TOOL_NAME_RE.test(t)) return null;
  const rawArgs = own(args, "Arguments");
  if (rawArgs !== void 0 && rawArgs !== null && !isPlainObj(rawArgs)) return null;
  const directName = `mcp__persona__${t}`, mcpArgs = rawArgs || {};
  return unwrapPersonaCall(directName, mcpArgs) || { toolName: directName, toolInput: clipInput(mcpArgs) };
}
function mapToolCall(name, args) {
  const rawName = name || "tool";
  if (isCallMcpToolName(rawName)) {
    const unwrapped = unwrapCallMcpArgs(args);
    if (unwrapped) return unwrapped;
  }
  const mapped = mapToolName(rawName);
  return unwrapPersonaCall(mapped, args) || { toolName: mapped, toolInput: mapToolInput(rawName, args) };
}
function mapPermissionCallMcp(tc, rawName, args) {
  const hasRaw = isPlainObj(tc) && Object.hasOwn(tc, "rawInput") && tc.rawInput !== void 0, hasInp = isPlainObj(tc) && Object.hasOwn(tc, "input") && tc.input !== void 0, fallback = () => ({ toolName: rawName, toolInput: hasRaw && hasInp ? clipInput({ rawInput: tc.rawInput, input: tc.input }) : mapToolInput(rawName, args) });
  if (!isPlainObj(tc)) return fallback();
  const meta = own(tc, "_meta");
  if (meta != null && !isPlainObj(meta)) return fallback();
  const m = isPlainObj(meta) ? own(meta, "toolName") : void 0, d = own(tc, "name");
  if (m != null && typeof m != "string" || d != null && typeof d != "string" || m && !m.trim() || d && !d.trim()) return fallback();
  const mt = m ? m.trim() : "", dt = d ? d.trim() : "";
  if (!mt && !dt || mt && dt && mt !== dt) return fallback();
  if (hasRaw && hasInp) {
    const u1 = unwrapCallMcpArgs(tc.rawInput), u2 = unwrapCallMcpArgs(tc.input);
    if (!u1 || !u2 || u1.toolName !== u2.toolName) return fallback();
  }
  return mapToolCall(rawName, args);
}
function mapPermissionToolCall(tc) {
  const planArgs = tc?.rawInput || tc?.input || {}, name = tc?._meta?.toolName || tc?.name || tc?.title?.trim();
  let metadata = planArgs.ArtifactMetadata;
  if (typeof metadata === "string") {
    try {
      metadata = JSON.parse(metadata);
    } catch {
    }
  }
  if (name === "exit_plan_mode" || ["write_file", "edit_file", "write_to_file", "replace_file_content", "multi_replace_file_content"].includes(name) && metadata?.RequestFeedback === true) {
    const plan = planArgs.plan ?? planArgs.Plan ?? planArgs.CodeContent ?? planArgs.Content ?? planArgs.content ?? planArgs.ReplacementContent ?? planArgs.new_string ?? "";
    return { toolName: "ExitPlanMode", toolInput: mapToolInput(name, planArgs), isPlan: true, plan: typeof plan === "string" ? plan : "" };
  }
  const original = planArgs, title = typeof tc?.title == "string" ? tc.title.trim() : "", titlePath = title.startsWith("File ") && title.length > 5 ? title.slice(5) : "";
  let rawName = tc?._meta?.toolName || tc?.name, args = original;
  const obj = !!(args && typeof args == "object" && !Array.isArray(args)), hasPascalOrCmd = obj && (args.CommandLine !== void 0 || args.command !== void 0 || args.Cwd !== void 0 || args.AbsolutePath !== void 0 || args.TargetFile !== void 0 || args.Path !== void 0 || args.Content !== void 0 || args.CodeContent !== void 0 || args.TargetContent !== void 0 || args.Target !== void 0 || args.old_string !== void 0 || args.ReplacementContent !== void 0 || args.Replacement !== void 0 || args.new_string !== void 0 || args.ReplacementChunks !== void 0), hasExecField = hasPascalOrCmd || obj && (args.cwd !== void 0 || args.file_path !== void 0);
  if (!rawName && obj) {
    const path = args.TargetFile ?? args.AbsolutePath ?? args.Path ?? args.file_path ?? titlePath;
    args.CommandLine !== void 0 || args.command !== void 0 ? rawName = "run_command" : path && args.ReplacementChunks !== void 0 ? rawName = "multi_replace_file_content" : path && (args.TargetContent !== void 0 || args.Target !== void 0 || args.old_string !== void 0 || args.ReplacementContent !== void 0 || args.Replacement !== void 0 || args.new_string !== void 0) ? rawName = "replace_file_content" : path && (args.CodeContent !== void 0 || args.Content !== void 0 || args.content !== void 0) && (rawName = "write_to_file");
  }
  const kindName = { execute: "run_command", edit: "edit_file", read: "view_file" }[tc?.kind], mcpTitle = PERSONA_MCP_TOOL_RE.test(title) && (kindName ? tc?.kind === "execute" && title.startsWith("Run ") && !hasExecField : !hasPascalOrCmd);
  if (!rawName && !kindName && hasPascalOrCmd && PERSONA_MCP_TOOL_RE.test(title)) if (args.Cwd !== void 0) rawName = "run_command";
  else if (args.AbsolutePath !== void 0 || args.TargetFile !== void 0 || args.Path !== void 0) rawName = "view_file";
  else return { toolName: title, toolInput: clipInput(args) };
  return rawName ||= (mcpTitle ? title : kindName) || title || "run_command", rawName === "run_command" && args.CommandLine === void 0 && args.command === void 0 && title && title !== rawName && (args = { ...args, CommandLine: title }), rawName === "run_command" && args.toolSummary === void 0 && args.Cwd === void 0 && title && !titlePath && title !== rawName && title !== args.CommandLine && title !== args.command && (args = { ...args, toolSummary: title }), titlePath && (["write_to_file", "write_file", "replace_file_content", "multi_replace_file_content", "edit_file"].includes(rawName) && args.TargetFile === void 0 && args.Path === void 0 && args.file_path === void 0 && (args = { ...args, TargetFile: args.AbsolutePath ?? titlePath }), ["view_file", "read_file"].includes(rawName) && args.AbsolutePath === void 0 && args.Path === void 0 && args.file_path === void 0 && (args = { ...args, AbsolutePath: titlePath })), isCallMcpToolName(rawName) ? mapPermissionCallMcp(tc, rawName, args) : mapToolCall(rawName, args);
}
function mapToolInput(name, args) {
  if (!args || typeof args != "object") return {};
  switch (name) {
    case "run_command":
      return clipInput({ command: args.CommandLine ?? args.command ?? "", description: args.toolSummary ?? args.Cwd ?? "" });
    case "view_file":
    case "read_file":
      return clipInput({ file_path: args.AbsolutePath ?? args.Path ?? args.file_path ?? "" });
    case "write_to_file":
    case "write_file":
      return clipInput({ file_path: args.TargetFile ?? args.Path ?? args.file_path ?? "", content: args.CodeContent ?? args.Content ?? args.content ?? "" });
    case "replace_file_content":
    case "edit_file":
      return clipInput({ file_path: args.TargetFile ?? args.Path ?? args.file_path ?? "", old_string: args.TargetContent ?? args.Target ?? args.old_string ?? "", new_string: args.ReplacementContent ?? args.Replacement ?? args.new_string ?? "" });
    case "multi_replace_file_content":
      return clipInput({ file_path: args.TargetFile ?? args.Path ?? args.file_path ?? "", ...args.ReplacementChunks !== void 0 ? { ReplacementChunks: args.ReplacementChunks } : {} });
    case "notebook_edit":
      return clipInput({ ...args, notebook_path: args.notebook_path ?? args.NotebookPath ?? args.TargetFile ?? args.Path ?? args.file_path ?? "" });
    case "grep_search":
      return clipInput({ pattern: args.Query ?? args.Pattern ?? args.pattern ?? "", path: args.SearchPath ?? args.Path ?? args.path ?? "" });
    case "find_by_name":
      return clipInput({ pattern: args.Pattern ?? args.pattern ?? "", path: args.SearchDirectory ?? args.Path ?? args.path ?? "" });
    case "search_web":
      return clipInput({ query: args.query ?? args.Query ?? "" });
    case "read_url_content":
      return clipInput({ url: args.Url ?? args.url ?? "" });
    case "invoke_subagent":
      return clipInput({ description: args.toolSummary ?? args.Role ?? args.TypeName ?? "subagent", prompt: typeof args.Subagents == "string" ? args.Subagents : args.Subagents === void 0 && typeof args.Prompt == "string" ? args.Prompt : JSON.stringify(args.Subagents ?? "") });
    case "ask_question": {
      let qs = args.questions;
      if (typeof qs == "string") try {
        qs = JSON.parse(qs);
      } catch {
      }
      return Array.isArray(qs) ? clipInput({ questions: qs.map((q2) => q2 && typeof q2 == "object" ? { question: q2.question ?? "", ...q2.header ? { header: q2.header } : {}, multiSelect: q2.multiSelect === true || q2.multi_select === true || q2.is_multi_select === true, options: Array.isArray(q2.options) ? q2.options.map((o) => typeof o == "string" ? { label: o } : o) : [] } : q2) }) : clipInput(args);
    }
    default:
      return clipInput(args);
  }
}
function schemaChoices(schema) {
  const list = Array.isArray(schema?.oneOf) ? schema.oneOf : Array.isArray(schema?.anyOf) ? schema.anyOf : null;
  return list ? list.filter((o) => o && o.const !== void 0).map((o) => ({ id: o.const, label: String(o.title ?? o.const).trim() || String(o.const), description: typeof o.description == "string" ? o.description : "" })) : Array.isArray(schema?.enum) ? schema.enum.map((v3, i) => ({ id: v3, label: String(schema.enumNames?.[i] ?? v3).trim() || String(v3), description: "" })) : [];
}
function mapElicitationRequest(params) {
  if (params?.mode === "url") {
    if (typeof params.url !== "string") return null;
    try {
      const { protocol, hostname } = new URL(params.url);
      if (!hostname || protocol !== "http:" && protocol !== "https:") return null;
    } catch {
      return null;
    }
    return { mode: "url", url: params.url, message: params.message ?? "", elicitationId: params.elicitationId ?? "" };
  }
  if (!params || typeof params != "object" || params.mode && params.mode !== "form") return null;
  const props = params.requestedSchema?.properties;
  if (!props || typeof props != "object" || Array.isArray(props)) return null;
  const entries = Object.entries(props);
  if (!entries.length) return null;
  const otherKeys = /* @__PURE__ */ new Set();
  for (const [k3] of entries) Object.hasOwn(props, `${k3}_other`) && props[`${k3}_other`]?.type === "string" && otherKeys.add(`${k3}_other`);
  const primary = entries.filter(([k3]) => !otherKeys.has(k3));
  if (!primary.length) return null;
  const fallbackMsg = primary.length === 1 && typeof params.message == "string" ? params.message.trim() : "", questions = [], fields = [], used = /* @__PURE__ */ new Set();
  for (const [key, schema] of primary) {
    if (!schema || typeof schema != "object") continue;
    let question = (typeof schema.title == "string" ? schema.title.trim() : "") || (typeof schema.description == "string" ? schema.description.trim() : "") || fallbackMsg || key;
    used.has(question) && (question = `${question} (${key})`), used.add(question);
    const multi = schema.type === "array", choices = multi ? schemaChoices(schema.items) : schema.type === "boolean" ? [{ id: true, label: "Yes", description: "" }, { id: false, label: "No", description: "" }] : schemaChoices(schema), otherKey = otherKeys.has(`${key}_other`) ? `${key}_other` : "";
    questions.push({ question, multi_select: multi, options: choices.map((c) => ({ label: c.label, ...c.description ? { description: c.description } : {} })) }), fields.push({ key, otherKey, question, multi, type: schema.type, choices });
  }
  return questions.length ? { questions, fields } : null;
}
function coerceScalar(type, text) {
  if (type === "integer" || type === "number") {
    const n = Number(text);
    if (Number.isFinite(n) && (type === "number" || Number.isInteger(n))) return n;
  }
  if (type === "boolean") {
    if (/^(?:true|yes|1)$/i.test(text)) return true;
    if (/^(?:false|no|0)$/i.test(text)) return false;
  }
  return text;
}
function splitMultiAnswer(text, choices) {
  const exact = choices.find((c) => c.label === text);
  if (exact) return { ids: [exact.id], other: "" };
  const byLen = [...choices].sort((a, b3) => b3.label.length - a.label.length), ids = [], rest = [];
  for (let pos2 = 0; pos2 < text.length; ) {
    for (; pos2 < text.length && text[pos2] === " "; ) pos2++;
    const rem = text.slice(pos2), hit = byLen.find((c) => rem === c.label || rem.startsWith(`${c.label}, `));
    if (hit) {
      ids.includes(hit.id) || ids.push(hit.id), pos2 += hit.label.length + (rem.length > hit.label.length ? 2 : 0);
      continue;
    }
    const comma = text.indexOf(", ", pos2), end = comma >= 0 ? comma : text.length, part = text.slice(pos2, end).trim();
    part && rest.push(part), pos2 = comma >= 0 ? comma + 2 : text.length;
  }
  return { ids, other: rest.join(", ") };
}
function mapElicitationAnswer(mapped, res) {
  if (mapped?.mode === "url") return { action: !res?.cancel && !res?.dismiss && ["accept", "decline", "cancel"].includes(res?.action) ? res.action : "cancel" };
  if (!mapped || !res || res.cancel || res.dismiss || !res.answers || typeof res.answers != "object") return { action: "cancel" };
  const content = {};
  for (const f of mapped.fields) {
    const raw = res.answers[f.question];
    if (typeof raw != "string") continue;
    const text = raw.trim();
    if (text) if (f.multi) {
      const { ids, other } = splitMultiAnswer(text, f.choices);
      ids.length && (content[f.key] = ids), other && (f.otherKey ? content[f.otherKey] = other : !ids.length && (content[f.key] = other.split(", ").filter(Boolean)));
    } else if (f.choices.length) {
      const hit = f.choices.find((c) => c.label === text);
      hit ? content[f.key] = hit.id : f.otherKey ? content[f.otherKey] = text : content[f.key] = coerceScalar(f.type, text);
    } else content[f.key] = coerceScalar(f.type, text);
  }
  return Object.keys(content).length ? { action: "accept", content } : { action: "cancel" };
}
var EXTERNAL_OUTPUT_META = Symbol("persona.agy.externalOutputMeta");
var MAX_ITEMS_CACHE_BYTES = 48 * 1024 * 1024;
var MAX_PROTECTED_ITEMS_CACHE_BYTES = 64 * 1024 * 1024;
var SMALL_ITEMS_BYTES = 2 * 1024 * 1024;
var LARGE_ITEMS_BYTES = 8 * 1024 * 1024;
var SMALL_ITEMS_QUOTA_BYTES = 16 * 1024 * 1024;
var STREAM_TRANSCRIPT_BYTES = 32 * 1024 * 1024;
var MAX_TRANSCRIPT_CACHE_BYTES = 64 * 1024 * 1024;
var MAX_ORDINARY_TRANSCRIPT_CACHE_WEIGHT = 128 * 1024 * 1024;
var MAX_TRANSCRIPT_CACHE_WEIGHT = 256 * 1024 * 1024;
var SMALL_TRANSCRIPT_BYTES = 2 * 1024 * 1024;
var LARGE_TRANSCRIPT_BYTES = 8 * 1024 * 1024;
var SMALL_TRANSCRIPT_QUOTA_BYTES = 16 * 1024 * 1024;
var SMALL_TRANSCRIPT_QUOTA_WEIGHT = 48 * 1024 * 1024;
var HUGE_TRANSCRIPT_READ_BYTES = 16 * 1024 * 1024;
var FULL_PREFIX_VERIFY_BYTES = 64 * 1024;
var SAMPLED_VERIFY_MIN_BYTES = 8 * 1024 * 1024;
var MAX_CHECKPOINT_INDEX_BYTES = 8 * 1024 * 1024;
var AGY_CONTEXT_LABEL = /Content of persona-context:\/\/[^\s<>]+:\r?\n/g;
var AGY_CONTEXT_OPEN = CONTEXT_OPEN_RE;
var AGY_CONTEXT_TAG = CONTEXT_TAG_RE;
var AGY_TRAILING_VIEW_ERRORS = /(?:^|\n)<persona-view-errors\b[^>]*>[\s\S]*?<\/persona-view-errors>\s*$/i;
function agyHasUserParagraph(text) {
  let blank = false;
  for (const line of text.split(`
`).slice(1)) {
    const trimmed = line.trim();
    if (!trimmed) {
      blank = true;
      continue;
    }
    if (blank && !trimmed.startsWith("<")) return true;
    blank = false;
  }
  return false;
}
function agyResourceEnd(text, open, allowUserBoundary) {
  let depth = 0, firstNested = -1, m;
  for (AGY_CONTEXT_TAG.lastIndex = open; m = AGY_CONTEXT_TAG.exec(text); ) {
    const raw = m[0].trim();
    if (raw.startsWith("</")) {
      if (--depth < 0) return -1;
      if (depth === 1 && firstNested < 0 && (firstNested = AGY_CONTEXT_TAG.lastIndex), depth === 0) return allowUserBoundary && firstNested >= 0 && agyHasUserParagraph(text.slice(firstNested, AGY_CONTEXT_TAG.lastIndex)) ? firstNested : AGY_CONTEXT_TAG.lastIndex;
    } else raw.endsWith("/>") || depth++;
  }
  return -1;
}
function agyStripContextResources(text) {
  for (let start = 0; start < text.length; ) {
    AGY_CONTEXT_LABEL.lastIndex = start;
    const label = AGY_CONTEXT_LABEL.exec(text);
    if (!label) break;
    const at = label.index;
    if (at > 0 && text[at - 1] !== `
`) {
      start = at + label[0].length;
      continue;
    }
    const openAt = at + label[0].length;
    if (!AGY_CONTEXT_OPEN.test(text.slice(openAt))) {
      start = openAt;
      continue;
    }
    const end = agyResourceEnd(text, openAt, !!text.slice(0, at).trim());
    if (end < 0) {
      start = openAt;
      continue;
    }
    const before = text.slice(0, at).replace(/[\r\n]+$/, ""), after = text.slice(end).replace(/^[\r\n]+/, "");
    text = before && after ? `${before}

${after}` : before || after, start = before.length;
  }
  return text;
}
cleanUserText = function(raw) {
  if (typeof raw != "string") return "";
  const m = USER_REQ_RE.exec(raw);
  let body = m ? m[1] : raw, prev;
  do
    prev = body, body = stripSnapshotBlocks(agyStripContextResources(body).replace(AGY_TRAILING_VIEW_ERRORS, "")).replace(SNAPSHOT_END_RE, "");
  while (body !== prev);
  if (body = body.trim(), m && m[1].endsWith("/compact") && (m[1].slice(0, -8).includes("/compact") || AGY_TRUNCATED_RE.test(m[1]))) {
    const c = AGY_COMPACT_TAIL_RE.exec(body);
    c && (body = (c[1] + (c[2] === "</attached_images>" ? c[2] : "")).trim());
  }
  return body;
};

// integrations/antigravity/lib/prompt-session.js
var $2 = class {
  acp;
  #o;
  #t;
  #e;
  #n;
  #r;
  constructor(n, o) {
    this.acp = n, this.#o = o, this.#t = n.proc;
  }
  get open() {
    return !!this.#e && this.acp.proc === this.#t;
  }
  wake() {
    this.#n?.();
  }
  settle(n = true) {
    n || (this.#e?.controller.abort(), this.#e = void 0), this.#r?.(n), this.wake();
  }
  async run(n, o) {
    const i = /* @__PURE__ */ new Set();
    let d;
    const s = new Promise((r) => {
      d = r;
    });
    let a, e, c;
    const l = (r, p, f) => {
      const m = new AbortController(), u = { controller: m, sent: false, detached: false, done: Promise.resolve() };
      i.add(u);
      const g2 = (y, b3) => {
        if (i.delete(u), this.#e === u && (this.#e = void 0, this.wake()), !u.detached) {
          if (!u.sent && f?.onUnsent) {
            f.onUnsent(), i.size || d({ result: c });
            return;
          }
          e === u && (c = y), (b3 || y?.stopReason === "cancelled" || !i.size) && d({ result: c, failure: b3 });
        }
      };
      u.done = this.acp.prompt(this.#o, r, { cancelled: () => u.detached || o.cancelled() || !!f?.cancelled?.(), expectedProc: p, signal: m.signal, detached: () => u.detached, prepareParams: f?.beforeSend && ((y) => (f.beforeSend?.(), y)), onSent: () => {
        u.sent = true, e = u, f?.onSent();
      } }).then((y) => g2(y), (y) => g2(void 0, y));
    };
    this.#r = (r) => {
      r && (this.#e ??= [...i].find((p) => p.sent));
      for (const p of i) p.detached = true, p !== this.#e && p.controller.abort();
      i.clear(), d({ semantic: true });
    };
    try {
      return l(n, o.continuing ? this.#t : void 0, o.onSent ? { beforeSend: o.beforeSend, onSent: o.onSent } : void 0), o.startSteering?.((r, p) => l(r, this.#t, p)), a = await s, a;
    } finally {
      if (this.#r = void 0, o.stopSteering(), i.size && (!a || !await o.drain(Promise.all([...i].map((r) => r.done)), a.failure))) for (const r of i) r.controller.abort();
    }
  }
  async next(n, o) {
    let i, d = 0;
    for (; !o.abandoned(); ) {
      const s = n();
      if (o.ready() && (!this.open || s && o.compatible(s))) return s;
      s !== i && (i = s, d = s ? performance.now() + o.timeoutMs : 0), s && d && performance.now() >= d && (o.expired(s), d = 0), await new Promise((a) => {
        const e = d ? setTimeout(() => this.wake(), Math.max(0, d - performance.now())) : void 0;
        this.#n = () => {
          clearTimeout(e), this.#n = void 0, a();
        };
      });
    }
  }
};
export {
  Ce as AgyAcpClient,
  $2 as PromptSession,
  mapElicitationAnswer,
  mapElicitationRequest,
  mapPermissionToolCall
};
