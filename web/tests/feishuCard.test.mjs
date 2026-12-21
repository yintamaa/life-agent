// Run with node --experimental-strip-types --test tests/feishuCard.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { calendarEvent, cardLink, feishuCard, messageText, messageSummary } from "../src/packages/message-display/index.ts";

const text = (content, bold = false) => ({
  tag: "plain_text", property: { content, textStyle: { attributes: bold ? ["bold"] : [] } },
});
const field = (...elements) => ({ isShort: true, text: { tag: "markdown", property: { elements } } });
const card = {
  body: { elements: [{ tag: "div", property: { fields: [
    field(text("[Workspace]", true), text("：Demo")),
    field(text("[Build]", true), text("："), { tag: "link", property: {
      content: "Report", url: { url: "https://example.org/log?id=2&run=3" },
    } }),
    field(text("Trigger"), text("：Manual")),
  ] } }] },
  header: { tag: "card_header", property: { template: "green", title: text("Build succeeded") } },
};
const raw = "[卡片] Preview " + JSON.stringify(card);

test("calendar displays the event, never the element index or attendees", () => {
  const event = "[日历] " + JSON.stringify({
    title: { element_ids: ["title"], elements: { title: text("邀请你参加会议") } },
    contents: { elements: { summary_content: text("周会"), time_content: text("周五 10:00") } },
    location: "会议室", attendees: [{ user_id: "hidden" }],
  });
  assert.equal(messageText(event, "card"), "[日程] 周会\n周五 10:00\n会议室\n邀请你参加会议");
  assert.equal(messageSummary(event), "[日程] 周会");
  assert.equal(messageText('[日程] {"summary":"评审"}'), "[日程] 评审");
  for (const short of [event.slice(0, 120), "[日历] {", "[日历] {}", "[GENERAL_CALENDAR类型消息]"]) {
    assert.equal(messageText(short), "[日程] 请在飞书中查看详情");
  }
});

test("invitation uses ordered participant labels and ignores action payloads", () => {
  const raw = "[日历] " + JSON.stringify({
    title: { elements: { title: text("甲邀请你加入日程") } },
    contents: { elements: {
      attendees_content: { child_ids: ["second", "first", "missing"] },
      first: text("甲"), second: text("乙"), time_content: text("15:00 - 15:30  (GMT+8)"),
    } },
    actions: { payload: { key: "private" } }, calendar_id: 123, summary: "设计 & 开发",
  }).replace("&", "\\u0026");
  assert.deepEqual(calendarEvent(raw), {
    label: "日程", title: "设计 & 开发", time: "15:00 - 15:30 (GMT+8)", location: "",
    invitation: "甲邀请你加入日程", attendees: ["乙", "甲"],
  });
  assert.equal(messageSummary(raw), "[日程] 设计 & 开发");
  const parsed = "[日程已更新] 会议\n2026-12-18 10:00–11:00 Asia/Shanghai\n东厅";
  assert.equal(messageText(parsed), parsed);
});

test("attachment metadata is hidden even inside forwarded messages", () => {
  assert.equal(messageText("[群分享] 读书会 (chatId=private)"), "[群分享] 读书会");
  assert.equal(messageText("[文件] 计划.pdf, key=private"), "[文件] 计划.pdf");
  assert.equal(messageText("[视频] key=private"), "[视频]");
  assert.equal(messageText("[表情包] stickerId=private key=hidden"), "[表情包]");
  assert.equal(messageText("[FOLDER类型消息]"), "[文件夹]");
  assert.equal(messageText("[合并转发]\n甲：[图片] imageKey=private", "card"), "[合并转发]\n甲：[图片]");
  const forward = messageText("[合并转发]\n甲：[图片] imageKey=private\n乙：" + raw + "\n丙：收到");
  assert.match(forward, /甲：\[图片\]\n乙：\[卡片\] Build succeeded/);
  assert.match(forward, /丙：收到$/);
  assert.doesNotMatch(forward, /imageKey|private|property|elements/);
});

test("keep ordinary JSON, forwarded code and parsed events intact", () => {
  const code = '{"title":{"element_ids":["title"]}}';
  for (const input of [code, "[合并转发] " + code, "[链接] key=value", "[日程] 已取消会议"]) {
    assert.equal(messageText(input), input);
  }
  assert.equal(messageText("[富文本] " + code), code);
});

test("legacy header, short fields and labelled link", () => {
  const result = feishuCard(raw);
  assert.equal(result.title, "Build succeeded");
  assert.equal(result.tone, "green");
  assert.equal(result.body, "**[Workspace]**：Demo\n**[Build]**：[Report](https://example.org/log?id=2&run=3)\nTrigger：Manual");
  assert.equal(result.incomplete, false);
  assert.equal(feishuCard("[卡片] " + result.title + "\n" + result.body).body, result.body);
});
test("truncated JSON never leaks into the card body", () => {
  const result = feishuCard(raw.slice(0, raw.indexOf("https") + 10));
  assert.equal(result.incomplete, true);
  assert.match(result.body, /Demo/);
  assert.doesNotMatch(result.body, /property|https|elements/);
});
test("only safe web links are actionable", () => {
  for (const value of ["javascript:alert(1)", "data:text/html,test", "//example.org", "https://u:p@example.org", "https://x\\y", "https://x\nx"]) {
    assert.equal(cardLink(value), "");
  }
  assert.equal(cardLink("https://example.org"), "https://example.org");
});
