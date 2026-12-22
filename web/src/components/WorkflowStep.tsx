import { tr } from "@life-agent/language/locale";
import { Plus, Trash2 } from "lucide-react";
import type { AgentPreset, Branch, Condition, Step, Template, WorkflowRun } from "../types";

const ops = { contains: "包含", not_contains: "不包含", equals: "等于", not_equals: "不等于" };

export function StepOptions({ index, step, presets, patch }: {
  index: number;
  step: Step;
  presets: AgentPreset[];
  patch: (fields: Partial<Step>) => void;
}) {
  const { parallel, when } = step;
  const updateBranch = (i: number, fields: Partial<Branch>) => {
    patch({ parallel: parallel?.map((b, j) => i === j ? { ...b, ...fields } : b) });
  };
  return <>
    {parallel && <div className="branch-editor">
      {parallel.map((b, i) => <div className="branch-fields" key={i}>
        <div className="template-step-head">
          <span>{tr("分支")} {i + 1}</span>
          <select required aria-label={tr("分支 {0} 执行者", i + 1)} value={b.agent} onChange={(e) => updateBranch(i, { agent: e.target.value })}>
            {presets.map((p) => <option value={p.name} key={p.name}>{p.title || p.name} · {p.node} / {p.workspace}{!p.available && tr("（离线）")}</option>)}
          </select>
          <button type="button" aria-label={tr("删除分支 {0}", i + 1)} className="btn btn-ghost btn-sm" disabled={parallel.length <= 2}
            onClick={() => patch({ parallel: parallel.filter((_, j) => j !== i) })}><Trash2 size={14} /></button>
        </div>
        <textarea required aria-label={tr("分支 {0} 指令", i + 1)} rows={2} value={b.instruction} placeholder={tr("这个分支单独负责什么？")}
          onChange={(e) => updateBranch(i, { instruction: e.target.value })} />
      </div>)}
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => patch({
        parallel: [...parallel, { agent: presets.find((p) => p.available)?.name ?? presets[0]?.name ?? "", instruction: "" }],
      })}><Plus size={14} />{tr("添加分支")}</button>
      <p className="handoff-hint">{tr("各分支收到同一目标，在独立任务中执行。全部成功后按上方顺序汇合，失败时只重试未完成的分支。")}</p>
    </div>}
    {index > 0 && <label className="template-check">
      <input type="checkbox" checked={!!when} onChange={(e) => patch({ when: e.target.checked ? { from: index, op: "contains", value: "" } : undefined })} />{tr("满足条件才执行")}
    </label>}
    {when && <div className="branch-fields">
      <div className="template-step-head">
        <select aria-label={tr("条件来源")} value={when.from} onChange={(e) => patch({ when: { ...when, from: Number(e.target.value) } })}>
          {Array.from({ length: index }, (_, i) => <option key={i} value={i + 1}>{tr("第 {0} 步的结果", i + 1)}</option>)}
        </select>
        <select aria-label={tr("匹配方式")} value={when.op} onChange={(e) => patch({ when: { ...when, op: e.target.value as Condition["op"] } })}>
          {Object.entries(ops).map(([key, name]) => <option value={key} key={key}>{tr(name)}</option>)}
        </select>
      </div>
      <label className="template-field"><input aria-label={tr("匹配内容")} placeholder={tr("匹配内容，忽略大小写")} required value={when.value}
        maxLength={512} onChange={(e) => patch({ when: { ...when, value: e.target.value } })} /></label>
      <p className="handoff-hint">{tr("并行结果只匹配按顺序换行拼接的分支正文。条件不符、来源被跳过、任一结果为空或已截断时跳过本步。后续步骤会收到最近一次执行的结果。")}</p>
    </div>}
  </>;
}

type StepView = Step & Partial<WorkflowRun["steps"][number]>;

export function StepSummary({ step, teams, display, onPeek }: {
  step: StepView;
  teams?: Template[];
  display?: (id?: string) => string;
  onPeek?: (id: string) => void;
}) {
  const name = display ?? ((id?: string) => id ?? "");
  const { when, parallel, roster } = step;
  const team = roster || teams?.find((t) => t.id === step.team_id);
  const label = parallel ? tr("并行 · {0} 个分支", parallel.length) : step.team_id
    ? team ? tr("团队 · {0}（{1} → {2}）", team.name, name(team.agent), team.members?.map(name).join("、")) : tr("团队不可用")
    : name(step.agent);
  return <>
    <strong>{label}</strong> · {step.instruction}
    {step.confirm && <span className="task-pill">{tr("执行前确认")}</span>}
    {when && <div className="step-condition">{tr("当第 {0} 步的结果{1}「{2}」时执行", when.from, tr(ops[when.op]), when.value)}</div>}
    {step.skipped && <div className="step-condition">{tr("已跳过 ·")} {step.skipped}</div>}
    {parallel && <ul className="branch-list">{parallel.map((b, i) => {
      const result = step.branches?.[i];
      return <li key={i}>
        <b>{name(b.agent)}</b> · {b.instruction}
        {result?.done && <span className="task-pill tone-ok">{tr("已完成")}</span>}
        {result?.error && <span className="composer-err">{result.error}</span>}
        {result?.task_id && onPeek && <button className="btn btn-ghost btn-sm" onClick={() => onPeek(result.task_id!)}>{tr("查看分支任务")}</button>}
        {onPeek && result?.previous?.map((id, j) => <button key={id} className="btn btn-ghost btn-sm" onClick={() => onPeek(id)}>{tr("第 {0} 次尝试", j + 1)}</button>)}
      </li>;
    })}</ul>}
  </>;
}
