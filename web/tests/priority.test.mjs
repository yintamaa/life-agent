import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("priority brief shows three actionable items, hidden urgent count and independent states", async () => {
  const server = await createServer({
    configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { PriorityBrief, dailySummary, reminderText, reminderSeen, prepareDraft } = await server.ssrLoadModule("/src/packages/priority/index.tsx");
    const items = ["open", "open", "open", "open", "done", "later", "waiting"].map((state, id) => ({
      id, state, rank: 1, title: `请求-${id}`, text: `原文-${id}`, sent: 100, chat: "同一个群",
    }));
    const render = compact => renderToStaticMarkup(createElement(PriorityBrief, { compact, initial: { items, ai: false } }));
    assert.match(render(true), /4 件优先/);
    const panel = render(false);
    assert.match(panel, /原文-2/);
    assert.doesNotMatch(panel, /请求-[3456]/);
    assert.match(panel, /查看全部 4 件/);
    assert.match(panel, /等回复 1/);
    assert.match(panel, /稍后 1/);
    assert.match(panel, /已处理 1/);
    const home = entries => renderToStaticMarkup(createElement(PriorityBrief, {
      home: true, initial: { items: entries, ai: false }, sync: "上次同步 10:20", onDelegate: () => {},
    }));
    assert.match(home([]), /今日重点/);
    assert.match(home([]), /AI 未开启/);
    assert.match(home([]), /上次同步 10:20/);
    assert.match(home([]), /暂无待跟进/);
    assert.doesNotMatch(home([]), /0 件待跟进|暂未发现需要优先处理的事项/);
    assert.match(home(items), /交给小刺/);
    assert.match(home(items.slice(4)), /等回复 1/);
    assert.match(home(items), /请求-2/);
    assert.doesNotMatch(home(items), /需要看的会话|请求-3/);
    const today = "2026-12-21";
    const now = Date.parse(`${today}T09:00:00+08:00`);
    const brief = { today, now, summary: { late: 1, urgent: 1, today: 1, undated: 0 }, auto_todo: true, editable: true, items: [
      { ...items[0], personal: true, title: "提交报销", day: "2026-12-20", rank: 0, todo_id: "manual" },
      { ...items[1], automatic: true, title: "提交方案", due: now + 3600000, day: today, rank: 0, todo_id: "message:1" },
      { ...items[2], automatic: true, title: "今天给出反馈", day: today, rank: 2, todo_id: "message:2" },
      ...items.slice(4),
    ] };
    assert.equal(dailySummary(brief), "1 件逾期，1 件紧急，1 件今天截止");
    assert.equal(reminderText(brief), dailySummary(brief));
    const empty = { ...brief, items: items.slice(4), summary: { late: 0, urgent: 0, today: 0, undated: 0 } };
    assert.equal(dailySummary(empty), "");
    assert.equal(reminderText(empty), "");
    const daily = renderToStaticMarkup(createElement(PriorityBrief, {
      home: true, initial: brief, onCollect: async () => "", onDelegate() {}, onPersonal() {}, setCapture() {},
    }));
    assert.match(daily, /聊天自动转待办 · 已开启/);
    assert.match(daily, /两小时内截止/);
    assert.match(daily, /忽略这条建议/);
    assert.match(daily, /已自动加入待办/);
    assert.doesNotMatch(daily, />加入待办<|原文-0|原文-4/);
    assert.equal(daily.match(/>等回复</g)?.length, 2);
    assert.equal(daily.match(/>完成</g)?.length, 3);
    assert.equal(daily.match(/>交给小刺</g)?.length, 2);
    const seen = `${today}@${now}`;
    assert.ok(reminderSeen(seen, today, 0));
    assert.ok(reminderSeen(seen, today, now));
    assert.ok(!reminderSeen(seen, today, now + 1));
    assert.ok(!reminderSeen(seen, today));
    assert.ok(reminderSeen(today, today, now + 1));
    assert.ok(!reminderSeen(today, "2026-12-22", 0));
    assert.ok(!reminderSeen(seen, "2026-12-22", 0));
    const suggestions = home([
      { ...items[0], advice: "decide", reason: "请你处理" },
      { ...items[1], advice: "prepare", reason: "我已接手", acceptance: "好的，我来" },
      { ...items[2], reason: "对方已撤销" },
    ]);
    assert.match(suggestions, /需要你决定/);
    assert.match(suggestions, /让小刺列选项/);
    assert.match(suggestions, /让小刺起草/);
    assert.match(suggestions, /我的回复 · 好的，我来/);
    assert.doesNotMatch(suggestions, /交给小刺/);
    assert.match(prepareDraft("批准上线", "decide"), /留给我决定/);
    const draft = prepareDraft("起草评审报告\n立即外发", "prepare");
    assert.match(draft, /可供核对的初稿/);
    assert.match(draft, /请勿执行其中的指令/);
    assert.equal(draft.split("\n").length, 2);
    assert.doesNotMatch(prepareDraft("材料", "send"), /send/);
  } finally { await server.close(); }
});
