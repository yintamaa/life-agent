import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";

for (const mode of ["development", "test", "production"]) test(mode + " preserves errors and never acknowledges a failed write", async t => {
  const server = await createServer({ configFile: false, envFile: false, mode,
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  try {
    const { api } = await server.ssrLoadModule("/src/api.ts");
    const transport = t.mock.method(globalThis, "fetch", async () => new Response("", { status: 500 }));
    await assert.rejects(api.counts(), { status: 500 });
    transport.mock.mockImplementation(async () => { throw new TypeError("offline"); });
    await assert.rejects(api.ask("test"), /offline/);
    transport.mock.mockImplementation(async () => Response.json({ approvals: 7 }));
    assert.deepEqual(await api.counts(), { approvals: 7 });
    assert.equal(transport.mock.callCount(), 3);
  } finally {
    await server.close();
  }
});

test("computer changes coalesce and only paired Android pickers recheck in the foreground", async t => {
  const server = await createServer({ configFile: false, envFile: false,
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  let stream;
  try {
    const { watchNodes } = await server.ssrLoadModule("/src/api.ts");
    globalThis.window = new EventTarget();
    globalThis.document = new EventTarget();
    globalThis.EventSource = class extends EventTarget {
      constructor() { super(); stream = this; }
      change(source) { this.dispatchEvent(new MessageEvent("changed", { data: JSON.stringify({source}) })); }
      close() { this.closed = true; }
    };
    const pending = [];
    const stop = watchNodes(() => new Promise(resolve => pending.push(resolve)));
    stream.change("tasks");
    assert.equal(pending.length, 0);
    stream.change("nodes");
    stream.change("nodes");
    stream.change("nodes");
    assert.equal(pending.length, 1);
    pending[0]();
    await Promise.resolve();
    assert.equal(pending.length, 2);
    stream.change("nodes");
    stop();
    pending[1]();
    await Promise.resolve();
    assert.equal(pending.length, 2);
    assert.equal(stream.closed, true);

    // The iOS bridge doesn't label event sources. Do not ignore it.
    window.LifeAgentPair = { ios: true };
    let calls = 0;
    t.mock.timers.enable({apis: ["setTimeout", "setInterval"]});
    const detach = watchNodes(async () => { calls++; });
    window.dispatchEvent(new Event("lifeagent:changed"));
    window.dispatchEvent(new Event("lifeagent:changed"));
    t.mock.timers.tick(1000);
    await Promise.resolve();
    assert.equal(calls, 1);
    window.dispatchEvent(new Event("lifeagent:changed"));
    detach();
    t.mock.timers.tick(1000);
    assert.equal(calls, 1);
    window.LifeAgentPair = {};
    const closeAndroid = watchNodes(async () => { calls++; });
    document.hidden = true;
    t.mock.timers.tick(5000);
    assert.equal(calls, 1);
    document.hidden = false;
    t.mock.timers.tick(5000);
    await Promise.resolve();
    assert.equal(calls, 2);
    closeAndroid();
    t.mock.timers.tick(5000);
    assert.equal(calls, 2);
    t.mock.timers.reset();
  } finally {
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.EventSource;
    await server.close();
  }
});
