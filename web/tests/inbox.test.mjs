import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

test("消息筛选保留旧链接和九个视图，角标只合计所选来源", async t => {
  const vite = await createServer({configFile:false, server:{middlewareMode:true, hmr:false, watch:null},
    optimizeDeps:{noDiscovery:true}, esbuild:{jsx:"automatic"}, appType:"custom"});
  t.after(() => vite.close());
  const { InboxFilters, parseView } = await vite.ssrLoadModule("/src/packages/inbox/index.tsx");
  for (const v of ["all","needs","unread","mention","alert","group","p2p","noise","fyi"])
    assert.equal(parseView(v), v);
  for (const v of [null, "unknown", "toString", "__proto__"]) assert.equal(parseView(v), "all");
  const render = (selected, value = "all") => renderToStaticMarkup(createElement(InboxFilters, {
    value, selected, counts: { unread: 103, alert: 6 }, onChange() {},
    sources: [{id:"a",counts:{unread:2,alert:2}}, {id:"b",counts:{unread:3}}, {id:"c",counts:{unread:98,alert:4}}],
  }));
  assert.match(render([]), /103 个会话">99\+/);
  assert.match(render([]), /6 个线上告警/);
  assert.doesNotMatch(render(["b"]), /inbox-alert/);
  const combined = render(["a","b"],"group");
  assert.match(combined, /5 个会话/);
  assert.match(combined, /2 个线上告警/);
  assert.match(combined, /inbox-toggle is-active[^>]*><span>群聊/);
  assert.equal(combined.match(/aria-pressed/g).length, 9);
  assert.equal(combined.match(/aria-pressed="true"/g).length, 1);
});

test("零配置首次引导不推介未验收的消息来源", async t => {
  const vite = await createServer({configFile:false, server:{middlewareMode:true, hmr:false, watch:null},
    optimizeDeps:{noDiscovery:true}, esbuild:{jsx:"automatic"}, appType:"custom"});
  t.after(() => vite.close());
  const { StartHere, Setup } = await vite.ssrLoadModule("/src/packages/onboarding/index.tsx");
  const links = {channels:"#/messages?channels=1",step:id=>"#/"+id,toolName:id=>id};
  const render = (Component, selected) => renderToStaticMarkup(createElement(Component,{links, selected, probes:{}}));
  assert.doesNotMatch(render(StartHere), /channels|把消息收进来/);
  assert.doesNotMatch(render(Setup, "channels"), /选择消息来源|先选一个常用应用/);
  assert.match(render(Setup, "channels"), /渠道管理/);
});
