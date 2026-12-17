import { useEffect, useMemo, useState } from "react";
import { byOrigin, type OriginFilter } from "../packages/origin";
import type { NodeStatus, OutsideSession, Task } from "../types";
import { isAgentTask } from "../lib/agents";
import { byPriority, organize, sessionView, type Preference, type SessionView } from "../lib/sessionList";
import { RUNTIME_LABEL } from "../lib/task";
import { outsideItem, taskItem } from "./AgentRow";

const key = "lifeagent.sessions.v1";
interface Settings {
  view: SessionView;
  prefs: Record<string, Preference>;
}

function readSettings(): Settings {
  try {
    const data = JSON.parse(localStorage.getItem(key) || "{}");
    const prefs: Settings["prefs"] = {};
    for (const [id, value] of Object.entries(data.prefs || {})) {
      if (!value || typeof value !== "object") continue;
      const p = value as Preference;
      prefs[id] = {
        alias: typeof p.alias === "string" ? p.alias : undefined,
        pinned: p.pinned === true,
        hiddenAt: typeof p.hiddenAt === "string" ? p.hiddenAt : undefined,
      };
    }
    return { view: sessionView(data.view), prefs };
  } catch { return { view: "recent", prefs: {} }; }
}

export function useSessions(tasks: Task[], outside: OutsideSession[] | null, titles: Record<string, string>, nodes: NodeStatus[]) {
  const [origin, setOrigin] = useState<OriginFilter>("manual");
  const [settings, setSettings] = useState(readSettings);
  const [temporary, setTemporary] = useState(false);
  useEffect(() => {
    const sync = (e: StorageEvent) => {
      if (e.key === key || e.key === null) setSettings(readSettings());
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  function save(next: Settings) {
    setSettings(next);
    try { localStorage.setItem(key, JSON.stringify(next)); setTemporary(false); }
    catch { setTemporary(true); }
  }
  const { prefs, view } = settings;
  const allEntries = useMemo(() => {
    const agents = tasks.filter(isAgentTask);
    const parents = new Map(agents.map(t => [t.id, t]));
    const children = new Set(agents.map(t => t.parent_id).filter(Boolean));
    const internal = agents.map(t => {
      const a = taskItem(t, titles);
      a.meta = [RUNTIME_LABEL[t.runtime] ?? t.runtime, t.workspace, a.meta].filter(Boolean).join(" · ");
      const entry = organize(a, t.node, t.workdir || t.workspace, t.runtime, t.session_id, prefs[a.id]);
      entry.automatic = t.automatic;
      const ws = nodes.find(n => n.name === t.node)?.info?.workspaces?.find(w => w.name === t.workspace);
      entry.projectRoot = ws?.path || t.workspace;
      const parent = t.parent_id ? parents.get(t.parent_id) : children.has(t.id) ? t : undefined;
      if (parent) entry.team = { id: parent.id, title: prefs[parent.id]?.alias || parent.title };
      return entry;
    });
    const external = (outside ?? []).map(o => {
      const a = outsideItem(o);
      const entry = organize(a, o.node, o.cwd, o.runtime, o.session_id, prefs[a.id]);
      entry.projectRoot = o.project_root;
      return entry;
    });
    return [...internal, ...external].sort(byPriority);
  }, [tasks, outside, titles, prefs, nodes]);
  const entries = useMemo(() => byOrigin(allEntries, origin), [allEntries, origin]);
  function update(id: string, patch: Preference) {
    const next = { ...prefs, [id]: { ...prefs[id], ...patch } };
    if (!Object.values(next[id]).some(Boolean)) delete next[id];
    save({ view, prefs: next });
  }
  return { entries, allEntries, origin, setOrigin, view, temporary, update, alias: (id: string) => prefs[id]?.alias, setView: (view: SessionView) => save({ prefs, view }) };
}

export type Sessions = ReturnType<typeof useSessions>;
