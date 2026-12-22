import type { AgentItem } from "../components/AgentRow";

export interface SessionEntry extends AgentItem {
  automatic?: boolean;
  node: string;
  path: string;
  projectRoot?: string;
  team?: { id: string; title: string };
  runtime: string;
  sessionId: string;
  original: string;
  pinned: boolean;
  hidden: boolean;
}

export interface Preference {
  alias?: string;
  pinned?: boolean;
  hiddenAt?: string;
}

export function organize(item: AgentItem, node: string, path: string, runtime: string, sessionId: string, pref?: Preference): SessionEntry {
  return {
    ...item, node, path, runtime, sessionId, original: item.title,
    title: pref?.alias || item.title, pinned: !!pref?.pinned,
    // A later update or a running turn always resurfaces the session.
    hidden: !!pref?.hiddenAt && pref.hiddenAt === item.updatedAt && canHide(item),
  };
}

export function canHide(a: AgentItem) {
  return !!a.updatedAt && ["idle", "stopped", "done"].includes(a.state);
}

const rank: Record<string, number> = { needs: 0, working: 1, queued: 2, idle: 4, stopped: 5 };
export function byPriority(a: SessionEntry, b: SessionEntry) {
  return (rank[a.state] ?? 3) - (rank[b.state] ?? 3)
    || (Date.parse(b.updatedAt || "") || 0) - (Date.parse(a.updatedAt || "") || 0)
    || a.id.localeCompare(b.id);
}

export const filters = ["最近", "等你", "进行中", "历史", "置顶", "已隐藏"] as const;
export type SessionFilter = typeof filters[number];

export function filterSessions(entries: SessionEntry[], filter: SessionFilter, query: string) {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return entries.filter(a => {
    if (a.hidden !== (filter === "已隐藏")) return false;
    if (filter === "最近" && a.state === "stopped") return false;
    if (filter === "置顶" && !a.pinned) return false;
    if (filter === "历史" && a.state !== "stopped") return false;
    if (filter === "等你" && a.state !== "needs") return false;
    if (filter === "进行中" && a.state !== "working" && a.state !== "queued") return false;
    if (!words.length) return true;
    const text = [a.title, a.original, a.node, a.path, a.projectRoot, a.team?.title, a.runtime, a.meta, a.id, a.sessionId].join(" ").toLowerCase();
    return words.every(word => text.includes(word));
  });
}

export type SessionView = "recent" | "projects";

export function sessionView(value: unknown): SessionView {
  return value === "projects" || value === "folders" || value === "auto" ? "projects" : "recent";
}

export interface SessionGroup {
  key: string;
  name: string;
  detail?: string;
  items: SessionEntry[];
}

export function groupSessions(entries: SessionEntry[], view: SessionView, forPicker = false, now = Date.now()) {
  const day = new Date(now);
  const today = day.setHours(0, 0, 0, 0);
  const yesterday = day.setDate(day.getDate() - 1);
  const week = day.setDate(day.getDate() - 5);
  const groups = new Map<string, SessionGroup>();
  const latest = new Map<string, number>();
  const history: SessionGroup = { key: "history", name: "历史会话", items: [] };
  for (const item of entries) {
    if (!forPicker && item.hidden) continue;
    // Partition before assigning pins or project names. Even a historical
    // namesake must not disambiguate a current project or alter its count.
    if (!forPicker && item.state === "stopped") {
      history.items.push(item);
      continue;
    }
    let key: string, name: string, detail: string | undefined;
    if (!forPicker && item.pinned) { key = "pins"; name = "置顶"; }
    else if (view === "recent") {
      const time = Date.parse(item.updatedAt ?? "");
      name = time >= today ? "今天" : time >= yesterday ? "昨天" : time >= week ? "过去 7 天" : "更早";
      key = "date:" + name;
    } else if (item.team) {
      key = "team:" + item.team.id;
      name = item.team.title;
      detail = "团队任务 · " + name;
    } else {
      const root = item.projectRoot || item.path;
      const path = root.replace(/[\\/]+$/, "") || root;
      key = JSON.stringify([item.node, path]);
      name = path.split(/[\\/]/).pop() || path || "无工作目录";
      detail = [item.node, path].filter(Boolean).join(" · ") || name;
    }
    if (!groups.has(key)) groups.set(key, { key, name, detail, items: [] });
    groups.get(key)!.items.push(item);
    latest.set(key, Math.max(latest.get(key) ?? 0, Date.parse(item.updatedAt ?? "") || 0));
  }
  const pins = groups.get("pins");
  groups.delete("pins");
  const result = [...groups.values()];
  result.sort((a, b) => latest.get(b.key)! - latest.get(a.key)!);
  const names = new Set<string>(), duplicates = new Set<string>();
  for (const g of result) {
    if (names.has(g.name)) duplicates.add(g.name);
    names.add(g.name);
  }
  for (const g of result) {
    if (duplicates.has(g.name)) g.name = g.detail || g.name;
  }
  if (pins) result.unshift(pins);
  if (view === "recent") {
    for (const group of result) {
      group.items.sort((left, right) => (Date.parse(right.updatedAt ?? "") || 0) - (Date.parse(left.updatedAt ?? "") || 0));
    }
  }
  if (history.items.length) {
    history.items.sort((a, b) => Number(b.pinned) - Number(a.pinned));
    result.push(history);
  }
  return result;
}

