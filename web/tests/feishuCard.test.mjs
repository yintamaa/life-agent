// Run with node --experimental-strip-types --test tests/feishuCard.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { cardLink, feishuCard } from "../src/lib/feishuCard.ts";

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
