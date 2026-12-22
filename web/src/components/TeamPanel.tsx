import { tr } from "@life-agent/language/locale";
import { ChevronRight, CircleAlert, Play, ShieldAlert, Sigma, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api";
import { useStatusRead } from "../lib/sessionSync";
import { STATUS, TEAM_PHASE } from "../lib/task";
import type { Task } from "../types";

/**
 * Team state of a lead: the plan waiting for 开始, and every round's
 * subtasks with live status. Subtasks open in the same detail pane.
 */
export function TeamPanel({ task, version, onOpen, onChanged, agentTitles }: {
  task: Task;
  version: number;
  onOpen: (id: string) => void;
  onChanged: () => void;
  agentTitles: Record<string, string>;
}) {
  const team = task.team!;
  const [kids, setKids] = useState<Task[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const load = useStatusRead(async signal => {
    try {
      const children = await api.children(task.id, signal);
      if (!signal.aborted) setKids(children);
    } catch { /* Keep the last successful list until the next update. */ }
  });
  useEffect(() => { void load(); }, [load, task.id, version]);
  useEffect(() => { setErr(""); }, [task.id]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true); setErr("");
    try { await fn(); onChanged(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  const phase = team.phase ? TEAM_PHASE[team.phase] : undefined;
  const plan = team.phase === "plan_ready" ? team.plan : undefined;
  const rounds = new Map<number, Task[]>();
  for (const k of kids) {
    const r = k.team?.round ?? 0;
    rounds.set(r, [...(rounds.get(r) ?? []), k]);
  }
  const title = (a: string) => agentTitles[a] ?? a;

  return (
    <div className="team-panel">
      <div className="team-head">
        <Users size={14} />
        <span className="team-head-title">{team.name || tr("团队")}</span>
        {phase && <span className={`task-pill tone-${phase.tone}`}>{phase.label}</span>}
        <span className="muted">{tr("第 {0}/{1} 轮 · {2} 个子任务", team.round ?? 0, team.max_rounds ?? 3, kids.length)}</span>
        {team.phase === "summary_pending" && (
          <button className="btn btn-ghost btn-sm team-head-act" disabled={busy} onClick={() => act(() => api.teamSummarize(task.id))}
            title={tr("把本轮结果交给主 Agent 汇总")}>
            <Sigma size={13} /> {tr("汇总")}
          </button>
        )}
      </div>

      {team.members && <div className="handoff-hint">{tr("执行成员 ·")} {team.members.map(title).join("、")}</div>}
      {plan && (
        <div className={`team-plan${plan.errors?.length ? " has-errors" : ""}`}>
          <div className="team-plan-head">
            {tr("第 {0} 轮计划", (team.round ?? 0) + 1)}{plan.summary ? <span className="team-plan-summary"> · {plan.summary}</span> : null}
          </div>
          <ol className="team-plan-list">
            {plan.subtasks?.map((s, i) => (
              <li key={i}>
                <details>
                  <summary>
                    <ChevronRight size={12} className="team-chev" />
                    <span className="task-agent">{title(s.agent)}</span>
                    <span className="team-plan-title">{s.title}</span>
                  </summary>
                  <pre className="tl-pre team-plan-instr">{s.instruction}</pre>
                </details>
              </li>
            ))}
          </ol>
          {plan.errors?.length ? (
            <div className="team-plan-errors">
              <CircleAlert size={13} />
              <span>{plan.errors.join("；")}{tr("。在下面告诉主 Agent 怎么改。")}</span>
            </div>
          ) : (
            <div className="team-plan-actions">
              <span className="muted">{tr("不满意就在下面直接说，主 Agent 会改计划")}</span>
              <button className="btn btn-primary" disabled={busy} onClick={() => act(() => api.teamStart(task.id, team.plan_id))}>
                <Play size={13} /> {tr("开始")}
              </button>
            </div>
          )}
        </div>
      )}

      {[...rounds.entries()].sort((a, b) => b[0] - a[0]).map(([r, list]) => (
        <div key={r} className="team-round">
          <div className="team-round-label">{tr("第 {0} 轮", r)}</div>
          <ul className="team-kids">
            {list.map((k) => {
              const st = STATUS[k.status];
              return (
                <li key={k.id}>
                  <button className="team-kid" onClick={() => onOpen(k.id)} title={k.error || k.instruction}>
                    <span className={`task-dot tone-${st.tone}`} aria-hidden />
                    <span className="team-kid-title">{k.title}</span>
                    <span className="task-agent">{k.agent ? title(k.agent) : k.node}</span>
                    <span className="team-kid-node">{k.node}</span>
                    {k.pending_approvals > 0 && <span className="task-approvals"><ShieldAlert size={12} /> {k.pending_approvals}</span>}
                    <span className={`task-pill tone-${st.tone}`}>{st.label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {err && <div className="composer-err team-err">{err}</div>}
    </div>
  );
}
