import { tr } from "@life-agent/language/locale";
import type { Note, OutsideSession, Task, TaskStatus } from "../types";

/**
 * One status vocabulary for every place an agent shows up (rail list, home,
 * 小刺's hand-off cards, note cards, the live panel). Shape carries the state,
 * colour only reinforces it (see StatusMark).
 */
export type AgentState = "working" | "queued" | "needs" | "review" | "done" | "failed" | "stopped" | "idle";

export const AGENT_STATE: Record<AgentState, { label: string; tone: "run" | "warn" | "ok" | "err" | "off" }> = {
  working: { get label() { return tr("在做"); }, tone: "run" },
  queued: { get label() { return tr("排队"); }, tone: "off" },
  needs: { get label() { return tr("等你"); }, tone: "warn" },
  review: { get label() { return tr("待验收"); }, tone: "run" },
  done: { get label() { return tr("做完了"); }, tone: "ok" },
  failed: { get label() { return tr("失败"); }, tone: "err" },
  stopped: { get label() { return tr("已停"); }, tone: "off" },
  idle: { get label() { return tr("空闲"); }, tone: "off" },
};

/** Peek ids of outside sessions: "x:<node, URI-encoded>:<session id>" (task ids never contain ":"). */
export const outsideKey = (o: Pick<OutsideSession, "node" | "id">) => `x:${encodeURIComponent(o.node)}:${o.id}`;
export const outsideDraftKey = (o: OutsideSession) => "outside:" +
  JSON.stringify([outsideKey(o), o.session_id, o.cwd, o.control?.channel]);
export const branchDraftKey = (o: OutsideSession) => "branch:" +
  JSON.stringify([o.node, o.id, o.session_id, o.runtime, o.cwd]);
export function parseOutsideKey(key: string): { node: string; id: string } | null {
  if (!key.startsWith("x:")) return null;
  const rest = key.slice(2);
  const i = rest.indexOf(":");
  if (i <= 0) return null;
  try { return { node: decodeURIComponent(rest.slice(0, i)), id: rest.slice(i + 1) }; } catch { return null; }
}

/** Last path segment, for showing a cwd in a row. */
export const dirName = (p: string) => p.replace(/\/+$/, "").split("/").pop() || p;

export function taskAgentState(status: TaskStatus | "", pendingApprovals = 0): AgentState {
  if (pendingApprovals > 0 || status === "waiting_approval") return "needs";
  switch (status) {
    case "running": return "working";
    case "queued": return "queued";
    case "idle": case "done": return "done";
    case "failed": return "failed";
    default: return "stopped";
  }
}

/** A note's state wins over its task's: a finished turn is "待验收" until 小刺 reviews it. */
export function noteAgentState(n: Note): AgentState {
  if (n.state === "needs_user") return "needs";
  if (n.state === "closed") return n.outcome === "accepted" ? "done" : "stopped";
  const s = taskAgentState(n.task_status, n.pending_approvals);
  if (n.state === "review" && s !== "needs") return "review";
  return s;
}

export const isLiveAgent = (s: AgentState) => s === "working" || s === "queued" || s === "needs";

/** Tasks that are agents doing work for you (小刺 itself is not one of them). */
export const isAgentTask = (t: Task) => t.team?.role !== "main";

/** "42 秒" / "3 分 05 秒" / "1 小时 12 分" since iso. */
export function elapsed(iso: string | undefined, now = Date.now()): string {
  if (!iso) return "";
  const s = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 1000));
  if (Number.isNaN(s)) return "";
  if (s < 60) return tr("{0} 秒", s);
  const m = Math.floor(s / 60);
  if (m < 60) return tr("{0} 分 {1} 秒", m, String(s % 60).padStart(2, "0"));
  return tr("{0} 小时 {1} 分", Math.floor(m / 60), m % 60);
}

/** The one-line "what is it doing" for a row: activity while live, else the state. */
export function activityLine(state: AgentState, activity?: string, fallback?: string): string {
  if (state === "needs") return activity?.startsWith("等你") ? activity : fallback || activity || tr("等你批准操作");
  if (state === "working") return activity || tr("在想…");
  if (state === "queued") return tr("等机器空出来");
  if (state === "idle") return fallback || tr("空闲");
  return fallback || AGENT_STATE[state].label;
}
