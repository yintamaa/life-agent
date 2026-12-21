import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";

test("workspace preferences accept only listed pages, page sizes and refresh intervals", async () => {
  const server = await createServer({ configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  try {
    const { readPreferences } = await server.ssrLoadModule("/src/packages/preferences/index.tsx");
    const pages = [{ key: "today" }, { key: "todo" }];
    const defaults = { start: "today", groupSize: 8, compactSessions: false, refreshSeconds: 30 };
    let raw;
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
      getItem() { if (raw === undefined) throw Error("blocked"); return raw; },
    } });
    for (raw of [undefined, null, "null", "{", '{"start":"session","groupSize":0,"refreshSeconds":-5}']) {
      assert.deepEqual(readPreferences(pages), defaults);
    }
    raw = '{"start":"todo","groupSize":4,"refreshSeconds":60}';
    assert.deepEqual(readPreferences(pages), { ...defaults, ...JSON.parse(raw) });
    raw = '{"groupSize":20,"compactSessions":true}';
    assert.deepEqual(readPreferences(pages), { ...defaults, groupSize: 20, compactSessions: true });
    raw = '{"start":"retired","groupSize":12,"refreshSeconds":"30","compactSessions":"true"}';
    assert.deepEqual(readPreferences(pages), { ...defaults, groupSize: 12 });
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
    await server.close();
  }
});

test("config changes include only modified fields and the loaded version", async () => {
  const server = await createServer({ configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  try {
    const { changes } = await server.ssrLoadModule("/src/packages/preferences/index.tsx");
    const snapshot = { version: "a", fields: [{ key: "vip", value: "A" }, { key: "limit", value: "4" }] };
    assert.deepEqual(changes(snapshot, { vip: "", limit: "4", extra: "B" }), { version: "a", values: { vip: "" } });
  } finally { await server.close(); }
});

test("settings find individual fields without showing personal values or unrelated sections", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const server = await createServer({ configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  try {
    const { filterCategories, SettingsDirectory, ConfigForm, changes, durationLabel } =
      await server.ssrLoadModule("/src/packages/preferences/index.tsx");
    const categories = [
      {title:"常用设置", links:[{title:"设备配对", href:"/pairing", external:true, keywords:"Android 二维码", hint:"连接手机"}]},
      {title:"工作台规则", links:[{title:"消息规则", href:"#/settings?section=triage", hint:"设置规则", fields:["重要联系人", "静音会话"]}]},
    ];
    assert.equal(filterCategories(categories, "  android ")[0].links[0].title, "设备配对");
    assert.deepEqual(filterCategories(categories, "不存在"), []);
    const render = (component, props) => renderToStaticMarkup(createElement(component, props));
    const first = render(SettingsDirectory, { categories, query:"" });
    assert.match(first, /href="\/pairing" target="_blank" rel="noopener noreferrer"/);
    assert.doesNotMatch(first, /textarea|保存更改|静音会话/);
    const match = render(SettingsDirectory, { categories, query:"静音" });
    assert.match(match,/静音会话/);
    assert.doesNotMatch(match,/设备配对/);
    const fields = [
      {key:"triage.vip", group:"triage", label:"重要联系人", kind:"list", value:"test"},
      {key:"node.timeout", group:"node", label:"审批等待时长", kind:"duration", value:"30m"},
    ];
    const snapshot = {version:"v2", fields};
    const draft = {"triage.vip":"草稿", "node.timeout":"2h"};
    assert.deepEqual(changes(snapshot, draft, "node"), {version:"v2", values:{"node.timeout":"2h"}});
    const form = d => render(ConfigForm, {groups:[{id:"node", title:"任务与审批", hint:"重启生效", search:"审批"}],
      editor:{snapshot, draft:d, review:[]}});
    assert.doesNotMatch(form({"triage.vip":"草稿"}), /保存更改|重要联系人|草稿|textarea/);
    assert.match(form(draft), /1 项未保存/);
    assert.match(form(draft), /保存更改/);
    assert.match(form(draft), /小时/);
    assert.match(form(draft), /cfg-match/);
    assert.equal(durationLabel("30m"), "30 分钟");
    assert.equal(durationLabel("1h30m0s"), "1h30m0s");
  } finally { await server.close(); }
});
