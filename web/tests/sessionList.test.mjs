import test from "node:test";
import assert from "node:assert/strict";
import { byPriority, canHide, filterSessions, groupSessions, organize, sessionView } from "../src/lib/sessionList.ts";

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
  const groups = groupSessions(entries, "projects");
  assert.deepEqual(groups.map(g => [g.name, ids(g.items)]), [
    ["app", ["c", "b", "a", "f"]], ["历史会话", ["e", "d"]],
  ]);
  assert.deepEqual(ids(filterSessions(entries, "历史", "")), ["d", "e"]);
  assert.deepEqual(ids(filterSessions(entries, "置顶", "")), ["e"]);
  assert.deepEqual(ids(filterSessions(entries, "等你", "")), ["c"]);
  assert.deepEqual(ids(filterSessions(entries, "进行中", "")), ["b"]);
});

test("groups by full directory and node, distinguishes repeated folder names", () => {
  const groups = groupSessions([
    entry("a", "working"), entry("b", "idle", {}, "/work/app/"),
    entry("c", "idle", {}, "/work/app", "server"), entry("d", "idle", {}, "/other/app"),
    entry("e", "idle", {}, "C:\\work\\other"),
  ], "projects");
  assert.deepEqual(groups.map(g => ids(g.items)), [["a", "b"], ["c"], ["d"], ["e"]]);
  assert.equal(new Set(groups.map(g => g.name)).size, 4);
  assert.equal(groups[3].name, "other");
});

test("aliases retain the original title and support multi-term matching across fields", () => {
  const entries = [entry("a", "working", { alias: "接口" }), entry("b", "stopped")];
  for (const query of ["接口 DEV", "  原名  thread-A ", "/work Claude 接口", "claude-code thread-a"]) {
    assert.deepEqual(ids(filterSessions(entries, "最近", query)), ["a"]);
  }
  assert.deepEqual(filterSessions(entries, "历史", "接口"), []);
});

test("hiding never suppresses live work, failures or updates", () => {
  const prefs = { hiddenAt: "2026-01-01T00:00:00Z" };
  const quiet = entry("a", "idle", prefs);
  assert.deepEqual(groupSessions([quiet], "recent"), []);
  assert.deepEqual(filterSessions([quiet], "最近", ""), []);
  assert.deepEqual(filterSessions([quiet], "已隐藏", ""), [quiet]);
  for (const state of ["needs", "working", "failed", "queued", "review"]) {
    const item = entry("a", state, prefs);
    assert.equal(canHide(item), false);
    assert.equal(item.hidden, false);
  }
  assert.equal(entry("a", "idle", prefs, "", "", "2026-01-02T00:00:00Z").hidden, false);
});

test("defaults to recent and migrates grouping preferences to projects", () => {
  assert.equal(sessionView(undefined), "recent");
  assert.equal(sessionView("auto"), "projects");
  assert.equal(sessionView("recent"), "recent");
  assert.equal(sessionView("folders"), "projects");
  const entries = [
    { ...entry("a", "working", {}, "/work/site/web"), projectRoot: "/work/site" },
    { ...entry("b", "idle", {}, "/branches/repair"), projectRoot: "/work/site" },
    entry("c", "idle", {}, "/work/site"),
    entry("d", "idle", {}, "/work/site", "server"),
    entry("e", "idle", {}, "/work/site/other"),
  ];
  assert.deepEqual(groupSessions(entries, "projects").map(g => ids(g.items)), [["a", "b", "c"], ["d"], ["e"]]);
  assert.equal(groupSessions(entries, "recent").length, 1);
  assert.deepEqual(ids(filterSessions(entries, "最近", "site repair")), ["b"]);
});

test("team membership takes precedence over worktree and node, pins and hidden sessions keep their search scope", () => {
  const team = { id: "root", title: "更新日历" };
  const entries = [
    { ...entry("root", "working"), team },
    { ...entry("sub", "needs", {}, "/other", "remote"), team },
    { ...entry("p", "idle", { pinned: true }), team },
    { ...entry("h", "idle", { hiddenAt: "2026-01-01T00:00:00Z" }), team },
    entry("unrelated", "idle"),
  ];
  const groups = groupSessions(entries, "projects");
  assert.deepEqual(groups.map(g => ids(g.items)), [["p"], ["root", "sub"], ["unrelated"]]);
  assert.equal(groups[1].name, team.title);
  const scoped = groupSessions(entries, "projects", true)[0].items;
  assert.deepEqual(ids(filterSessions(scoped, "置顶", "日历")), ["p"]);
  assert.deepEqual(ids(filterSessions(scoped, "已隐藏", "")), ["h"]);
});

