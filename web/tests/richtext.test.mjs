import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const server = await createServer({ configFile: false, envFile: false,
  esbuild: { jsx: "automatic" }, server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true } });
let Md, FeishuBody, EventView, appointments, toItems, messagePreview, richPreview;
before(async () => {
  ({ Md, richPreview } = await server.ssrLoadModule("/src/packages/richtext/index.tsx"));
  ({ appointments } = await server.ssrLoadModule("/src/packages/richtext/calendar.ts"));
  ({ FeishuBody, messagePreview } = await server.ssrLoadModule("/src/components/FeishuContent.tsx"));
  ({ EventView, toItems } = await server.ssrLoadModule("/src/components/TaskDetail.tsx"));
});
after(() => server.close());
const html = (component, props) => renderToStaticMarkup(createElement(component, props));
const md = (text, props = {}) => html(Md, { text, ...props });
const feishu = (text, prefs = {}, type = "text") => html(FeishuBody, {
  message: { type, text }, images: 0, prefs: { cards: true, links: true, ...prefs },
});
const event = (type, text) => html(EventView, { ev: { type, payload: { text } } });
const visible = markup => markup.replace(/<details class="md-source">[\s\S]*?<\/details>/g, "");
const fence = (language, body) => ["\x60\x60\x60" + language, body, "\x60\x60\x60"].join("\n");
const table = [
  "| 酒店 | 每晚含税 | 两晚总价 | 特色 |",
  "| --- | ---: | ---: | :--- |",
  "| [海湾花园酒店](https://example.org/rooms/a(b)?room=1&guests=2) | ¥510 | **¥1,020** | 有窗，含早 |",
  "| [河畔旅馆](https://example.org/b) | ¥420 | ¥840 | 室内泳池<br>近地铁 |",
].join("\n");

test("legacy calendar invitations use the agenda without exposing metadata or actions", () => {
  const content = value => ({ property: { content: value } });
  const text = "[日历] " + JSON.stringify({
    title: { element_ids: ["title"], elements: { title: content("邀请你加入日程") } },
    summary: "设计评审", contents: { elements: {
      time_content: content("15:00 - 15:30"), attendees_content: { child_ids: ["first"] }, first: content("甲"),
    } }, actions: { payload: { key: "private" } },
  });
  for (const type of ["text", "card"]) {
    const rendered = feishu(text, {}, type);
    assert.match(rendered, /md-agenda.*邀请你加入日程.*设计评审.*15:00 - 15:30.*参与者 · 甲/);
    assert.doesNotMatch(rendered, /element_ids|actions|private|md-source/);
  }
  assert.equal(messagePreview(text, true), "[日程] 设计评审");
  assert.equal(messagePreview(text.slice(0, 80), true), "[日程] 请在飞书中查看详情");
  assert.equal(messagePreview(text, false), text);
});

test("only immediately repeated successful results replace the preceding copy", () => {
  const turn = { type: "text", payload: { text: table } };
  const result = { type: "result", payload: { text: table, cost_usd: 2 } };
  assert.deepEqual(toItems([turn, result]).map(row => row.ev), [result]);
  for (const middle of ["user", "state", "tool", "session"]) {
    const items = toItems([turn, { type: middle, payload: {} }, result]);
    assert.equal(items.at(0).ev, turn);
    assert.equal(items.at(-1).ev, result);
  }
  for (const payload of [{ text: table, is_error: true }, { text: table + " " }]) {
    assert.equal(toItems([turn, { ...result, payload }]).length, 2);
  }
});

test("comparison tables in replies, user selections, team and saved results keep links and prices", () => {
  for (const type of ["text", "result", "user", "team_results"]) {
    const output = visible(event(type, "可选房间\n" + table + "\n按含税价比较。"));
    assert.equal(output.match(/<th /g)?.length, 4);
    assert.equal(output.match(/<td /g)?.length, 8);
    assert.equal(output.match(/data-align="right"/g)?.length, 6);
    assert.match(output, /<a href="https:\/\/example.org\/rooms\/a\(b\)\?room=1&amp;guests=2"[^>]+>海湾花园酒店<\/a>/);
    assert.match(output, /<strong>¥1,020<\/strong>/);
    assert.match(output, /室内泳池<br\/>近地铁/);
    assert.doesNotMatch(output, /[|]|---:|]\(https:/);
    assert.match(output, /<\/table>.*<p>按含税价比较。<\/p>/);
  }
});

