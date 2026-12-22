import { tr } from "@life-agent/language/locale";
import "./origin.css";

export type Origin = "manual" | "automatic";

export const originLabels = { manual: "手动发起", automatic: "自动发起", all: "全部" };
const descriptions = {
  manual: "手动新建的主会话、独立原窗口和未标明来源的会话",
  automatic: "团队子任务、小刺派出的便签，以及定时、巡检和消息规则发起的会话",
  all: "同时查看手动和自动发起的会话",
};
export type OriginFilter = keyof typeof originLabels;

export type SessionOrigin = { automatic?: boolean; mirrored?: boolean };
type TaskSource = SessionOrigin & { parent_id?: string; team?: object };
type SessionIdentity = { node: string; runtime: string; session_id: string };

export function isAutomaticSession(row: TaskSource) {
  const role = row.team && "role" in row.team ? row.team.role : undefined;
  return !!row.automatic || !!row.parent_id || role === "sub" || role === "note";
}

export function byOrigin<T extends TaskSource>(rows: T[], origin: OriginFilter) {
  if (origin === "all") return rows;
  return rows.filter(row => !row.mirrored && isAutomaticSession(row) === (origin === "automatic"));
}

export function sessionBranches<T extends { id: string; parentId?: string; hidden?: boolean; pinned?: boolean }>(rows: T[], catalog: T[]) {
  const visible = new Set(rows.filter(row => !row.hidden).map(row => row.id));
  const available = new Map(catalog.filter(row => !row.hidden).map(row => [row.id, row]));
  const children = new Map<string, T[]>();
  const owners = new Map<string, string>();
  for (const row of available.values()) {
    if (!row.parentId || (row.pinned && visible.has(row.id))) continue;
    const seen = new Set([row.id]);
    let parent = available.get(row.parentId);
    let owner: string | undefined;
    while (parent && !seen.has(parent.id)) {
      seen.add(parent.id);
      if (visible.has(parent.id)) {
        owner = parent.id;
        if (parent.pinned) {
          parent = undefined;
          break;
        }
      }
      parent = parent.parentId ? available.get(parent.parentId) : undefined;
    }
    if (parent || !owner) continue;
    owners.set(row.id, owner);
    const branch = children.get(owner) ?? [];
    branch.push(row);
    children.set(owner, branch);
  }
  return { roots: rows.filter(row => !owners.has(row.id)), children, owners };
}

export function classifyWindows<Window extends SessionIdentity & { state: string; control?: { pending?: unknown[] } }>(
  tasks: (SessionIdentity & TaskSource & { children?: SessionIdentity[] })[], windows: Window[],
): (Window & SessionOrigin)[] {
  const key = (row: SessionIdentity) => JSON.stringify([row.node, row.runtime, row.session_id]);
  const owners = new Map<string, boolean>();
  for (const task of tasks) {
    for (const child of task.children ?? []) {
      if (child.node && child.runtime && child.session_id) owners.set(key(child), true);
    }
  }
  for (const task of tasks) {
    if (task.node && task.runtime && task.session_id) owners.set(key(task), isAutomaticSession(task));
  }
  return windows.map(row => {
    const automatic = owners.get(key(row));
    if (automatic === undefined) return row;
    return { ...row, automatic, mirrored: row.state !== "needs" && !row.control?.pending?.length };
  });
}

export function OriginSwitch({ label, value, onChange }: {
  label: string; value: OriginFilter; onChange: (next: OriginFilter) => void;
}) {
  return <div className="origin-switch" role="group" aria-label={label}>
    {(["manual", "automatic", "all"] as const).map(key =>
      <button type="button" key={key} title={tr(descriptions[key])} aria-pressed={key === value}
        onClick={() => { if (key !== value) onChange(key); }}>
        {tr(originLabels[key])}
      </button>)}
  </div>;
}
