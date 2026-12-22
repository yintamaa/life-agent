import { tr } from "@life-agent/language/locale";
import { ArrowDown, ArrowUp, Plus, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { StepOptions } from "./WorkflowStep";
import { api } from "../api";
import type { AgentPreset, Step, Template, TemplateKind, TemplateSpec } from "../types";

export const templateLabel = { resident: "常驻 Agent", team: "团队", workflow: "工作流" };

const starters = [
  { name: "需求分析", kind: "worker", notes: "梳理目标、约束和待确认事项，给出可独立推进的任务与可验证的验收标准。只做分析，不改文件。" },
  { name: "开发工程师", kind: "worker", notes: "按验收标准做最小必要改动，运行相关测试。汇报实际工作区、分支、修改文件、验证结果和遗留风险。" },
  { name: "质量复核", kind: "reviewer", notes: "独立检查实际交付物和测试证据，逐项标明通过、未通过或无法验证。列出复现步骤和具体位置，不替执行者修改产物。" },
] as const;

export function TemplateEditor({ kind, initial, presets, teams, onClose, onSaved }: {
  kind: TemplateKind;
  initial?: Template;
  presets: AgentPreset[];
  teams: Template[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(initial?.name ?? "");
  const fallback = presets.find((p) => p.available)?.name ?? presets[0]?.name ?? "";
  const [agent, setAgent] = useState(initial?.agent ?? fallback);
  const [members, setMembers] = useState(initial?.members ?? []);
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [role, setRole] = useState<NonNullable<TemplateSpec["assistant_role"]>>(initial?.assistant_role ?? "");
  const canReview = presets.some(p => p.name === agent && p.can_review);
  const reviewBlocked = role === "reviewer" && initial?.assistant_role !== "reviewer" && !canReview;
  const [single, setSingle] = useState(!!initial?.single_conversation);
  const [limit, setLimit] = useState(initial?.cost_limit_usd?.toString() ?? "");
  const [prompt, setPrompt] = useState(initial?.prompt ?? "");
  const [minutes, setMinutes] = useState(initial?.interval_minutes ?? 60);
  const [scheduled, setScheduled] = useState(!!initial?.interval_minutes);
  const [draft, setDraft] = useState(!!initial?.draft_reply);
  const [steps, setSteps] = useState<Step[]>(initial?.steps ?? [{ agent: fallback, instruction: "" }]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const save = async () => {
    if (busy || reviewBlocked) return;
    setBusy(true); setErr("");
    const spec: TemplateSpec = { kind, name: name.trim() };
    if (kind === "workflow") { spec.steps = steps; spec.draft_reply = draft; }
    else spec.agent = agent;
    if (kind === "resident") {
      spec.notes = notes.trim();
      spec.assistant_role = role;
      spec.single_conversation = single;
      spec.cost_limit_usd = Number(limit);
    }
    if (kind === "team") spec.members = members;
    if (kind !== "team" && scheduled) {
      spec.interval_minutes = minutes;
      spec.prompt = prompt.trim();
    }
    try { await api.saveTemplate(spec, initial?.id); onSaved(); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };
  const patch = (i: number, fields: Partial<Step>) => setSteps(steps.map((s, j) => i === j ? { ...s, ...fields } : s));
  const reorder = (next: Step[]) => {
    const mapped = next.map((step) => {
      if (!step.when) return step;
      const from = next.indexOf(steps[step.when.from - 1]) + 1;
      return { ...step, when: { ...step.when, from } };
    });
    if (mapped.some((s, i) => s.when && (!s.when.from || s.when.from > i))) {
      setErr(tr("有后续条件依赖这一步，请先修改引用。"));
      return;
    }
    setErr(""); setSteps(mapped);
  };
  const move = (i: number, j: number) => {
    const next = [...steps];
    [next[i], next[j]] = [next[j], next[i]];
    reorder(next);
  };
  const options = (current: string) => <>
    {!presets.some((p) => p.name === current) && <option value="" disabled>{tr("请选择预设")}</option>}
    {presets.map((p) => <option key={p.name} value={p.name}>{p.title || p.name} · {p.node} / {p.workspace}{!p.available && tr("（离线）")}</option>)}
  </>;
  const title = tr(initial ? "编辑{0}" : "新建{0}", tr(templateLabel[kind]));
  return <dialog className="modal handoff template-editor" ref={dialog} aria-label={title}
    onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={(e) => { e.preventDefault(); save(); }}>
      <div className="handoff-head">{title}<button type="button" disabled={busy} onClick={onClose} className="handoff-x" aria-label={tr("关闭")}><X size={16} /></button></div>
      <div className="handoff-body">
        <label className="template-field">{tr("名称")}
          <input required value={name} onChange={(e) => setName(e.target.value)} maxLength={64}
            placeholder={{ resident: tr("例如，每日巡检"), team: tr("例如，产品研发组"), workflow: tr("例如，调研与复核") }[kind]} />
        </label>
        {kind !== "workflow" && <label className="template-field">{kind === "team" ? tr("主 Agent") : tr("Agent 预设")}
          <select required value={agent} disabled={!!initial && kind === "resident"} onChange={(e) => setAgent(e.target.value)}>{options(agent)}</select>
        </label>}
        {kind === "team" && <>
          <div className="template-field">{tr("执行成员 · 只允许向已勾选的成员派活")}</div>
          {presets.map((p) => <label key={p.name} className="template-check">
            <input type="checkbox" checked={members.includes(p.name)} onChange={(e) =>
              setMembers(e.target.checked ? [...members, p.name] : members.filter((x) => x !== p.name))} />
            {p.title || p.name} <span className="muted">{p.node} / {p.workspace}{p.name === agent && " " + tr("· 主 Agent")}</span>
          </label>)}
          {members.some((id) => !presets.some((p) => p.name === id)) &&
            <button className="btn btn-ghost" type="button" onClick={() => setMembers(members.filter((id) => presets.some((p) => p.name === id)))}>{tr("移除失效成员")}</button>}
        </>}
        {kind === "resident" && <>
          {!initial && !name && !notes && <div className="note-actions">
            {starters.map((item) => <button className="btn btn-ghost btn-sm" type="button" key={item.name} disabled={item.kind === "reviewer" && !canReview}
              onClick={() => { setName(item.name); setNotes(item.notes); setRole(item.kind); }}>{item.name}</button>)}
          </div>}
          <label className="template-field">{tr("在小刺团队中的职责")}
            <select value={role} onChange={(event) => setRole(event.target.value as typeof role)}>
              <option value="">{tr("不参与小刺调度")}</option>
              <option value="worker">{tr("执行任务")}</option>
              <option value="reviewer" disabled={!canReview}>{tr("只读复核")}</option>
            </select>
          </label>
          {!canReview && <p className="handoff-hint" role="status">
            {tr("当前预设无法执行只读复核。")}{initial ? tr("如需复核，请另建支持只读复核的角色。") : tr("请改选支持只读复核的在线预设，或选择其他职责。")}
          </p>}
          {role && <p className="handoff-hint">{tr("小刺会看到长期说明的前 200 字。每项任务独立开会话，沿用完整说明，不共享常驻聊天历史和费用阈值。关闭调度后已有任务也无法继续运行。")}{role === "reviewer" && tr("只读限制仅适用于小刺派出的复核任务。")}</p>}
          <label className="template-field">{tr("长期说明")}
            <textarea value={notes} required={!!role} maxLength={4000} rows={3} onChange={(e) => setNotes(e.target.value)}
              placeholder={tr("例如，每次汇报先列阻塞问题，并附上证据。请勿填写密钥。")} />
          </label>
          <p className="handoff-hint">{tr("每轮都会附上最新说明。已有聊天记录会保留到重置或关闭会话，重置后仍会沿用这份说明。")}</p>
          <label className="template-check"><input type="checkbox" disabled={!!initial?.task_id} checked={single}
            onChange={(e) => setSingle(e.target.checked)} />{tr("只允许从同一个聊天会话派活")}</label>
          <p className="handoff-hint">{single ? tr("首次从消息页派活会绑定来源，其他会话不可派活。仍可手动或定时派活。") : tr("各来源共享上下文，跨渠道派活前请确认内容可以共享。")}{initial?.task_id && tr("修改来源限制前请先重置会话。")}</p>
          <label className="template-field">{tr("本次会话费用阈值（美元）")}
            <input type="number" min="0" max="1000000" step="0.01" placeholder={tr("不限制")} value={limit} onChange={(e) => setLimit(e.target.value)} />
          </label>
          <p className="handoff-hint">{tr("按运行时上报的金额累计。达到阈值后停止接收新任务，已启动的任务仍可能超额。未上报的费用无法计入。填 0 或留空不限制。")}</p>
        </>}
        {kind !== "team" && <>
          <label className="template-check"><input type="checkbox" checked={scheduled} onChange={(e) => setScheduled(e.target.checked)} />{tr("定时执行")}</label>
          {scheduled && <>
            <label className="template-field">{tr("间隔（分钟）")}
              <input type="number" min={5} max={43200} required value={minutes || ""} onChange={(e) => setMinutes(Number(e.target.value))} />
            </label>
            <label className="template-field">{kind === "workflow" ? tr("定时运行目标（可选）") : tr("定时指令")}
              <textarea rows={3} required={kind === "resident"} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={tr("例如，检查最近的构建结果，列出失败原因")} />
            </label>
            <p className="handoff-hint">{initial?.paused ? tr("已暂停，保存后仍需手动恢复。") : tr("保存或修改间隔和指令后自动计时。")}{tr("关闭网页后仍会运行，沿用节点权限并消耗模型额度。")}{kind === "workflow" ? tr("定时运行不带聊天记录。上轮未结束会跳过，失败或取消后下次到期暂停。") : tr("忙时跳过。")}</p>
          </>}
        </>}
        {kind === "workflow" && <>
          <p className="handoff-hint">{tr("按顺序执行，每一步会收到本次目标和上一步的结果。团队会先提交计划，等你批准后分派。")}</p>
          {steps.map((s, i) => <fieldset key={i} className="template-step">
            <legend>{tr("第 {0} 步", i + 1)}</legend>
            <div className="template-step-head">
              <select aria-label={tr("第 {0} 步的执行者", i + 1)} required value={s.parallel ? "parallel" : s.team_id ? "team:" + s.team_id : "agent:" + s.agent}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === "parallel") {
                    patch(i, { agent: "", team_id: undefined, parallel: [s.agent || fallback, presets.find((p) => p.available && p.name !== (s.agent || fallback))?.name ?? fallback].map((agent) => ({ agent, instruction: "" })) });
                  } else {
                    if (s.parallel?.some((b) => b.instruction) && !confirm(tr("切换执行者将移除分支指令，继续？"))) return;
                    patch(i, { parallel: undefined, team_id: v.startsWith("team:") ? v.slice(5) : undefined, agent: v.startsWith("agent:") ? v.slice(6) : "" });
                  }
                }}>
                <option value="parallel">{tr("并行执行并汇合")}</option>
                <optgroup label="Agent">
                  {presets.map((p) => <option key={p.name} value={"agent:" + p.name}>{p.title || p.name} · {p.node} / {p.workspace}{!p.available && tr("（离线）")}</option>)}
                </optgroup>
                {teams.length > 0 && <optgroup label={tr("团队")}>
                  {teams.map((t) => <option key={t.id} value={"team:" + t.id}>{tr("团队 ·")} {t.name}</option>)}
                </optgroup>}
              </select>
              <button type="button" aria-label={tr("上移")} disabled={!i} className="btn btn-ghost btn-sm" onClick={() => move(i, i - 1)}><ArrowUp size={14} /></button>
              <button type="button" aria-label={tr("下移")} disabled={i === steps.length - 1} className="btn btn-ghost btn-sm" onClick={() => move(i, i + 1)}><ArrowDown size={14} /></button>
              <button type="button" aria-label={tr("删除步骤")} disabled={steps.length === 1} className="btn btn-ghost btn-sm" onClick={() => reorder(steps.filter((_, j) => j !== i))}><Trash2 size={14} /></button>
            </div>
            <textarea aria-label={tr("第 {0} 步的指令", i + 1)} placeholder={s.parallel ? tr("各分支的共同目标") : tr("这一步要做什么？")} required rows={2} value={s.instruction} onChange={(e) => patch(i, { instruction: e.target.value })} />
            <StepOptions step={s} index={i} presets={presets} patch={(fields) => patch(i, fields)} />
            <label className="template-check"><input type="checkbox" checked={!!s.confirm} onChange={(e) => patch(i, { confirm: e.target.checked })} />{tr("执行前等我确认")}</label>
          </fieldset>)}
          <button type="button" className="btn btn-ghost" disabled={steps.length >= 20} onClick={() => setSteps([...steps, { agent: fallback, instruction: "" }])}><Plus size={14} />{tr("添加步骤")}</button>
          <label className="template-check"><input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} />{tr("最后一步起草回复，等我审核")}</label>
          <p className="handoff-hint">{tr("从消息页或消息规则启动时生效。只读渠道可复制草稿。")}</p>
        </>}
        {err && <div className="composer-err" role="alert">{err}</div>}
      </div>
      <div className="handoff-foot">
        <button type="button" disabled={busy} className="btn btn-ghost" onClick={onClose}>{tr("取消")}</button>
        <button className="btn btn-primary" disabled={busy || reviewBlocked || !name.trim() || (kind === "team" && !members.length)}>{busy ? tr("保存中…") : tr("保存")}</button>
      </div>
    </form>
  </dialog>;
}