test("only recent sessions contribute to rail groups, labels and default search", () => {
  const entries = [
    entry("current", "idle"),
    entry("same-project", "stopped"),
    entry("past-only", "stopped", {}, "/other/app"),
    entry("star", "stopped", { pinned: true }, "/archive"),
    entry("hidden", "stopped", { hiddenAt: "2026-01-01T00:00:00Z" }),
  ];
  for (const view of ["projects", "recent"]) {
    const groups = groupSessions(entries, view, false, Date.parse(entries[0].updatedAt));
    assert.deepEqual(groups.map(g => [g.name, ids(g.items)]), [
      [view === "recent" ? "今天" : "app", ["current"]],
      ["历史会话", ["star", "same-project", "past-only"]],
    ]);
    assert.deepEqual(groupSessions(entries.slice(1), view).map(g => g.key), ["history"]);
  }
  assert.deepEqual(ids(filterSessions(entries, "最近", "")), ["current"]);
  assert.deepEqual(filterSessions(entries, "最近", "past-only"), []);
  assert.deepEqual(ids(filterSessions(entries, "历史", "past-only")), ["past-only"]);
  assert.deepEqual(ids(filterSessions(entries, "置顶", "")), ["star"]);
  assert.deepEqual(ids(filterSessions(entries, "已隐藏", "")), ["hidden"]);
});

test("projects order by newest member, excluding history and hidden rows", () => {
  const entries = [
    entry("a", "needs", {}, "/work/first"),
    entry("b", "working", {}, "/work/second", "dev", "2026-01-02T00:00:00Z"),
    { ...entry("c", "idle", {}, "/trees/fix", "dev", "2026-01-03T00:00:00Z"), projectRoot: "/work/first" },
    entry("d", "idle", {}, "/work/third", "dev", "2026-01-04T00:00:00Z"),
    entry("e", "stopped", {}, "/work/second", "dev", "2026-01-05T00:00:00Z"),
    entry("f", "idle", {hiddenAt: "2026-01-06T00:00:00Z"}, "/work/second", "dev", "2026-01-06T00:00:00Z"),
  ].sort(byPriority);
  for (const saved of ["folders", "auto", "projects"]) {
    const groups = groupSessions(entries, sessionView(saved));
    assert.deepEqual(groups.map(g => [g.name, ids(g.items)]), [
      ["third", ["d"]], ["first", ["a", "c"]], ["second", ["b"]], ["历史会话", ["e"]],
    ]);
  }
  entries.find(a => a.id === "b").updatedAt = "2026-01-07T00:00:00Z";
  assert.equal(groupSessions(entries, "projects")[0].name, "second");
});

test("recent uses local calendar days and newest sessions across projects regardless of priority", () => {
  const now = new Date(2026, 2, 10, 12).getTime();
  const dated = (id, day, hour, state = "idle", prefs = {}) =>
    entry(id, state, prefs, "/work/" + id, "dev", new Date(2026, 2, day, hour).toISOString());
  const entries = [
    dated("old", 3, 23), dated("midnight", 10, 0, "needs"), dated("latest", 10, 11),
    dated("week", 4, 0), dated("yesterday", 9, 23), dated("pin", 10, 9, "idle", { pinned: true }),
  ].sort(byPriority);
  const groups = groupSessions(entries, "recent", false, now);
  assert.deepEqual(groups.map(group => [group.name, ids(group.items)]), [
    ["置顶", ["pin"]], ["今天", ["latest", "midnight"]], ["昨天", ["yesterday"]],
    ["过去 7 天", ["week"]], ["更早", ["old"]],
  ]);
  assert.deepEqual(ids(groupSessions(entries, "recent", true, now)[0].items), ["latest", "pin", "midnight"]);
});
