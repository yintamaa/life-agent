import { tr } from "@life-agent/language/locale";
import { ChevronRight, Pin } from "lucide-react";
import { ActivityContent } from "../packages/inbox/activity";
import { richPreview } from "../packages/richtext";
import { activityLine, AGENT_STATE, branchDraftKey, elapsed, outsideDraftKey, outsideKey, taskAgentState, type AgentState } from "../lib/agents";
import { RUNTIME_LABEL, TEAM_PHASE } from "../lib/task";
import { dirName } from "../lib/sessionList";
import { relTime } from "../lib/time";
import { useNow } from "../lib/useNow";
import { useHasDraft } from "../lib/useSessionDraft";
import type { OutsideSession, Task } from "../types";
import { StatusMark } from "./StatusMark";

/** What every agent row needs, whether it comes from a task or a note. */
export interface AgentItem {
  id: string; // task id (what the live panel opens)
  title: string;
  draftKeys?: string[];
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
    draftKeys: [outsideDraftKey(o), branchDraftKey(o)],
    activity: o.state === "needs" ? tr("等你在{0}里确认{1}", /^[\x00-\x7f]+$/.test(o.where) ? ` ${o.where} ` : o.where, o.activity ? `：${o.activity}` : "") : o.activity,
    fallback: o.state === "stopped" ? [RUNTIME_LABEL[o.runtime], dirName(o.cwd)].join(" · ")
      : o.last_text ? richPreview(o.last_text) ?? o.last_text : undefined,
    meta: [...new Set([RUNTIME_LABEL[o.runtime] ?? o.runtime, o.where, dirName(o.cwd), o.node].filter(Boolean))].join(" · "),
    turnAt: live ? o.turn_at : undefined, inTurn: live && !!o.turn_at, updatedAt: o.updated_at,
  };
}

/**
 * One agent: status mark, title, what it is doing right now, and how long
 * this turn has been running (ticking) — or when it last changed.
 */
export function AgentRow({ a, onOpen, selected, compact, subtitle, project, feed }: {
  project?: string; subtitle?: string; a: AgentItem; onOpen: (id: string) => void; selected?: boolean; compact?: boolean;
  feed?: { source: string; pinned: boolean; reply?: string };
}) {
  const timing = !!(a.inTurn && a.turnAt);
  const hasDraft = useHasDraft(...(a.draftKeys ?? ["task:" + a.id]));
  const now = useNow(timing);
  const line = activityLine(a.state, a.activity, a.fallback);
  const time = timing ? elapsed(a.turnAt, now) : relTime(a.updatedAt);
  const title = <span className="agent-row-title">{hasDraft && <span className="draft-tag">{tr("草稿")}</span>}{a.title}</span>;
  const button = {
    className: `agent-row is-${a.state}${selected ? " is-selected" : ""}${compact ? " is-compact" : ""}`,
    title: a.title + (a.meta ? "\n" + a.meta : ""), onClick: () => onOpen(a.id), "aria-current": selected || undefined,
  };
  if (feed) {
    const reply = feed.reply?.trim();
    const summary = reply ? richPreview(reply) ?? reply : line === AGENT_STATE[a.state].label ? undefined : line;
    const label = a.state === "working" ? tr("进行中") : a.state === "done" ? tr("已完成") : AGENT_STATE[a.state].label;
    return <button {...button} className={button.className + " activity-item"}>
      <ActivityContent
        status={<span className="activity-kind" data-kind={a.state}>
          <span aria-hidden><StatusMark state={a.state}/></span>{label}
        </span>}
        title={<>{feed.pinned && <Pin size={13} aria-label={tr("已置顶")}/>}{title}</>}
        summary={summary?.slice(0, 160)} source={feed.source}
        time={<span className="agent-row-time">{time}</span>}/>
    </button>;
  }
  return (
    <button {...button}>
      <span className="agent-row-mark"><StatusMark state={a.state} /></span>
      <span className="agent-row-main">
        {title}
        <span className="agent-row-sub">{subtitle || line}</span>
        {project && <span className="agent-row-meta">{project}</span>}
        {!compact && a.meta && <span className="agent-row-meta">{a.meta}</span>}
      </span>
      <span className="agent-row-time">{time}</span>
      {!compact && <ChevronRight size={14} className="agent-row-chev" aria-hidden />}
    </button>
  );
}
