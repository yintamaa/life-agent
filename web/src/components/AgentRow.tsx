import { ChevronRight } from "lucide-react";
import { activityLine, elapsed, isLiveAgent, taskAgentState, type AgentState } from "../lib/agents";
import { relTime } from "../lib/time";
import { useNow } from "../lib/useNow";
import type { Task } from "../types";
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
  updatedAt?: string;
}

export function taskItem(t: Task, agentTitles: Record<string, string> = {}): AgentItem {
  return {
    id: t.id, title: t.title, state: taskAgentState(t.status, t.pending_approvals), activity: t.activity,
    meta: [t.agent ? agentTitles[t.agent] ?? t.agent : "", t.node].filter(Boolean).join(" · "),
    turnAt: t.turn_at, updatedAt: t.updated_at,
    fallback: t.status === "failed" ? t.error || undefined : undefined,
  };
}

/**
 * One agent: status mark, title, what it is doing right now, and how long
 * this turn has been running (ticking) — or when it last changed.
 */
export function AgentRow({ a, onOpen, selected, compact }: { a: AgentItem; onOpen: (id: string) => void; selected?: boolean; compact?: boolean }) {
  const live = isLiveAgent(a.state);
  const now = useNow(live && a.state !== "needs");
  const line = activityLine(a.state, a.activity, a.fallback);
  const time = live && a.turnAt ? elapsed(a.turnAt, now) : relTime(a.updatedAt);
  return (
    <button className={`agent-row is-${a.state}${selected ? " is-selected" : ""}${compact ? " is-compact" : ""}`}
      onClick={() => onOpen(a.id)} aria-current={selected || undefined}>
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
