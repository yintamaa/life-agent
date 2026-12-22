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
