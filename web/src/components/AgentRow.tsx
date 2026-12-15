import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { activityLine, dirName, elapsed, outsideKey, taskAgentState, type AgentState } from "../lib/agents";
import { RUNTIME_LABEL, TEAM_PHASE } from "../lib/task";
import { relTime } from "../lib/time";
import { useNow } from "../lib/useNow";
import type { OutsideSession, Task } from "../types";
import { StatusMark } from "./StatusMark";

/** What every agent row needs, whether it comes from a task or a note. */
export interface AgentItem {
  id: string; // task id (what the live panel opens)
  title: string;
  state: AgentState;
  activity?: string;
  /** shown under the title when the agent is not live */
  fallback?: string;
  meta?: string; // "Claude Code · mac"
  turnAt?: string;
  /** a turn is running right now (turnAt is this turn's start); false while queued or between turns */
  inTurn?: boolean;
  updatedAt?: string;
}

/** The turn is actually running (queued follow-ups still carry the previous turn's start). */
export const inTurn = (status: string) => status === "running" || status === "waiting_approval";

/** A team lead is judged by its phase: a plan or summary waiting for you is "needs", subtasks running is "working". */
function leadState(t: Task): { state: AgentState; label: string } | null {
  const ph = t.team?.role === "lead" ? t.team.phase : undefined;
  if (!ph || t.status === "failed" || inTurn(t.status)) return null;
  if (ph === "plan_ready" || ph === "summary_pending") return { state: "needs", label: TEAM_PHASE[ph].label };
  if (ph === "running" || ph === "planning" || ph === "summarizing") return { state: "working", label: TEAM_PHASE[ph].label };
  return { state: "done", label: TEAM_PHASE[ph].label };
}

export function taskItem(t: Task, agentTitles: Record<string, string> = {}): AgentItem {
  const lead = leadState(t);
  return {
    id: t.id, title: t.title, state: lead?.state ?? taskAgentState(t.status, t.pending_approvals),
    activity: lead ? lead.label : t.activity,
    meta: [t.agent ? agentTitles[t.agent] ?? t.agent : "", t.node].filter(Boolean).join(" · "),
    turnAt: t.turn_at, inTurn: inTurn(t.status), updatedAt: t.updated_at,
    fallback: lead?.label ?? (t.status === "failed" ? t.error || undefined : undefined),
  };
}

/** A session you run yourself: same row, its "where" and folder as meta. */
export function outsideItem(o: OutsideSession): AgentItem {
  const live = o.state === "working" || o.state === "needs";
  return {
    id: outsideKey(o), title: o.title || dirName(o.cwd), state: o.state,
    activity: o.state === "needs" ? `等你在${/^[\x00-\x7f]+$/.test(o.where) ? ` ${o.where} ` : o.where}里确认${o.activity ? `：${o.activity}` : ""}` : o.activity,
    fallback: o.state === "stopped" ? [RUNTIME_LABEL[o.runtime], dirName(o.cwd)].join(" · ") : o.last_text || undefined,
    meta: [...new Set([RUNTIME_LABEL[o.runtime] ?? o.runtime, o.where, dirName(o.cwd), o.node].filter(Boolean))].join(" · "),
    turnAt: live ? o.turn_at : undefined, inTurn: live && !!o.turn_at, updatedAt: o.updated_at,
  };
}

/**
 * One agent: status mark, title, what it is doing right now, and how long
 * this turn has been running (ticking) — or when it last changed.
 */
export function AgentRow({ a, onOpen, selected, compact }: { a: AgentItem; onOpen: (id: string) => void; selected?: boolean; compact?: boolean }) {
  const timing = !!(a.inTurn && a.turnAt);
  const now = useNow(timing);
  const line = activityLine(a.state, a.activity, a.fallback);
  const time = timing ? elapsed(a.turnAt, now) : relTime(a.updatedAt);
  return (
    <button className={`agent-row is-${a.state}${selected ? " is-selected" : ""}${compact ? " is-compact" : ""}`}
      title={a.title + (a.meta ? "\n" + a.meta : "")} onClick={() => onOpen(a.id)} aria-current={selected || undefined}>
      <span className="agent-row-mark"><StatusMark state={a.state} /></span>
      <span className="agent-row-main">
        <span className="agent-row-title">{a.title}</span>
        <span className="agent-row-sub">{line}</span>
        {!compact && a.meta && <span className="agent-row-meta">{a.meta}</span>}
      </span>
      <span className="agent-row-time">{time}</span>
      {!compact && <ChevronRight size={14} className="agent-row-chev" aria-hidden />}
    </button>
  );
}

/** Kept separate so past sessions never push a live agent off the rail. */
export function SessionHistory({ outside, selected, compact, onOpen }: {
  outside: OutsideSession[];
  selected?: string | null;
  compact?: boolean;
  onOpen: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(10);
  const history = outside.filter((o) => o.state === "stopped");
  if (!history.length) return null;
  const matches = history.filter((o) =>
    [o.title, o.cwd, o.runtime, RUNTIME_LABEL[o.runtime], o.node, o.session_id].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div className="session-history">
      <button className="ask-more" onClick={() => setOpen(!open)} aria-expanded={open}>
        历史会话 · {history.length}
        <ChevronRight size={13} className={`nav-chev${open ? " is-open" : ""}`} />
      </button>
      {open && <>
        <input type="search" aria-label="筛选历史会话" placeholder="搜索标题、目录或 Agent"
          value={query} onChange={(e) => { setQuery(e.target.value); setLimit(10); }} />
        {matches.slice(0, limit).map((o) => {
          const a = outsideItem(o);
          return <AgentRow key={a.id} a={a} onOpen={onOpen} compact={compact} selected={selected === a.id} />;
        })}
        {!matches.length && <div className="home-empty">没有匹配的会话</div>}
        {matches.length > limit && <button className="ask-more" onClick={() => setLimit(limit + 10)}>再显示 10 条</button>}
      </>}
    </div>
  );
}
