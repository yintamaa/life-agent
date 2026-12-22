import { tr } from "@life-agent/language/locale";
import { api } from "../api";
import { AGENT_STATE, noteAgentState } from "../lib/agents";
import { GoalPanel, exportLesson, type AssistantGoal } from "../packages/goal";
import type { Note } from "../types";
import { Contribute } from "./Knowledge";

export function AssistantProgress({ goal, notes, busy, refresh, peek, learned }: {
  goal: AssistantGoal; learned?: boolean; notes: Note[]; busy?: boolean; refresh?: () => void; peek: (id: string) => void;
}) {
  const items = notes.map(note => ({
    id: note.id, title: note.title, open: note.task_id ? () => peek(note.task_id) : undefined,
    reworks: note.round,
    status: note.outcome === "accepted" ? tr("通过") : note.outcome ? tr("取消") : AGENT_STATE[noteAgentState(note)].label,
  }));
  const historical = goal.state === "done" && goal.target.startsWith("TASK-103 · PD RSI") && !goal.receipt;
  return <GoalPanel goal={historical ? { ...goal, state: "candidate" } : goal} items={items} openTask={peek} busy={busy}
    onControl={!historical && refresh ? async command => {
      if (command === "end" && !confirm(goal.state === "candidate" ? tr("放弃本次候选？退出后不会记为正式交付。") : tr("退出持续目标？已启动的任务不会中断。"))) return;
      await api.controlGoal(goal.id, command);
      refresh();
    } : undefined}>
    {!learned && <Contribute text={`${goal.target}\n\n${goal.lesson}\n\n${goal.evidence}`} source={goal.lesson_review ? "小刺目标复盘 · 经验已独立复核" : "小刺目标复盘 · 经验未经独立复核"}/>}
    <button className="btn btn-quiet btn-sm" onClick={() => exportLesson(goal)}>{tr("下载 Skill 草稿")}</button>
  </GoalPanel>;
}