test("escaped pipes and pipes inside code or a link don't discard the last column", () => {
  const markup = visible(md("字段 | 值\r\n:---: | ---\r\nA\\|B | \x60a|b\x60\r\n[详情](https://example.org/a|b) | **末列**"));
  assert.equal(markup.match(/<td /g)?.length, 4);
  assert.match(markup, /data-align="center"/);
  assert.match(markup, /A\|B/);
  assert.match(markup, /<code class="md-code">a\|b<\/code>/);
  assert.match(markup, /href="https:\/\/example.org\/a\|b"/);
  assert.match(markup, /<strong>末列<\/strong>/);
  assert.match(visible(md("甲|乙\n---|---\n1|2|3")), /1\|2\|3/);
});

test("a clipped table never treats the first hotel as a heading, or a shell pipeline as a table", () => {
  const fragment = visible(md(table.split("\n").slice(2).join("\n")));
  assert.match(fragment, /<table/);
  assert.doesNotMatch(fragment, /<thead>/);
  assert.equal(fragment.match(/<tr>/g)?.length, 2);
  const clipped = visible(md(table.slice(table.indexOf("https://"), table.lastIndexOf(" |"))));
  assert.equal(clipped.match(/<td /g)?.length, 8);
  assert.doesNotMatch(clipped, /<thead>/);
  assert.match(clipped, /¥510/);
  assert.match(clipped, /河畔旅馆/);
  assert.doesNotMatch(clipped, /<\/a>\)/);
  assert.match(clipped, /href="https:\/\/example.org\/rooms\/a\(b\)\?room=1&amp;guests=2"/);
  const balanced = visible(md("https://example.org/a(b) | 1 |\n| x | 2 |"));
  assert.match(balanced, /href="https:\/\/example.org\/a\(b\)"/);
  for (const literal of ["甲 | 乙", "git log | head\nls | sort", "| 甲 | 乙 |", "| 甲 | 乙 |\n| 部分", "ls | sed 's/a/b/'"]) {
    assert.doesNotMatch(md(literal), /<table/);
    assert.equal(md(literal, { fallback: "plain" }), "plain");
  }
});

test("completed markdown previews are distinct from code examples, busy output, and ordinary JSON", () => {
  assert.match(md(fence("markdown", table)), /<table/);
  for (const raw of [fence("bash", table), fence("", table), fence("json", '{"data":[1,2]}'), fence("md", table).slice(0, -3)]) {
    const markup = md(raw);
    assert.match(markup, /<pre class="md-pre"/);
    assert.doesNotMatch(markup, /<table|<a |md-event/);
  }
  for (let i = 1; i < table.length; i += 5) {
    const markup = md(table.slice(0, i));
    assert.doesNotMatch(markup, /<pre class="md-pre"><p>/);
    if (i > table.indexOf("海湾") + 4) assert.match(markup, /海湾/);
  }
  const prose = md("### 需求\n- **标题**\n- \x60git log | head\x60\n\n> 提醒");
  for (const tag of ["strong", "li", "code", "blockquote"]) assert.ok(prose.includes("<" + tag));
});

test("untrusted content cannot inject HTML, open a credential-bearing URL, or fetch an image", () => {
  for (const url of ["javascript:alert(1)", "data:text/html,bad", "//example.org", "https://u:p@example.org", "file:///tmp", "https://example.org\\a"]) {
    const output = md("[入口](" + url + ")");
    assert.doesNotMatch(output, /<a /, url);
  }
  assert.doesNotMatch(md('<img src="bad" onerror="a()">\n\n![封面](https://example.org/p.png)\n\n<script>alert(1)</script>'), /<img|<script/);
  assert.match(md("访问 https://example.org/item。下一句"), /href="https:\/\/example.org\/item"[^>]*rel="noopener noreferrer"[^>]*>https:\/\/example.org\/item<\/a>。下一句/);
  assert.match(md("[**详情**](https://example.org)"), /<strong>详情<\/strong><\/a>/);
  assert.match(md("[日程](https://example.org)"), /<a href="https:\/\/example.org"/);
  assert.match(md("[](https://example.org/item)"), />example.org<\/a>/);
  assert.doesNotMatch(md("[未完成](https://example.org/en"), /<a /);
  assert.doesNotMatch(visible(md(table, { links: false })), /<a |https:/);
});

