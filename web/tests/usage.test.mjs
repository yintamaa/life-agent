import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { readFileSync } from "node:fs";

const days = Array.from({length: 30}, (_, index) => new Date(Date.UTC(2026, 11, index - 8)).toISOString().slice(0, 10));
const row = { day: days[29], hour: 5, runtime: "codex", model: "model", workspace: "repo", node: "one",
  input_tokens: 15, output_tokens: 3, cached_input_tokens: 8, cache_write_input_tokens: 2,
  records: 2, reported: 1, priced: 1, cost_usd: 0.0012 };

test("侧栏、手机底栏和窄屏预览直接打开同一用量浮层，未打开时不读取", async context => {
  const server = await createServer({ configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  context.after(() => server.close());
  const { UsageButton } = await server.ssrLoadModule("/src/packages/usage/index.tsx");
  const render = label => renderToStaticMarkup(createElement(UsageButton, {
    label, names: {}, load: () => assert.fail("打开前不应读取用量"),
  }));
  for (const view of [render(), render("用量")]) {
    assert.match(view, /aria-label="用量统计" title="用量统计" aria-haspopup="dialog" aria-expanded="false"/);
    assert.match(view, /<svg/);
    assert.doesNotMatch(view, /<dialog|usage-panel/);
  }
  assert.match(render("用量"), /<span>用量<\/span>/);
  const source = path => readFileSync(new URL(`../src/${path}.tsx`, import.meta.url), "utf8");
  assert.match(source("components/Sidebar"), /className="rail-top"[^]*?<UsageShortcut\s*\/>[^]*?className="rail-search"/);
  assert.match(source("App"), /className="tabbar"[^]*?<UsageShortcut tab\s*\/>[^]*?aria-label=\{tr\("更多页面"\)\}/);
  assert.match(source("components/AgentPanel"), /className="agent-panel-bar"[^]*?<UsageShortcut\s*\/>/);
});

test("用量统计按回执拆分缓存，同名项目按电脑区分，支持未上报及真实零值", async context => {
  const server = await createServer({ configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  context.after(() => server.close());
  const { breakdown, sum, total, parts } = await server.ssrLoadModule("/src/packages/usage/stats.ts");
  const { UsageView, TurnUsage } = await server.ssrLoadModule("/src/packages/usage/index.tsx");
  const names = { codex: "Codex" };
  const rows = [row, { ...row, node: "two", model: "", runtime: "new", hour: 12 }];
  assert.equal(total(sum(rows)), 36);
  assert.deepEqual(parts(row).map(([, value]) => value), [5,8,2,3]);
  assert.deepEqual(breakdown(rows, "workspace", names).map(item => item.label), ["repo · one", "repo · two"]);
  assert.deepEqual(breakdown(rows, "hour", names).map(item => item.label), ["05:00 – 05:59", "12:00 – 12:59"]);
  assert.equal(breakdown(rows, "model", names)[1].label, "未记录模型");
  assert.equal(breakdown([row, row], "node", names)[0].stats.records, 4);
  const render = entries => renderToStaticMarkup(createElement(UsageView, { names, report: { days, rows: entries } }));
  const view = render([...rows, { ...row, day: days[0] }]);
  assert.match(view, /Codex/);
  assert.match(view, /4 条记录中，2 条上报 Token/);
  assert.match(view, /缓存命中率 53.3%/);
  assert.match(view, /\$0\.0024/);
  assert.match(view, /近 7 天<\/span><strong>36</);
  assert.match(view, /近 30 天<\/span><strong>54</);
  assert.equal(view.match(/aria-label="2026-/g)?.length, 30);
  assert.match(render([]), /这段时间没有用量记录/);
  const zero = { ...row, input_tokens: 0, output_tokens: 0, cached_input_tokens: 0, cache_write_input_tokens: 0, priced: 0, cost_usd: 0 };
  assert.match(render([zero]), /<strong class="usage-total">0</);
  const missing = render([{ ...zero, reported: 0 }]);
  assert.match(missing, /<strong class="usage-total">未上报</);
  assert.match(missing, /费用未上报/);
  assert.doesNotMatch(missing, /NaN|\$0|>0 Token/);
  const turn = props => renderToStaticMarkup(createElement(TurnUsage, props));
  assert.equal(turn({ input_tokens: 3100 }), "");
  assert.match(turn({ usage: row, cost_reported: true }), /18 Token · \$0\.00/);
  assert.match(turn({ cost_usd: 0.00001 }), /&lt; \$0.0001/);
});
