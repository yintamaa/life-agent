import { test } from "node:test";
import assert from "node:assert/strict";
import { createDrafts } from "../src/packages/composer/drafts.ts";
import { createSubmissionGroup } from "../src/packages/composer/submission.ts";
import { createOutbox } from "../src/packages/composer/outbox.ts";
import { draftStorage } from "../src/packages/phone/draftStorage.ts";

function memory() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
}

const write = (book, key, text, fields = {}) => book.replace(key, book.read(key), { text, fields });

test("the last edited draft stays first across reloads, without publishing each keystroke to navigation", () => {
  const db = memory(), open = () => createDrafts({ storage: () => db });
  const book = open();
  write(book, "new:", "one");
  write(book, "new:agy", "two");
  write(book, "new:codex", "   ");
  const keys = book.keys();
  write(book, "new:agy", "second");
  assert.equal(book.keys(), keys);
  assert.deepEqual(keys, ["new:agy", "new:"]);
  write(book, "new:", "first");
  const second = open();
  assert.deepEqual(second.keys(), ["new:", "new:agy"]);
  second.clear("new:", second.read("new:"));
  assert.deepEqual(open().keys(), ["new:agy"]);
});

test("new session destinations and unfinished replies survive reload without sharing content", () => {
  const db = memory();
  const open = () => createDrafts({ storage: () => db });
  const book = open();
  const fields = { target: "laptop\0project", path: "/repo", runtime: "codex", model: "sample", effort: "high" };
  write(book, "new:", "中文\n  未写完 🌿", fields);
  write(book, "new:agy", "from tool");
  write(book, "task:A", "reply");
  write(book, "assistant-new", "topic");
  write(book, "assistant-B", "current");
  write(book, "today-ask", "today");
  const restored = open();
  assert.equal(restored.read("new:").text, "中文\n  未写完 🌿");
  assert.deepEqual(restored.read("new:").fields, fields);
  assert.equal(restored.read("new:agy").text, "from tool");
  assert.equal(restored.read("task:A").text, "reply");
  assert.equal(restored.read("task:B").text, "");
  assert.equal(restored.read("assistant-new").text, "topic");
  assert.equal(restored.read("assistant-B").text, "current");
  assert.equal(restored.read("today-ask").text, "today");
  restored.clear("new:", restored.read("new:"));
  assert.equal(open().read("new:").text, "");
  assert.equal(open().read("task:A").text, "reply");
});

test("a delayed receipt is bound to the submitted revision even after retyping the exact text", async () => {
  const book = createDrafts();
  const submit = createSubmissionGroup()();
  let finish, calls = 0, accepted;
  write(book, "id", "identical");
  const submitted = book.read("id");
  const send = () => submit.run(() => new Promise(resolve => { calls++; finish = resolve; }),
    task => { accepted = task; book.clear("id", submitted); });
  const pending = send();
  await send();
  assert.equal(calls, 1);
  book.clear("id", submitted);
  write(book, "id", "identical");
  finish({ id: "created" });
  await pending;
  assert.equal(accepted.id, "created");
  assert.equal(book.read("id").text, "identical");
  const current = book.read("id");
  await submit.run(async () => { throw Error("offline"); }, () => book.clear("id", current));
  assert.equal(submit.snapshot().error, "offline");
  assert.equal(book.read("id"), current);
  await submit.run(async () => 1, () => book.clear("id", current));
  assert.equal(book.read("id").text, "");
});

test("restoring an uncertain request keeps only editable content and its retry key", () => {
  const db = memory();
  const open = () => createDrafts({ storage: () => db });
  const book = open();
  book.replace("new:", book.read("new:"), { text: "pending", fields: {}, retryKey: "one",
    images: ["do-not-store"], token: "do-not-store", ticket: "do-not-store", autoSend: true });
  assert.doesNotMatch(db.getItem("drafts"), /do-not-store|autoSend/);
  const next = open();
  assert.equal(next.read("new:").retryKey, "one");
  write(next, "new:", "edited");
  assert.equal(open().read("new:").retryKey, undefined);
  const outbox = createOutbox("review first", true);
  assert.equal(outbox.begin("send", () => "ticket"), undefined);
  assert.deepEqual(outbox.snapshot().images, []);
  assert.equal(outbox.snapshot().skill, "");
  outbox.acknowledge();
  assert.equal(outbox.begin("send", () => "ticket").key, "ticket");
});

test("expired, corrupt and malformed cache data is discarded without dropping valid entries", () => {
  const db = memory();
  const open = () => createDrafts({ storage: () => db });
  db.setItem("drafts", "{");
  assert.equal(open().read("new:").text, "");
  assert.equal(db.getItem("drafts"), null);
  const now = Date.now();
  db.setItem("drafts", JSON.stringify([
    null, {}, ["x", { text: "unsafe", fields: { model: 42 }, updated: now }],
    ["old", { text: "expired", fields: {}, updated: now - 86400000 }],
    ["ok", { text: "good", fields: {}, updated: now }],
  ]));
  const book = open();
  assert.equal(book.read("ok").text, "good");
  assert.equal(book.read("old").text, "");
  assert.equal(book.read("x").text, "");
  assert.doesNotMatch(db.getItem("drafts"), /unsafe|expired/);
});

test("blocked storage degrades to memory, quota failure cannot resurrect an outdated draft", () => {
  const book = createDrafts({ storage: () => { throw Error("blocked"); } });
  assert.equal(book.limited(), false);
  write(book, "task:1", "keep");
  assert.equal(book.limited(), true);
  assert.equal(book.read("task:1").text, "keep");
  const db = memory();
  const next = createDrafts({ storage: () => db });
  write(next, "task:1", "stale");
  const save = db.setItem;
  db.setItem = () => { throw Error("quota"); };
  write(next, "task:1", "latest");
  assert.equal(next.read("task:1").text, "latest");
  assert.equal(next.limited(), true);
  assert.equal(db.getItem("drafts"), null);
  db.setItem = save;
  write(next, "task:1", "saved");
  assert.equal(next.limited(), false);
  next.clear("task:1", next.read("task:1"));
  assert.equal(db.getItem("drafts"), null);
});

test("browser tab, paired device and a replacement pairing have isolated drafts", t => {
  const original = globalThis.window;
  t.after(() => { if (original) globalThis.window = original; else delete globalThis.window; });
  globalThis.window = { localStorage: memory(), sessionStorage: memory() };
  const open = revision => createDrafts({ storage: draftStorage("drafts", revision) });
  write(open(), "key", "session only");
  const first = open("0");
  assert.equal(first.read("key").text, "");
  write(first, "key", "on phone");
  assert.equal(open("0").read("key").text, "on phone");
  assert.equal(open().read("key").text, "session only");
  window.sessionStorage = memory();
  assert.equal(open().read("key").text, "");
  const paired = open("1");
  assert.equal(paired.read("key").text, "");
  write(paired, "key", "new phone draft");
  first.clear("key", first.read("key"));
  assert.equal(open("1").read("key").text, "new phone draft");
});