const start = { timestamp: "1735689600", timezone: "Asia/Shanghai" };
const end = { timestamp: "1735693200000", timezone: "Asia/Shanghai" };
const sample = { summary: "产品同步", start_time: start, end_time: end, location: { name: "青松", address: "三层" },
  app_link: "https://example.org/event" };
const json = JSON.stringify({ code: 0, data: { items: [sample] } }, null, 2);

test("list and quote previews keep the headings when rows are cut off, without changing reply search", async () => {
  const heading = "[表格] 酒店 · 每晚含税 · 两晚总价 · 特色";
  assert.equal(messagePreview(table.slice(0, 98), false), heading);
  assert.equal(messagePreview("[富文本] " + table, true), heading);
  assert.equal(messagePreview("[卡片] 发布成功\n报告", true), "[卡片] 发布成功");
  assert.match(richPreview(fence("json", json)), /^\[日程\] 产品同步 · .*08:00/);
  assert.equal(richPreview(JSON.stringify(sample).slice(0, 56)), "[日程] 产品同步");
  for (const raw of ["git log | head", "甲 | 乙\n下一行", fence("sh", table), '{"action":{"summary":"secret","start_time":{}}}']) {
    assert.equal(richPreview(raw), undefined);
  }
  const { workMessages } = await server.ssrLoadModule("/src/lib/workMessages.ts");
  const { ActivityInbox, filterActivity } = await server.ssrLoadModule("/src/packages/inbox/activity.tsx");
  const updated_at = "2026-12-19T01:02:03Z", runtime = "codex";
  const items = workMessages([{ id: "a", status: "idle", result: table, updated_at, runtime }],
    [{ id: "b", node: "demo", state: "idle", last_text: json, updated_at, runtime }]);
  assert.equal(items[0].preview, heading);
  assert.equal(filterActivity(items, "all", "海湾花园", new Set()).length, 1);
  const rendered = html(ActivityInbox, { items, state: "ok", onOpen() {}, onRefresh() {}, onCreate() {} });
  assert.match(rendered, /\[表格\] 酒店/);
  assert.match(rendered, /\[日程\] 产品同步/);
  assert.doesNotMatch(rendered, /start_time|https:|---:/);
});

test("Feishu v4 JSON and fenced results have a readable agenda and retain the source", () => {
  for (const text of [json, fence("json", json), "今天的安排\n\n" + fence("", json) + "\n\n以上为本地时间。"]) {
    const markup = event("text", text);
    const body = visible(markup);
    assert.match(body, /产品同步/);
    assert.match(body, /2025-01-01 08:00–09:00 Asia\/Shanghai/);
    assert.match(body, /青松 · 三层/);
    assert.match(body, /<a href="https:\/\/example.org\/event"/);
    assert.doesNotMatch(body, /<pre|timestamp|start_time|app_link/);
    assert.match(markup, /查看原文[\s\S]*start_time/);
  }
});

test("a lead-in or archived card title doesn't hide the calendar payload", () => {
  for (const output of [
    md("今天的安排如下\n" + json),
    md("[卡片] 会议提醒 " + json),
    feishu("[卡片] 会议提醒 " + json),
    feishu("[卡片] 会议提醒\n" + json, {}, "card"),
  ]) {
    const body = visible(output);
    assert.match(body, /今天的安排如下|会议提醒/);
    assert.match(body, /md-event.*产品同步.*08:00–09:00.*青松/);
    assert.doesNotMatch(body, /start_time|timestamp|app_link/);
    assert.match(output, /查看原文[\s\S]*start_time/);
  }
  const closed = feishu("[卡片] 会议提醒 " + json, { cards: false, links: false });
  assert.doesNotMatch(closed, /<a |<details open/);
  assert.doesNotMatch(feishu('[卡片] 测试 {"action":"hide","start_time":'), /md-event|hide|start_time/);
  assert.doesNotMatch(md(fence("bash", "echo\n" + json)), /md-event/);
});

