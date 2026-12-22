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

test("侧栏和预览用浮层，手机底栏直接进入用量页，未打开时不读取", async context => {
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
  const app = source("App");
  const tabs = app.split('className="tabbar"')[1].split("</nav>")[0];
  assert.match(tabs, /openTab\("sessions"\)[^]*?<MessagesSquare [^]*?openTab\("usage"\)[^]*?<ChartColumn /);
  assert.doesNotMatch(tabs, /<Search |<UsageShortcut/);
  assert.match(app, /className="usage-dialog tab-page"[^]*?<UsagePanel [^]*?<SearchModal inline=/);
  assert.match(source("components/SearchModal"), /if \(inline\) return;[^]*?el.showModal\(\)/);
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

test("套餐额度按电脑、模型组与周期分别显示，已过期和未上报不能显示为零", async context => {
  const server = await createServer({ configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  context.after(() => server.close());
  const { QuotaView } = await server.ssrLoadModule("/src/packages/usage/quota.tsx");
  const { UsagePanel } = await server.ssrLoadModule("/src/packages/usage/index.tsx");
  const names = { codex: "Codex", "claude-code": "Claude Code", agy: "Antigravity CLI" };
  const render = rows => renderToStaticMarkup(createElement(QuotaView, { rows, names, retry: assert.fail }));
  const panel = quota => renderToStaticMarkup(createElement(UsagePanel, { names, load: assert.fail, quota }));
  assert.doesNotMatch(panel(), /套餐额度/);
  assert.match(panel({list: assert.fail, read: assert.fail}), /aria-pressed="false">套餐额度/);
  assert.match(render([]), /还没有连接执行电脑/);
  const view = render([
    { node:"one", runtime:"codex", status:"ok", result:{ plan:"Pro", blocked:true, windows:[
      {minutes:300, remaining_percent:0}, {minutes:10080, remaining_percent:44, resets_at:1},
    ] }},
    { node:"two", runtime:"codex", status:"ok", result:{ windows:[{minutes:1440, remaining_count:0}] }},
    { node:"two", runtime:"agy", status:"ok", result:{ windows:[
      {group:"Gemini Models", minutes:300, remaining_percent:0.001},
      {group:"Gemini Models", minutes:10080, remaining_percent:99.999},
      {group:"Claude and GPT models", minutes:10080, remaining_percent:100},
    ] }},
  ]);
  const cached = render([{node:"one", runtime:"codex", status:"offline", at:1700000000000,
    result:{runtime:"codex",status:"ok",windows:[{minutes:300, remaining_percent:42}, {minutes:1440, remaining_percent:13, resets_at:1}]}}]);
  assert.match(cached, /电脑已离线/);
  assert.match(cached, /仍显示上次结果/);
  assert.match(cached, /剩余 42%/);
  assert.doesNotMatch(cached, /剩余 13%/);
  assert.match(view, /Codex · one/);
  assert.match(view, /Codex · two/);
  assert.match(view, /Pro/);
  assert.match(view, /服务商提示/);
  assert.match(view, /5 小时/);
  assert.match(view, /7 天/);
  assert.match(view, /剩余 0%/);
  assert.match(view, /剩余 0 次/);
  assert.match(view, /已到重置时间/);
  assert.match(view, /未提供重置时间/);
  assert.match(view, /剩余 &lt;0.1%/);
  assert.match(view, /剩余 &gt;99.9%/);
  assert.match(view, /Claude 与 GPT/);
  assert.equal(view.match(/>Gemini</g)?.length, 1);
  assert.doesNotMatch(view, /44%|NaN|合计/);
  const unavailable = render([
    {node:"one", runtime:"claude-code", status:"unreported"},
    {node:"two", runtime:"codex", status:"timeout"},
    {node:"three", status:"offline"}, {node:"four", runtime:"codex", status:"upgrade"},
    {node:"two", runtime:"t3", status:"unsupported"}, {node:"two", runtime:"traecli", status:"missing"},
  ]);
  for (const text of ["/usage","重试查询 Codex · two","电脑已离线","更新执行电脑","模型的服务商","未安装"]) {
    assert.ok(unavailable.includes(text), text);
  }
  assert.doesNotMatch(unavailable, /剩余 0|quota-meter/);
});

test("额度接口按工具独立只读，Android、iOS 和浏览器保留同一查询参数和取消语义", async context => {
  const server = await createServer({ configFile:false, server:{middlewareMode:true, hmr:false, watch:null},
    optimizeDeps:{noDiscovery:true} });
  context.after(() => server.close());
  const {api} = await server.ssrLoadModule("/src/api.ts");
  const oldWindow = globalThis.window, oldFetch = globalThis.fetch;
  context.after(() => {
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
    globalThis.fetch = oldFetch;
  });
  const node = "测试 & +";
  const root = "/api/usage/quota";
  const row = {node, runtime:"codex", status:"ready"};
  const result = {runtime:"codex", status:"unreported"};
  for (const ui of ["web", "android", "ios"]) {
    const signal = new AbortController().signal;
    const requests = [];
    function read(path, method) {
      requests.push([method,path]);
      return JSON.stringify(path === root ? [row] : result);
    }
    const port = {ios:ui === "ios", postMessage(data) {
      assert.equal(ui,"ios");
      const {id,path,method,headers} = JSON.parse(data);
      assert.deepEqual(headers, {});
      port.onmessage({data:JSON.stringify({id,status:200,body:read(path,method)})});
    }};
    globalThis.window = ui === "web" ? {} : {LifeAgentPair:port};
    globalThis.fetch = async (path, init) => {
      assert.notEqual(ui,"ios");
      assert.equal(init.signal,signal);
      assert.equal(init.body,undefined);
      return new Response(read(path,init.method ?? "GET"));
    };
    assert.deepEqual(await api.quota.list(signal),[row]);
    assert.deepEqual(await api.quota.read(node,"codex",signal),result);
    if (ui === "ios") await assert.rejects(api.quota.read(node,"codex",AbortSignal.abort()),{name:"AbortError"});
    assert.deepEqual(requests,[["GET",root],["GET",root+"?node="+encodeURIComponent(node)+"&runtime=codex"]]);
  }
});
