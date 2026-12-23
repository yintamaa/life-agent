import test from "node:test";
import assert from "node:assert/strict";
import { createReadRecovery, createSessionCache, observeTail } from "../src/packages/session-sync/index.ts";

test("only the first good read after an outage retries failed reads still on this Hub", () => {
  const hub = createReadRecovery(), other = createReadRecovery();
  const calls = [];
  const remove = hub.watch(() => calls.push("model"));
  const leave = hub.watch(() => calls.push("closed"));
  other.watch(() => calls.push("other"));
  assert.equal(hub.report(true), false);
  hub.report(false);
  assert.equal(hub.report(false), false);
  leave();
  assert.deepEqual(calls, []);
  assert.equal(hub.report(true), true);
  assert.equal(hub.report(true), false);
  remove();
  hub.report(false);
  hub.report(true);
  assert.deepEqual(calls, ["model"]);
});

const tick = () => new Promise(resolve => setImmediate(resolve));
const events = (count, start = 1) => Array.from({length:count}, (_, i) => ({seq:start + i}));
function cache(read, capacity) {
  return createSessionCache({
    read, pageSize: key => key.startsWith("x:") ? 400 : 500,
    append: (a, b) => a.concat(b), revoked: e => e.status === 403,
  }, capacity);
}

test("a running task catches up while viewing another session, without any return request", async () => {
  const history = {a:events(1), b:events(2)};
  const log = [];
  const feed = cache(async (key, after) => {
    log.push([key,after]);
    return history[key].slice(after, after + 500);
  });
  let changes = 0;
  const leave = feed.watch("a", () => changes++);
  feed.activity("a", true);
  await tick();
  leave();
  feed.watch("b", () => {});
  feed.activity("unopened", true);
  history.a = events(1523);
  feed.refreshAll();
  await tick();
  assert.deepEqual(log.filter(([k]) => k !== "b"), [["a",0],["a",1],["a",501],["a",1001],["a",1501]]);
  assert.equal(changes,1);
  assert.deepEqual(feed.snapshot("a").events,history.a);
  assert.deepEqual(feed.snapshot("b").events,history.b);
  history.a.push({seq:1524, result:true});
  feed.activity("a", false);
  await tick();
  assert.equal(feed.snapshot("a").events.at(-1).result,true);
  const before = log.length;
  feed.refreshAll();
  await tick();
  assert.deepEqual(log.slice(before), [["b",2]]);
  feed.watch("a", () => {});
  assert.equal(feed.snapshot("a").events.length,1524);
  assert.deepEqual(log.at(-1),["a",1524]);
});

test("SSE storms and polling cannot starve a slow read or lose the trailing invalidation", async () => {
  const pending = [], calls = [];
  const feed = cache((_key, after) => new Promise(resolve => {
    calls.push(after); pending.push(resolve);
  }));
  const seen = [];
  feed.watch("a", () => seen.push(feed.snapshot("a").events.length));
  for (let i = 0; i < 100; i++) feed.refreshAll();
  assert.deepEqual(calls,[0]);
  pending.shift()(events(2));
  await tick();
  assert.deepEqual(seen,[2]);
  assert.deepEqual(calls,[0,2]);
  pending.shift()(events(3,2));
  await tick();
  assert.deepEqual(seen,[2,4]);
  assert.deepEqual(feed.snapshot("a").events,events(4));
});

test("a failure on page two keeps page one and resumes there, revocation discards it", async () => {
  const calls = [];
  const feed = cache(async (_, after) => {
    calls.push(after);
    if (calls.length === 1) return events(500);
    if (calls.length === 2) throw Error("offline");
    if (calls.length === 3) return events(10,501);
    if (calls.length === 4) throw {status:403};
    return [];
  });
  feed.watch("a", () => {});
  await tick();
  assert.equal(feed.snapshot("a").error.message,"offline");
  assert.equal(feed.snapshot("a").events.length,500);
  await feed.refresh("a");
  assert.equal(feed.snapshot("a").error,undefined);
  assert.equal(feed.snapshot("a").events.length,510);
  await feed.refresh("a");
  assert.deepEqual(feed.snapshot("a").events,[]);
  await feed.refresh("a");
  assert.deepEqual(calls,[0,500,500,510,0]);
});