test("consecutive LarkAgentX summaries stay separate in chat and in text fences", () => {
  const group = "[日程] 培训\n2026-12-22 全天\n礼堂\n[日程已更新] 例会\n2026-12-23 09:00–10:00 Asia/Shanghai\n一楼";
  for (const output of [md(group), feishu(group), md(fence("text", group)), md("下周安排\n" + group)]) {
    const body = visible(output);
    assert.equal(body.match(/class="md-event"/g)?.length, 2);
    assert.match(body, /培训.*全天.*礼堂.*日程已更新.*例会.*09:00–10:00.*一楼/);
  }
  assert.doesNotMatch(md("[日程](https://example.org)\n[地点](https://example.org/a)"), /md-event/);
});

test("all-day end is exclusive, zones stay explicit, inactive cards never advertise stale details", () => {
  const days = { summary: "出行", start_time: { date: "2026-04-01" }, end_time: { date: "2026-04-04" } };
  const rows = appointments(JSON.stringify({ data: { events: [days, sample] } }));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].when, "2026-04-01 至 2026-04-03 全天");
  const cross = { ...sample, end_time: { ...end, timezone: "America/New_York" } };
  assert.equal(appointments(JSON.stringify(cross))[0].when, "2025-01-01 08:00 Asia/Shanghai – 2024-12-31 20:00 America/New_York");
  for (const status of ["cancelled", "invalid"]) {
    const body = visible(md(JSON.stringify({ ...sample, status })));
    assert.match(body, /取消|失效/);
    assert.doesNotMatch(body, /青松|Shanghai|查看日程/);
  }
  for (const bad of [
    { title: "测试", start_time: 1735689600 }, { ...sample, start_time: { ...start, timezone: "Bad/Zone" } },
    { items: [sample, { id: 1 }] }, { ...days, start_time: { date: "2026-02-31" } },
    { ...days, end_time: { date: "2026-02-03" } }, { ...sample, start_time: "2025-01-01T73:00" },
    { ...sample, start_time: end, end_time: start },
    { summary: "检查", start_time: "2026-03-04 10:00", timezone: "Unknown/Zone" },
  ]) {
    const text = JSON.stringify(bad);
    assert.equal(appointments(text), undefined);
    assert.doesNotMatch(md(fence("json", text)), /md-event/);
  }
});

test("general calendar payloads can be updated, expired, or all-day without inventing a location", () => {
  const basicEventInfo = { summary: "培训", startTime: 1735689600, endTime: 1735776000, isAllDay: true,
    startTimezone: "Asia/Shanghai", meetingRooms: ["礼堂", "礼堂"] };
  const body = cardStatus => visible(md(JSON.stringify({ rsvpCardInfo: { basicEventInfo, cardStatus } })));
  assert.match(body("UPDATED"), /日程已更新.*培训.*2025-01-01 全天.*礼堂/);
  assert.doesNotMatch(body("INVALID"), /2025|礼堂/);
  assert.match(body("INVALID"), /已失效/);
  const typed = { summary: "会议", start_time: "2025-01-01T02:30:00+02:00", timezone: "Asia/Shanghai" };
  assert.match(visible(md(JSON.stringify(typed))), /2025-01-01 08:30 Asia\/Shanghai/);
  assert.doesNotMatch(visible(md(JSON.stringify({ ...sample, app_link: "javascript:alert(1)" }))), /<a /);
});

