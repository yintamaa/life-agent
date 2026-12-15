import { useEffect, useMemo, useState } from "react";
import type { OutsideSession, Task } from "../types";
import { isAgentTask } from "../lib/agents";
import { byPriority, organize, type Preference } from "../lib/sessionList";
import { RUNTIME_LABEL } from "../lib/task";
import { outsideItem, taskItem } from "./AgentRow";

const key = "lifeagent.sessions.v1";
interface Settings {
  folders: boolean;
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
    return { folders: data.folders === true, prefs };
  } catch { return { folders: false, prefs: {} }; }
}

export function useSessions(tasks: Task[], outside: OutsideSession[] | null, titles: Record<string, string>) {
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
  const { prefs, folders } = settings;
  const entries = useMemo(() => [
    ...tasks.filter(isAgentTask).map(t => {
      const a = taskItem(t, titles);
      a.meta = [RUNTIME_LABEL[t.runtime] ?? t.runtime, t.workspace, a.meta].filter(Boolean).join(" · ");
      return organize(a, t.node, t.workdir || t.workspace, t.runtime, t.session_id, prefs[a.id]);
    }),
    ...(outside ?? []).map(o => {
      const a = outsideItem(o);
      return organize(a, o.node, o.cwd, o.runtime, o.session_id, prefs[a.id]);
    }),
  ].sort(byPriority), [tasks, outside, titles, prefs]);
  function update(id: string, patch: Preference) {
    const next = { ...prefs, [id]: { ...prefs[id], ...patch } };
    if (!Object.values(next[id]).some(Boolean)) delete next[id];
    save({ folders, prefs: next });
  }
  return { entries, folders, temporary, update, alias: (id: string) => prefs[id]?.alias, setFolders: (value: boolean) => save({ prefs, folders: value }) };
}

export type Sessions = ReturnType<typeof useSessions>;
