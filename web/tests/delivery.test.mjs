import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

test("首次进入交付页能直接找到官方工具、登录入口和配置示例", async t => {
  const server = await createServer({ configFile: false, envFile: false, appType: "custom",
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true }, esbuild: { jsx: "automatic" } });
  t.after(() => server.close());
  const { DeliverySetup } = await server.ssrLoadModule("/src/components/Deliveries.tsx");
  const page = renderToStaticMarkup(createElement(DeliverySetup));
  assert.match(page, /npm install -g @lark-project\/meegle@1\.0\.30 --ignore-scripts/);
  assert.match(page, /meegle auth login --host project.feishu.cn/);
  assert.match(page, /adapter: meegle/);
  assert.match(page, /github.com\/yintamaa\/moki-xiaoci\/blob\/main\/docs\/knowledge\/meego-delivery.md/);
  assert.doesNotMatch(page, /<input|<button/);
});