test("LarkAgentX summary, placeholder and display preferences work inside message bubbles", () => {
  const summary = "[日程已更新] 例会\n2026-04-09 09:00–09:30 Asia/Shanghai\n一层会议室";
  assert.match(visible(feishu(summary)), /<details open="" class="md-event".*日程已更新.*例会.*09:30.*一层会议室/);
  assert.match(visible(feishu("[GENERAL_CALENDAR类型消息]")), /请在飞书中查看详情/);
  assert.doesNotMatch(visible(feishu("[日程卡片已失效] 例会\n2026-04-09 09:00–09:30\n旧地址")), /09:30|旧地址/);
  for (const raw of [json, summary, "[卡片] " + json]) {
    const closed = feishu(raw, { cards: false, links: false });
    assert.match(closed, /<details class="md-event"/);
    assert.doesNotMatch(closed, /<a |<details open/);
  }
  for (const raw of [table, "[富文本] " + table, "[卡片] 比较\n" + table]) {
    const markup = feishu(raw, { links: false });
    assert.match(markup, /<table/);
    assert.doesNotMatch(markup, /<a /);
  }
  assert.match(feishu("[卡片] 发布成功\n报告", {}, "card"), /class="im-card".*发布成功.*报告/);
  assert.match(feishu("普通正文 [表情:OK]"), /bubble-text.*普通正文 👌/);
  assert.match(feishu("[图片]", {}, "image"), /暂无可用预览/);
  const rich = html(FeishuBody, { message: { type: "text", text: "[富文本] [图片]" + table }, images: 1,
    prefs: { cards: true, links: false, inline: true }, renderImage: (index, enabled) => "media " + index + " " + enabled });
  assert.match(rich, /media 0 true.*<table/);
  assert.doesNotMatch(rich, /<a /);
});

test("the same visible event is formatted for each runtime and only in the intended contexts", () => {
  for (const runtime of ["codex", "claude-code", "agy", "t3", "traecli"]) {
    const output = type => html(EventView, { ev: { type, payload: { runtime, text: table } } });
    assert.match(output("text"), /<table/);
    assert.match(output("result"), /<table/);
    for (const type of ["thinking", "log", "tool_result", "error"]) {
      assert.doesNotMatch(output(type), /<table|<a /);
    }
  }
});

