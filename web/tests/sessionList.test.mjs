import test from "node:test";
import assert from "node:assert/strict";
import { byPriority, canHide, filterSessions, groupSessions, organize } from "../src/lib/sessionList.ts";

function entry(id, state, prefs, path = "/work/app", node = "dev", updatedAt = "2026-01-01T00:00:00Z") {
  return organize({ id, state, title: "原名 " + id, updatedAt, meta: "Claude Code" },
    node, path, "claude-code", "thread-" + id, prefs);
}
const ids = rows => rows.map(a => a.id);

test("prioritizes requests then active work, sorts timestamp offsets and keeps pinned history unique", () => {
  const entries = [
    entry("a", "idle"), entry("b", "working"), entry("c", "needs"),
    entry("d", "stopped"), entry("e", "stopped", { pinned: true }),
    entry("f", "idle", {}, "/work/app", "dev", "2026-01-01T07:00:00+08:00"),
  ].sort(byPriority);
  const groups = groupSessions(entries, false);
  assert.deepEqual(groups.map(g => [g.key, ids(g.items)]), [
    ["pins", ["e"]], ["recent", ["c", "b", "a", "f"]], ["history", ["d"]],
  ]);
  assert.deepEqual(ids(filterSessions(entries, "历史", "")), ["d", "e"]);
  assert.deepEqual(ids(filterSessions(entries, "置顶", "")), ["e"]);
  assert.deepEqual(ids(filterSessions(entries, "等你", "")), ["c"]);
  assert.deepEqual(ids(filterSessions(entries, "进行中", "")), ["b"]);
});

test("groups by full directory and node, distinguishes repeated folder names", () => {
  const groups = groupSessions([
    entry("a", "working"), entry("b", "idle", {}, "/work/app/"),
    entry("c", "idle", {}, "/work/app", "server"), entry("d", "stopped", {}, "/other/app"),
    entry("e", "stopped", {}, "C:\\work\\other"),
  ], true);
  assert.deepEqual(groups.map(g => ids(g.items)), [["a", "b"], ["c"], ["d"], ["e"]]);
  assert.equal(new Set(groups.map(g => g.name)).size, 4);
  assert.equal(groups[3].name, "other");
});

test("aliases retain the original title and support multi-term matching across fields", () => {
  const entries = [entry("a", "working", { alias: "接口" }), entry("b", "stopped")];
  for (const query of ["接口 DEV", "  原名  thread-A ", "/work Claude 接口", "claude-code thread-a"]) {
    assert.deepEqual(ids(filterSessions(entries, "全部", query)), ["a"]);
  }
  assert.deepEqual(filterSessions(entries, "历史", "接口"), []);
});

test("hiding never suppresses live work, failures or updates", () => {
  const prefs = { hiddenAt: "2026-01-01T00:00:00Z" };
  const quiet = entry("a", "idle", prefs);
  assert.deepEqual(groupSessions([quiet], true), []);
  assert.deepEqual(filterSessions([quiet], "全部", ""), []);
  assert.deepEqual(filterSessions([quiet], "已隐藏", ""), [quiet]);
  for (const state of ["needs", "working", "failed", "queued", "review"]) {
    const item = entry("a", state, prefs);
    assert.equal(canHide(item), false);
    assert.equal(item.hidden, false);
  }
  assert.equal(entry("a", "idle", prefs, "", "", "2026-01-02T00:00:00Z").hidden, false);
});
