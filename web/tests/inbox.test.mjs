import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

test("看图返回保留搜索或列表打开的聊天，只有跨过详情记录才回到列表或恢复聊天", async t => {
  const vite = await createServer({configFile:false, server:{middlewareMode:true, hmr:false, watch:null},
    optimizeDeps:{noDiscovery:true}, esbuild:{jsx:"automatic"}, appType:"custom"});
  t.after(() => vite.close());
  const { inboxHistory } = await vite.ssrLoadModule("/src/packages/inbox/index.tsx");
  const entries = [{ from: "search" }];
  const stack = { get state() { return entries.at(-1); }, pushState(value) { entries.push(value); } };
  const detail = inboxHistory(stack);
  const changes = [];
  const restore = () => detail.restore(id => changes.push(id));
  function viewAndClose() {
    stack.pushState({ ...stack.state, imageViewer: "picture" });
    entries.pop();
    restore();
  }
  viewAndClose();
  detail.push("thread");
  detail.push("thread");
  assert.deepEqual(entries,[{ from: "search" },{ from: "search", inboxDetail: "thread" }]);
  viewAndClose();
  assert.deepEqual(changes,[]);
  const saved = entries.pop();
  restore();
  entries.push(saved);
  restore();
  viewAndClose();
  assert.deepEqual(changes,[undefined, "thread"]);
});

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
  assert.match(render([]), /103 个聊天">99\+/);
  assert.match(render([]), /6 个线上告警/);
  assert.doesNotMatch(render(["b"]), /inbox-alert/);
  const combined = render(["a","b"],"group");
  assert.match(combined, /5 个聊天/);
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

test("飞书恢复说明不提供隐式登录，渠道状态分开统计已配置、仅历史与未配置", async t => {
  const vite = await createServer({configFile:false, server:{middlewareMode:true, hmr:false, watch:null},
    optimizeDeps:{noDiscovery:true}, esbuild:{jsx:"automatic"}, appType:"custom"});
  t.after(() => vite.close());
  const { channelGroups, FeishuRecovery } = await vite.ssrLoadModule("/src/packages/inbox/channels.tsx");
  const lark = { id:"extension:larkx:larkx", platform:"feishu", state:"disabled", counts:{all:4} };
  const mail = { id:"mail:test", platform:"mail", state:"ok" };
  assert.deepEqual(channelGroups([],[]), {configured:0, history:[], active:[], missingFeishu:true});
  assert.deepEqual(channelGroups([lark,mail],[lark]), {configured:2, history:[], active:[mail], missingFeishu:false});
  assert.deepEqual(channelGroups([lark,mail],[]), {configured:1, history:[lark], active:[mail], missingFeishu:false});
  assert.equal(channelGroups([mail], [lark]).missingFeishu, false);
  assert.equal(channelGroups([mail], []).missingFeishu, true);
  assert.equal(channelGroups([{...lark,counts:{all:0,alert:1}}], []).history.length, 1);
  assert.equal(channelGroups([{...lark,state:"error"}], []).missingFeishu, false);
  for (const history of [false,true]) {
    const html = renderToStaticMarkup(createElement(FeishuRecovery,{icon:"",history}));
    assert.match(html, history ? /仅本地历史/ : /未配置/);
    assert.match(html, /如何恢复.*config.yaml.*extensions.*LarkAgentX.*data_dir/);
    assert.doesNotMatch(html, /<button|<form|<img|已连接|可接入渠道|扫码登录/);
  }
});