test("node transcripts use sparse cursors, handle exact page boundaries and stop on repeated pages", async () => {
  const calls = [];
  const feed = cache(async (_, after) => {
    calls.push(after);
    return calls.length < 3 ? events(400,10001) : events(400,13001);
  });
  feed.watch("x:my-node:task", () => {});
  await tick();
  assert.deepEqual(calls,[0,10400]);
  await feed.refresh("x:my-node:task");
  assert.deepEqual(calls,[0,10400,10400,13400]);
  assert.equal(feed.snapshot("x:my-node:task").events.length,800);
});

test("eviction cancels detached reads, never evicts an open panel or accepts an old response", async () => {
  const reads = [];
  const feed = cache((key, _, signal) => new Promise(resolve => reads.push({key,signal,resolve})),2);
  feed.watch("preview", () => {});
  feed.watch("a", () => {})();
  feed.watch("b", () => {})();
  assert.equal(reads[0].signal.aborted,false);
  assert.equal(reads[1].signal.aborted,true);
  feed.watch("a", () => {});
  reads[3].resolve(events(2));
  reads[1].resolve(events(9));
  reads[0].resolve(events(1));
  reads[2].resolve(events(8));
  await tick();
  assert.equal(feed.snapshot("a").events.length,2);
  assert.equal(feed.snapshot("preview").events.length,1);
  assert.equal(feed.snapshot("b").loaded,false);
});

test("stopped external sessions stop polling and resume when the node reports activity", async () => {
  const reads = [];
  const feed = cache(async (key, after) => {
    reads.push(after);
    return events(1, after + 1);
  });
  feed.watch("x:node:task", () => {});
  feed.activity("x:node:task", true);
  await tick();
  feed.activity("x:node:task", false, true);
  await tick();
  feed.refreshAll();
  assert.deepEqual(reads,[0,1]);
  feed.activity("x:node:task", true);
  feed.refreshAll();
  await tick();
  assert.deepEqual(reads,[0,1,2]);
});

test("a hidden session keeps the shared SSE stream, with reconnect and page-cache recovery", async context => {
  const { createServer } = await import("vite");
  const server = await createServer({ configFile:false, envFile:false, esbuild:{jsx:"automatic"},
    server:{middlewareMode:true,hmr:false,watch:null}, optimizeDeps:{noDiscovery:true} });
  context.after(() => server.close());
  const { subscribe } = await server.ssrLoadModule("/src/api.ts");
  const streams = [];
  class Stream extends EventTarget {
    constructor(path) {
      super();
      assert.equal(path,"/api/events");
      streams.push(this);
    }
    close() { this.closed = true; }
  }
  const original = Object.fromEntries(["window","document","EventSource"].map(k => [k, Object.getOwnPropertyDescriptor(globalThis,k)]));
  Object.assign(globalThis,{window:new EventTarget(), document:new EventTarget(), EventSource:Stream});
  context.after(() => {
    for (const [k,v] of Object.entries(original)) {
      if (v) Object.defineProperty(globalThis,k,v);
      else delete globalThis[k];
    }
  });
  function hide(value) {
    document.hidden = value;
    document.dispatchEvent(new Event("visibilitychange"));
  }
  const sources = [];
  let active = true, visible = 0;
  const off = subscribe(() => visible++);
  const leave = subscribe(source => sources.push(source), () => active);
  hide(true);
  assert.equal(streams.length,1);
  assert.equal(streams[0].closed,undefined);
  streams[0].dispatchEvent(new MessageEvent("changed",{data:JSON.stringify({source:"tasks"})}));
  assert.equal(visible,0);
  assert.equal(sources.at(-1),"tasks");
  streams[0].dispatchEvent(new Event("error"));
  streams[0].dispatchEvent(new Event("open"));
  assert.equal(sources.at(-1),undefined);
  hide(false);
  assert.equal(visible,1);
  window.dispatchEvent(new Event("pagehide"));
  assert.ok(streams[0].closed);
  window.dispatchEvent(Object.assign(new Event("pageshow"),{persisted:true}));
  assert.equal(streams.length,2);
  assert.equal(visible,2);
  active=false;
  hide(true);
  assert.ok(streams[1].closed);
  leave(); off();
  hide(false);
  assert.equal(streams.length,2);

  window.LifeAgentPair={ios:true};
  let native=0;
  const unbind=subscribe(() => native++, () => true);
  hide(true);
  window.dispatchEvent(new Event("lifeagent:changed"));
  hide(false);
  unbind();
  window.dispatchEvent(new Event("lifeagent:changed"));
  assert.equal(native,3);
  assert.equal(streams.length,2);
});

