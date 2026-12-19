import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";

test("normal client preserves initial errors and never acknowledges a failed write", async t => {
  const server = await createServer({ configFile: false, envFile: false, mode: "development",
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  try {
    const { api, isMock } = await server.ssrLoadModule("/src/api.ts");
    const transport = t.mock.method(globalThis, "fetch", async () => new Response("", { status: 500 }));
    await assert.rejects(api.counts(), { status: 500 });
    transport.mock.mockImplementation(async () => { throw new TypeError("offline"); });
    await assert.rejects(api.ask("test"), /offline/);
    assert.equal(isMock(), false);
    transport.mock.mockImplementation(async () => Response.json({ approvals: 7 }));
    assert.deepEqual(await api.counts(), { approvals: 7 });
    assert.equal(transport.mock.callCount(), 3);
  } finally {
    await server.close();
  }
});
