import test from "node:test";
import assert from "node:assert/strict";
import {inspectAgent, inspectChannels} from "../src/packages/onboarding/checks.ts";

test("only tools on an online device with its own workspace are usable", () => {
  const here = {online:true, info:{workspaces:[{name:"project"}], runtimes:[{name:"codex", error:"missing"}]}};
  const tool = {online:true, info:{workspaces:[], runtimes:[{name:"agy"}]}};
  assert.equal(inspectAgent([]).state, "empty");
  assert.equal(inspectAgent([{...here, online:false}]).state, "offline");
  assert.equal(inspectAgent([tool]).state, "workspace");
  assert.equal(inspectAgent([here, tool]).state, "runtime");
  const connected = {...here, info:{...here.info, runtimes:[{name:"codex"}]}};
  assert.deepEqual(inspectAgent([connected, connected, tool]), {state:"ready", tools:["codex"]});
});

test("channels still connecting do not inflate connected count", () => {
  assert.deepEqual(inspectChannels(["ok","disabled","error","connecting"].map(state=>({state}))),
    {connected:1,failed:1,total:3});
});

test("default Agent guide exposes the project command and retains manual setup", async () => {
  const {createServer} = await import("vite");
  const {createElement} = await import("react");
  const {renderToStaticMarkup} = await import("react-dom/server");
  const {createServer: createHTTPServer} = await import("node:http");
  const server = await createServer({
    root: import.meta.dirname + "/..",
    configFile: false, esbuild: {jsx: "automatic"},
    server: {middlewareMode: true, hmr: {server: createHTTPServer()}, watch: null},
    optimizeDeps: {noDiscovery: true},
  });
  try {
    const {Setup} = await server.ssrLoadModule("/src/packages/onboarding/index.tsx");
    const html = renderToStaticMarkup(createElement(Setup, {selected:"agent", probes:{}, links:{}}));
    const guide = html.match(/<details open="">(.*?)<\/details>/s)?.[1] ?? "";
    for (const text of ["电脑与 Agent", "停止原工作台", "可信且已有提交的 Git 根目录",
      './bin/lifeagent -open -agent codex -project &quot;/项目根目录&quot;',
      "独立数据", "返回原工作台", "自定义配置", "node.enabled", "node.outside.disabled"]) {
      assert.ok(guide.includes(text), text);
    }
    assert.ok(guide.indexOf("-project") < guide.indexOf("node.enabled"));
  } finally {
    await server.close();
  }
});