test("cached text stays visible but expiring labels are masked until verified", async () => {
  let label = "first";
  const feed = createSessionCache({
    read: async (_key, after) => after ? [] : [{seq:1, text:"message", label}],
    pageSize: () => 500, append: (a, b) => a.concat(b), revoked: () => false,
    mask: rows => rows.some(r => r.label) ? rows.map(({seq,text}) => ({seq,text})) : rows,
  });
  const leave = feed.watch("a", () => {});
  await tick();
  assert.equal(feed.snapshot("a").events[0].label,"first");
  leave();
  assert.deepEqual(feed.snapshot("a").events,[{seq:1,text:"message"}]);
  label = "second";
  feed.watch("a", () => {});
  assert.equal(feed.snapshot("a").events[0].text,"message");
  await tick();
  assert.equal(feed.snapshot("a").events[0].label,"second");
  label = undefined;
  feed.invalidateLabels();
  assert.equal(feed.snapshot("a").events[0].label,undefined);
  await tick();
  assert.equal(feed.snapshot("a").events[0].label,undefined);
});

test("a revealed thread follows new rows only if the reader was at the bottom", context => {
  const doc = new EventTarget();
  const el = Object.assign(new EventTarget(), {ownerDocument:doc, clientHeight:300, scrollHeight:700, scrollTop:0});
  const original = globalThis.ResizeObserver;
  let resize;
  globalThis.ResizeObserver = class {
    constructor(callback) { resize = callback; }
    observe(element) { assert.equal(element, el); }
    disconnect() { resize = undefined; }
  };
  context.after(() => {
    if (original) globalThis.ResizeObserver = original;
    else delete globalThis.ResizeObserver;
  });
  const follow = {current:true};
  const binding = observeTail(el, follow, 80);
  binding.align();
  assert.equal(el.scrollTop,700);

  // display:none on a sibling tab, followed by a reveal with no new SSE.
  el.clientHeight = el.scrollHeight = 0;
  binding.align();
  assert.equal(el.scrollTop,700);
  el.clientHeight = 300;
  el.scrollHeight = 1100;
  resize();
  assert.equal(el.scrollTop,1100);
  doc.hidden = true;
  el.scrollHeight = 1300;
  binding.align();
  doc.hidden = false;
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(el.scrollTop,1300);

  // A thumbnail changes the scrollable content without resizing the viewport.
  el.scrollHeight = 1800;
  el.dispatchEvent(new Event("scroll"));
  assert.equal(follow.current,true);
  el.dispatchEvent(new Event("load"));
  assert.equal(el.scrollTop,1800);
  el.scrollTop = 180;
  el.dispatchEvent(new Event("scroll"));
  el.scrollHeight = 1540;
  el.dispatchEvent(new Event("load"));
  assert.equal(el.scrollTop,180);
  el.clientHeight = el.scrollHeight = 0;
  el.dispatchEvent(new Event("scroll"));
  el.clientHeight = 300;
  el.scrollHeight = 1600;
  resize();
  binding.align();
  assert.equal(el.scrollTop,180);
  el.scrollTop = 1299;
  el.dispatchEvent(new Event("scroll"));
  binding.align();
  assert.equal(el.scrollTop,1600);
  binding.disconnect();
  assert.equal(resize,undefined);
  el.scrollHeight = 1800;
  doc.dispatchEvent(new Event("visibilitychange"));
  el.dispatchEvent(new Event("load"));
  assert.equal(el.scrollTop,1600);
});
