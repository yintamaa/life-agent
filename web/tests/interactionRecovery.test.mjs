import { test } from "node:test";
import assert from "node:assert/strict";
import { createReplyDrafts } from "../src/packages/composer/replyDraft.ts";
import { createSubmissionGroup } from "../src/packages/composer/submission.ts";
import { checkRepo, chooseRepo } from "../src/packages/controls/repoTarget.ts";

test("delayed reply cannot clear a new draft or leak a quote into another conversation", () => {
  const drafts = createReplyDrafts();
  const a = drafts("a");
  const leave = a.subscribe(() => {});
  a.edit("before", { id: "one" });
  const first = a.begin("first", () => "one", true);
  leave();
  assert.equal(drafts("a").begin("again", () => "two", true), undefined);
  assert.equal(drafts("b").snapshot().quote, undefined);
  a.edit("after", { id: "two" });
  first.finish();
  assert.equal(drafts("a").snapshot().text, "after");
  assert.equal(drafts("a").snapshot().quote.id, "two");
});

test("uncertain reply preserves the original operation and explicit edits survive a failure", () => {
  const a = createReplyDrafts()("a");
  a.subscribe(() => {});
  a.edit("draft", { id: 1 });
  const first = a.begin("q1", () => "one", true);
  first.finish("timeout", true);
  assert.equal(a.snapshot().quote.id, 1);
  const retry = a.begin("q1", () => "two", true);
  assert.equal(retry.key, first.key);
  a.edit("new");
  retry.finish("timeout", true);
  assert.equal(a.snapshot().text, "new");
  assert.equal(a.begin("q2", () => "three", false).key, "three");
});

test("home and assistant share the send lock but receive separate results", async () => {
  const entry = createSubmissionGroup();
  const home = entry(), chat = entry();
  let done, count = 0;
  const push = () => { count++; };
  const request = home.run(() => new Promise(resolve => { done = resolve; }), push);
  await chat.run(push, push);
  assert.equal(count, 0);
  done();
  await request;
  assert.equal(count, 1);
  assert.equal(home.snapshot().accepted, true);
  assert.equal(chat.snapshot().accepted, false);
  await chat.run(async () => { throw Error("offline"); }, push);
  assert.equal(chat.snapshot().error, "offline");
  assert.equal(home.snapshot().error, "");
  assert.equal(home.pending(), false);
});

test("a changed or removed repository cannot silently redirect the draft", () => {
  const a = { repo: "a", agent: "one", mode: "notify", paused: false };
  const b = { ...a, repo: "b" };
  const selected = chooseRepo([a, b], "a");
  assert.equal(checkRepo(selected, [b, a]), selected);
  for (const row of [b, { ...a, paused: true }, { ...a, mode: "auto" }, { ...a, agent: "two" }]) {
    const lost = checkRepo(selected, [row]);
    assert.equal(lost.repo, "");
    assert.equal(checkRepo(lost, [a]).repo, "");
  }
});

test("an open warning follows the interface language and keeps the repository name intact", () => {
  let english = false;
  const label = (source, repo) => english ? `Reselect ${repo}` : source.replace("{0}", () => repo);
  const lost = chooseRepo([], "今天 $&", label);
  assert.equal(lost.warning, "今天 $& 已暂停或不可用，请重新选择仓库。");
  english = true;
  assert.equal(lost.warning, "Reselect 今天 $&");
  assert.equal(lost.repo, "");
});
