import type { AgentItem } from "../components/AgentRow";
import type { SessionOrigin } from "../packages/origin";
import type { OutsideChild } from "../types";

/** Display the originating computer's last folder, regardless of the viewing device. */
export function dirName(path: string) {
  const display = /^(?:[a-z]:[\\/]|\\\\)/i.test(path) ? path.replace(/\\/g, "/") : path;
  return display.replace(/\/+$/, "").split("/").pop() || path;
}

export interface SessionEntry extends AgentItem, SessionOrigin {
  reply?: string;
  node: string;
  path: string;
  workspace?: string;
  workspacePath?: string;
  projectRoot?: string;
  parentId?: string;
  subagents?: OutsideChild[];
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
    const text = [a.title, a.original, a.node, a.path, a.workspacePath, a.projectRoot, a.team?.title, a.runtime, a.meta, a.id, a.sessionId].join(" ").toLowerCase();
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

function workspaceKey(node: string, name: string) {
  return JSON.stringify([node, "workspace", name]);
}

type ProjectLabel = (source: string) => string;
const original: ProjectLabel = source => source;

function projectOf(item: SessionEntry, label: ProjectLabel = original) {
  // An offline node has no directory mapping. Keep all of its task worktrees
  // together without confusing the workspace name with a filesystem path.
  if (!item.projectRoot && item.workspace) {
    const { node, workspace } = item;
    return { key: workspaceKey(node, workspace), name: workspace, detail: [node, label("工作区") + " " + workspace].filter(Boolean).join(" · ") };
  }
  const root = item.projectRoot || item.path || "";
  const path = root.replace(/[\\/]+$/, "") || root;
  const name = dirName(root) || label("无工作目录");
  return { key: JSON.stringify([item.node, path]), name, detail: [item.node, path].filter(Boolean).join(" · ") || name };
}

function recentDays(now: number) {
  const day = new Date(now);
  const today = day.setHours(0, 0, 0, 0);
  const yesterday = day.setDate(day.getDate() - 1);
  const week = day.setDate(day.getDate() - 5);
  return { today, yesterday, week };
}

export function sessionProjects(entries: SessionEntry[], hidden = false, now = Date.now(), translate: ProjectLabel = original) {
  const { week } = recentDays(now);
  const groups = new Map<string, SessionGroup>();
  const latest = new Map<string, number>();
  const recent = new Set<string>();
  for (const item of entries) {
    const project = projectOf(item, translate);
    if (!groups.has(project.key)) groups.set(project.key, { ...project, items: [] });
    groups.get(project.key)!.items.push(item);
    if (item.hidden === hidden && (hidden || item.state !== "stopped")) {
      const updated = Date.parse(item.updatedAt ?? "") || 0;
      latest.set(project.key, Math.max(latest.get(project.key) ?? 0, updated));
      if (hidden || updated >= week || ["needs", "working", "queued"].includes(item.state)) recent.add(project.key);
    }
  }
  const visible = [...groups.values()].filter(group => latest.has(group.key));
  const names = new Map<string, number>();
  const locations = new Map<string, number>();
  for (const group of visible) {
    const location = JSON.stringify([group.items[0].node, group.name]);
    names.set(group.name, (names.get(group.name) ?? 0) + 1);
    locations.set(location, (locations.get(location) ?? 0) + 1);
  }
  const choices = visible
    .sort((left, right) => (latest.get(right.key) ?? -1) - (latest.get(left.key) ?? -1))
    .map(({ key, name, detail, items }) => {
      const node = items[0].node;
      // Only a configured workspace on this node can bridge an offline
      // selection and its resolved directory. Never match by the short label.
      const aliases = new Set<string>();
      for (const item of items) {
        if (item.projectRoot && item.workspace) aliases.add(workspaceKey(node, item.workspace));
      }
      const sameNode = locations.get(JSON.stringify([node, name]))! > 1;
      const label = names.get(name) === 1 ? name : `${name} · ${sameNode ? detail : node}`;
      const location = detail && detail !== name ? detail : undefined;
      return { key, aliases: [...aliases], name: label, detail: location ? `${name} · ${location}` : name,
        menu: { label: name, detail: location }, menuOnly: !recent.has(key) };
    });
  return { groups, choices };
}

export function groupSessions(entries: SessionEntry[], view: SessionView, forPicker = false, now = Date.now()) {
  const { today, yesterday, week } = recentDays(now);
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
    } else ({ key, name, detail } = projectOf(item));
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
    history.items.sort((left, right) => (Date.parse(right.updatedAt ?? "") || 0) - (Date.parse(left.updatedAt ?? "") || 0)
      || Number(right.pinned) - Number(left.pinned));
    result.push(history);
  }
  return result;
}