export type SessionOrigin = "manual" | "automatic" | "all";

export interface SessionFallbackTarget {
  origin?: SessionOrigin;
  filter?: SessionFilter;
  clearScope?: boolean;
}

export interface SessionFallbackItem {
  id: string;
  label: string;
  count: number;
  target: SessionFallbackTarget;
  shared?: boolean;
}

const originNames: Record<SessionOrigin, string> = { manual: "人工触发", automatic: "平台派生", all: "全部" };
const partitionFilters: readonly SessionFilter[] = ["最近", "历史", "已隐藏"];

export function sessionFallbacks(
  allEntries: readonly SessionEntry[],
  current: { origin: SessionOrigin; filter: SessionFilter; scopeKey?: string; query: string },
): SessionFallbackItem[] {
  const { origin, filter, scopeKey, query } = current;
  const trimmed = query.trim();
  if (!trimmed && !scopeKey) return [];

  const inOrigin = (o: SessionOrigin) =>
    o === "all" ? [...allEntries] : allEntries.filter(row => !!row.automatic === (o === "automatic"));
  const scopedItems = (rows: SessionEntry[], f: SessionFilter) => {
    if (!scopeKey) return rows;
    return groupSessions(filterSessions(rows, f, ""), "projects", true).find(g => g.key === scopeKey)?.items ?? [];
  };

  const candidates: SessionFallbackItem[] = [];
  const sameOrigin = inOrigin(origin);

  // 1. Smallest expansion: clear project scope within the same origin and filter.
  if (scopeKey) {
    const allProjectsCount = filterSessions(sameOrigin, filter, query).length;
    if (allProjectsCount > 0) {
      candidates.push({
        id: "scope:all",
        label: "切到「所有项目」",
        count: allProjectsCount,
        target: { clearScope: true },
      });
    }
  }

  // 2. Same origin, other disjoint status partitions (最近 / 历史 / 已隐藏).
  for (const nextFilter of partitionFilters) {
    if (nextFilter === filter) continue;
    const withinScope = scopeKey ? filterSessions(scopedItems(sameOrigin, nextFilter), nextFilter, query).length : 0;
    if (withinScope > 0) {
      candidates.push({
        id: `filter:${nextFilter}`,
        label: `切到「${nextFilter}」`,
        count: withinScope,
        target: { filter: nextFilter },
      });
      continue;
    }
    const acrossOrigin = filterSessions(sameOrigin, nextFilter, query).length;
    if (acrossOrigin > 0) {
      candidates.push({
        id: scopeKey ? `filter-all:${nextFilter}` : `filter:${nextFilter}`,
        label: scopeKey ? `切到「所有项目 · ${nextFilter}」` : `切到「${nextFilter}」`,
        count: acrossOrigin,
        target: scopeKey ? { filter: nextFilter, clearScope: true } : { filter: nextFilter },
      });
    }
  }

  // 3. Cross-origin recovery when the user actively typed a search keyword.
  if (trimmed && origin !== "all") {
    const otherOrigin: SessionOrigin = origin === "manual" ? "automatic" : "manual";
    const otherEntries = inOrigin(otherOrigin);
    const orderedBuckets: SessionFilter[] = partitionFilters.includes(filter)
      ? [filter, ...partitionFilters.filter(f => f !== filter)]
      : [...partitionFilters];
    for (const nextFilter of orderedBuckets) {
      const count = filterSessions(otherEntries, nextFilter, query).length;
      if (count > 0) {
        candidates.push({
          id: `origin:${otherOrigin}:${nextFilter}`,
          label: `切到「${originNames[otherOrigin]} · ${nextFilter}」`,
          count,
          shared: true,
          target: { origin: otherOrigin, filter: nextFilter, clearScope: true },
        });
      }
    }
  }

  return candidates;
}
