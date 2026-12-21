import { useState, type ReactNode } from "react";
import { GitFork, MessageCircle, ShieldCheck, Target } from "lucide-react";
import type { AssistantGoal, GoalCommand, GoalItem, GoalMode } from "./types";
import "./goal.css";

const modes = {
  "": { name: "普通对话", icon: MessageCircle, hint: "" },
  focus: { name: "持续推进", icon: Target, hint: "小刺自动决定自己做或并行分工，按预设选择模型。连续两轮无动作会暂停。" },
  team: { name: "团队复核", icon: ShieldCheck, hint: "按角色分工，每份交付由另一位成员只读复核。" },
  compare: { name: "双方案比选", icon: GitFork, hint: "分别执行和复核两个方案，择优交付。调用次数更多。" },
};

export function GoalPicker({ mode, choose, limit, setLimit, disabled, goalIssue, reviewIssue }: {
  goalIssue?: string; reviewIssue?: string;
  mode: GoalMode | ""; choose: (mode: GoalMode | "") => void; limit: number; setLimit: (limit: number) => void; disabled?: boolean;
}) {
  return <div className="goal-picker">
    <div role="group" aria-label="目标模式">
      {(Object.keys(modes) as (keyof typeof modes)[]).map(key => {
        const { name, icon: Icon, hint } = modes[key];
        const issue = key && (goalIssue || (key !== "focus" && reviewIssue));
        return <button key={key} type="button" aria-pressed={mode === key} title={issue || hint || name}
          disabled={disabled || !!issue} onClick={() => choose(key)}><Icon size={15} aria-hidden/>{name}</button>;
      })}
    </div>
    {mode && <div className="goal-budget">
      <span>{goalIssue || (mode !== "focus" && reviewIssue) || modes[mode].hint}</span>
      <select aria-label="主会话轮次上限" disabled={disabled} value={limit} onChange={event => setLimit(Number(event.target.value))}>
        {[6, 12, 24].map(value => <option key={value} value={value}>主会话最多 {value} 轮</option>)}
      </select>
    </div>}
  </div>;
}

function duration(start: number, end: number) {
  const seconds = Math.max(0, Math.round((end - start) / 1000));
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

export function GoalPanel({ goal, items, busy, onControl, openTask, children }: {
  goal: AssistantGoal; items: GoalItem[]; busy?: boolean; onControl?: (command: GoalCommand) => Promise<void>; openTask?: (id: string) => void; children?: ReactNode;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const control = async (command: GoalCommand) => {
    if (!onControl || pending) return;
    setPending(true);
    setError("");
    try { await onControl(command); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setPending(false); }
  };
  if (goal.state === "ended") return null;
  const done = goal.state === "done";
  const candidate = goal.state === "candidate";
  const paused = goal.state === "paused";
  const rows = (goal.notes ?? []).map(id => {
    const live = items.find(item => item.id === id);
    const route = goal.assignments?.find(item => item.id === id);
    const open = live?.open ?? (route?.task_id && openTask ? () => openTask(route.task_id) : undefined);
    const status = live?.status ?? (route?.outcome === "accepted" ? "通过" : route?.outcome ? "取消" : "查看记录");
    return { id, title: live?.title ?? route?.title ?? id, route, status, open, reworks: live?.reworks ?? route?.reworks ?? 0 };
  });
  const reviews = rows.filter(row => row.route?.review_of).length;
  const reworks = rows.reduce((sum, row) => sum + row.reworks, 0);
  const tokens = rows.reduce((sum, row) => sum + (row.route?.tokens ?? 0), 0);
  return <section className="goal-panel" aria-label="目标进度">
    <div className="goal-row">
      <strong>{modes[goal.mode].name} · {candidate ? "待落地" : done ? "已交付" : paused ? "已暂停" : busy ? "推进中" : "跟进中"}</strong>
      <span>第 {goal.turns} / {goal.limit} 轮</span>
      {candidate && onControl && <button type="button" disabled={pending || busy} onClick={() => control("end")}>放弃候选</button>}
      {!done && !candidate && onControl && <>
        <button type="button" disabled={pending || (paused && busy)} onClick={() => control(paused ? "resume" : "pause")}>
          {paused ? goal.turns >= goal.limit ? "再给 6 轮" : "继续" : "暂停调度"}
        </button>
        <button type="button" disabled={pending || busy} onClick={() => control("end")}>退出目标</button>
      </>}
    </div>
    <div className="goal-summary">
      {rows.length > 0 && rows.every(row => row.route) && <span>{rows.length - reviews} 项执行 · {reviews} 项复核 · 返工 {reworks} 次</span>}
      {tokens > 0 && <span>子任务已上报 {tokens.toLocaleString()} Token</span>}
      {goal.started_at && goal.first_report && <span>首次回报 {duration(goal.started_at, goal.first_report)}</span>}
      {goal.started_at && goal.finished_at && <span>总耗时 {duration(goal.started_at, goal.finished_at)}</span>}
    </div>
    <details>
      <summary>{candidate ? "候选复核 · " : done ? "交付证据与复盘 · " : ""}{goal.target}</summary>
      {candidate && <p>{goal.evidence}</p>}
      {rows.map(({ id, title, route, status, open }) =>
        <button className="goal-assignment" type="button" key={id} disabled={!open} onClick={open}>
          <span>{goal.winner === id && "选中 · "}{title} · {status}</span>
          {route && <small>{route.role}{route.review_of && ` → ${rows.find(row => row.id === route.review_of)?.title ?? route.review_of}`} · {route.model || "预设默认"}{route.reason && ` · ${route.reason}`}</small>}
        </button>)}
      {done && <><h4>交付证据</h4><p>{goal.evidence}</p><h4>经验草稿 · {goal.lesson_review ? "已独立复核" : "未经独立复核"}</h4><p>{goal.lesson}</p>{children}</>}
    </details>
    {goal.receipt && <p>{goal.receipt.version} · {goal.receipt.entry} · {goal.receipt.result} · {goal.receipt.recovery}</p>}
    {candidate && !goal.reason && <p>候选没有正式入口验收记录。</p>}
    {goal.reason && <div role="status">{goal.reason}</div>}
    {error && <div role="alert">{error}</div>}
  </section>;
}
