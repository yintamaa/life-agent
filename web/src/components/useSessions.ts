import { locale, tr } from "@life-agent/language/locale";
import { useEffect, useMemo, useState } from "react";
import { byOrigin, isAutomaticSession, type OriginFilter, type SessionOrigin } from "../packages/origin";
import { useProjectTabs } from "../packages/project-tabs";
import type { NodeStatus, OutsideSession, Task } from "../types";
import type { PreferenceEditor } from "../packages/preferences";
import { isAgentTask, taskAgentState } from "../lib/agents";
import { byPriority, organize, sessionProjects, sessionView, type Preference, type SessionEntry, type SessionView } from "../lib/sessionList";
import { RUNTIME_LABEL } from "../lib/task";
import { useNow } from "../lib/useNow";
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

export function useSessions(tasks: Task[], outside: (OutsideSession & SessionOrigin)[], titles: Record<string, string>, nodes: NodeStatus[], display: PreferenceEditor) {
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
  const language = locale();
  const allEntries = useMemo(() => {
    const agents = tasks.filter(isAgentTask);
    const parents = new Map(agents.map(t => [t.id, t]));
    const children = new Set(agents.map(t => t.parent_id).filter(Boolean));
    const nativeKey = (row: Pick<Task, "node" | "runtime" | "session_id">) => JSON.stringify([row.node, row.runtime, row.session_id]);
    const native = new Map(outside.filter(row => row.subagents?.length && row.session_id)
      .map(row => [nativeKey(row), row.subagents]));
    const setWorkspace = (entry: SessionEntry, task: Pick<Task, "node" | "workspace">) => {
      const ws = nodes.find(n => n.name === task.node)?.info?.workspaces?.find(w => w.name === task.workspace);
      entry.workspace = task.workspace;
      entry.workspacePath = ws?.path;
      entry.projectRoot = ws?.project_root || ws?.path;
    };
    const internal = agents.map(t => {
      const a = taskItem(t, titles);
      a.meta = [RUNTIME_LABEL[t.runtime] ?? t.runtime, t.workspace, a.meta].filter(Boolean).join(" · ");
      const entry = organize(a, t.node, t.workdir || t.workspace, t.runtime, t.session_id, prefs[a.id]);
      if (t.status === "idle" && a.state === "done" && !a.fallback) entry.reply = t.result;
      entry.automatic = isAutomaticSession(t);
      entry.parentId = t.parent_id;
      entry.subagents = native.get(nativeKey(t));
      setWorkspace(entry, t);
      const parent = t.parent_id ? parents.get(t.parent_id) : children.has(t.id) || t.children?.length ? t : undefined;
      if (parent) entry.team = { id: parent.id, title: prefs[parent.id]?.alias || parent.title };
      return entry;
    });
    const extra = agents.flatMap(parent => (parent.children ?? []).filter(child => !parents.has(child.id)).map(child => {
      const item = organize({
        id: child.id, title: child.title, updatedAt: child.updated_at, meta: [child.node, child.workspace].join(" · "),
        state: child.status === "done" ? "stopped" : taskAgentState(child.status, child.pending_approvals),
      }, child.node, child.workspace, child.runtime, child.session_id, prefs[child.id]);
      item.automatic = true;
      item.parentId = parent.id;
      item.team = { id: parent.id, title: prefs[parent.id]?.alias || parent.title };
      item.subagents = native.get(nativeKey(child));
      setWorkspace(item, child);
      return item;
    }));
    const external = outside.map(o => {
      const a = outsideItem(o);
      const entry = organize(a, o.node, o.cwd, o.runtime, o.session_id, prefs[a.id]);
      entry.projectRoot = o.project_root;
      entry.automatic = o.automatic;
      entry.mirrored = o.mirrored;
      entry.managedBy = o.managedBy;
      entry.subagents = o.subagents;
      return entry;
    });
    return [...internal, ...extra, ...external].sort(byPriority);
  }, [tasks, outside, titles, prefs, nodes, language]);
  const manual = useMemo(() => byOrigin(allEntries, "manual"), [allEntries]);
  const now = useNow(true, 60000);
  // A managed window may have its own worktree path. Keep it searchable in
  // the original transcript, without offering an otherwise empty project.
  const catalog = useMemo(() => sessionProjects(byOrigin(allEntries, "all"), false, now, tr), [allEntries, now]);
  const projects = useProjectTabs(catalog.choices);
  const projectEntries = projects.value ? catalog.groups.get(projects.value.key)?.items ?? [] : allEntries;
  const entries = useMemo(() => origin === "manual" && projectEntries === allEntries
    ? manual : byOrigin(projectEntries, origin), [projectEntries, allEntries, manual, origin]);
  function update(id: string, patch: Preference) {
    const next = { ...prefs, [id]: { ...prefs[id], ...patch } };
    if (!Object.values(next[id]).some(Boolean)) delete next[id];
    save({ view, prefs: next });
  }
  return { entries, allEntries, projectEntries, projects, manual, origin, setOrigin, temporary, update, display, alias: (id: string) => prefs[id]?.alias };
}

export type Sessions = ReturnType<typeof useSessions>;