test("an existing reply and a comparison table resolve thumbnails against that exact event", () => {
  const files = ["notebook", "pixel", "felt"].map(n => "docs/ux/moki/" + n + ".png");
  const names = ["方案 A", "方案 B", "方案 C"];
  const reply = files.map((p, i) => "### " + names[i] + "\n![" + names[i] + "](" + p + ")").join("\n\n");
  const links = ["方案 | 风格", "--- | ---", ...files.map((p, i) => "[" + names[i] + "](" + p + ") | 对照")].join("\n");
  for (const [type, seq, text] of [["text", 58, reply], ["result", 58, reply], ["result", 48, links]]) {
    const markup = visible(html(EventView, { session: "sample", ev: { type, seq, payload: { text } } }));
    assert.equal(markup.match(/<img /g)?.length, 3);
    assert.equal(markup.match(/loading="lazy"/g)?.length, 3);
    assert.doesNotMatch(markup, /!\[|href="docs/);
    for (const [i, path] of files.entries()) {
      assert.ok(markup.includes('src="/api/tasks/sample/events/' + seq + '/image?ref=' + encodeURIComponent(path) + '"'));
      assert.ok(markup.includes('aria-label="查看大图 · ' + names[i] + '"'));
    }
  }
  const thumb = "![图](a.png)";
  const from = (type, session, is_error) => html(EventView, { session, ev: { type, seq: 256, payload: { text: thumb, is_error } } });
  assert.match(from("text", "x:my%20node:codex:abc"), /src="\/api\/outside\/my%20node\/codex%3Aabc\/events\/256\/image\?ref=a.png"/);
  for (const rendered of [from("user", "sample"), from("result", "sample", true), from("text"), from("thinking", "sample")]) {
    assert.doesNotMatch(rendered, /<img|\/image\?/);
    assert.match(rendered, /a.png/);
  }
  assert.equal(richPreview(thumb), "[图片] 图");
});

test("image previews respect the host, message display preferences, and code examples", () => {
  const uri = "data:image/png;base64,iVBORw0KGgo=";
  const src = "![示例](" + uri + ")";
  assert.match(md(src, { fallback: "plain" }), /<img src="data:image\/png;base64,/);
  assert.match(feishu(src, { inline: true }), /<img src="data:image\/png;base64,/);
  assert.match(feishu(src, { inline: false }), /查看图片/);
  assert.doesNotMatch(feishu(src, { inline: false }), /<img/);
  const imageURL = path => "/approved/" + encodeURIComponent(path);
  for (const ref of ["file:///tmp/a.png", "https://u:p@example.org/b.png", "//a.org/a.png", "javascript:go()", "data:image/svg+xml;base64,AA==", "/api/config", "unsafe.svg"]) {
    assert.doesNotMatch(md("![图](" + ref + ")", { imageURL }), /<img|<a /, ref);
  }
  for (const code of [fence("sh", "![图](a.png)"), "`![图](a.png)`", "![图](a.png"]) {
    assert.doesNotMatch(md(code, { imageURL }), /<img/);
  }
  const web = "![封面](https://example.org/p.png)";
  assert.match(feishu(web), /href="https:\/\/example.org\/p.png"[^>]*rel="noopener noreferrer"/);
  assert.doesNotMatch(feishu(web), /<img/);
  assert.doesNotMatch(feishu(web, { links: false }), /<img|<a |example.org/);
  assert.match(md("[![图](a.png)](https://example.org)", { imageURL }), /<img .*<a href="https:\/\/example.org"/);
  assert.doesNotMatch(md("[![图](a.png)](https://example.org)", { imageURL }), /<a [^>]+><(img|button|a) /);
});

test("a long data image never exposes its base64 payload in a clipped conversation row", () => {
  const src = "![报告](data:image/png;base64," + "A".repeat(800) + ")";
  assert.equal(richPreview(src), "[图片] 报告");
  assert.equal(richPreview(src.slice(0, 80)), "[图片] 报告");
  assert.equal(messagePreview(src, false, "text"), "[图片] 报告");
  assert.equal(messagePreview("[富文本] " + src, true, "text"), "[图片] 报告");
  assert.equal(messagePreview("![外部图片](https://example.invalid/test.png)", false, "text"), "[图片] 外部图片");
  assert.equal(messagePreview("[图片] image_key=sample", true, "image"), "[图片]");
});

test("search, quotes and activity keep the introduction before an image or comparison table", async () => {
  const image = "### 设计方向\n![方案 A](docs/a.png)\n\n### 其他\n![方案 B](docs/b.png)";
  const comparison = "对比两种风格。\r\n\r\n| 方案 | 风格 |\r\n|---|---|\r\n| [A](docs/a.png) | 像素 |";
  const clipped = "请看 ![插图](data:image/png;base64," + "A".repeat(60);
  assert.equal(messagePreview(image, false), "设计方向 [图片] 方案 A");
  assert.equal(messagePreview("[富文本] " + clipped, true), "请看 [图片] 插图");
  assert.equal(messagePreview("更新了\n\n![](https://example.org/a.png)", false), "更新了 [图片]");
  assert.equal(messagePreview(comparison, false), "对比两种风格。 [表格] 方案 · 风格");
  assert.equal(messagePreview("请看\n" + table, false), "请看 [表格] 酒店 · 每晚含税 · 两晚总价 · 特色");
  for (const raw of ["演示 \\![示例](a.png)", "语法 \x60![示例](a.png)\x60", fence("md", image),
    fence("md", comparison), '{"action":"![示例](a.png)"}', "说明\n| 第一列 | 第二列 |"]) {
    assert.equal(richPreview(raw), undefined, raw);
  }
  const { workMessages } = await server.ssrLoadModule("/src/lib/workMessages.ts");
  const { ActivityInbox, filterActivity } = await server.ssrLoadModule("/src/packages/inbox/activity.tsx");
  const task = { id: "a", status: "idle", result: image, updated_at: "2026-12-19T01:02:03Z", runtime: "codex" };
  const items = workMessages([task], []);
  assert.equal(filterActivity(items, "all", "方案 B", new Set()).length, 1);
  const rendered = html(ActivityInbox, { items, state: "ok", onOpen() {}, onRefresh() {}, onCreate() {} });
  assert.match(rendered, /设计方向 \[图片\] 方案 A/);
  assert.doesNotMatch(rendered, /docs\/|!\[|###/);
});
