import { ArrowDown, ArrowUp, Plus, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { AgentPreset, Step, Template, TemplateKind, TemplateSpec } from "../types";

export const templateLabel = { resident: "常驻 Agent", team: "团队", workflow: "工作流" };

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
    if (busy) return;
    setBusy(true); setErr("");
    const spec: TemplateSpec = { kind, name: name.trim() };
    if (kind === "workflow") { spec.steps = steps; spec.draft_reply = draft; }
    else spec.agent = agent;
    if (kind === "team") spec.members = members;
    if (kind === "resident" && scheduled) {
      spec.interval_minutes = minutes;
      spec.prompt = prompt.trim();
    }
    try { await api.saveTemplate(spec, initial?.id); onSaved(); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };
  const patch = (i: number, fields: Partial<Step>) => setSteps(steps.map((s, j) => i === j ? { ...s, ...fields } : s));
  const move = (i: number, j: number) => {
    const next = [...steps];
    [next[i], next[j]] = [next[j], next[i]];
    setSteps(next);
  };
  const options = (current: string) => <>
    {!presets.some((p) => p.name === current) && <option value="" disabled>请选择预设</option>}
    {presets.map((p) => <option key={p.name} value={p.name}>{p.title || p.name} · {p.node} / {p.workspace}{!p.available && "（离线）"}</option>)}
  </>;
  const title = (initial ? "编辑" : "新建") + templateLabel[kind];
  return <dialog className="modal handoff template-editor" ref={dialog} aria-label={title}
    onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={(e) => { e.preventDefault(); save(); }}>
      <div className="handoff-head">{title}<button type="button" disabled={busy} onClick={onClose} className="handoff-x" aria-label="关闭"><X size={16} /></button></div>
      <div className="handoff-body">
        <label className="template-field">名称
          <input required value={name} onChange={(e) => setName(e.target.value)} maxLength={64}
            placeholder={{ resident: "例如，每日巡检", team: "例如，产品研发组", workflow: "例如，调研与复核" }[kind]} />
        </label>
        {kind !== "workflow" && <label className="template-field">{kind === "team" ? "主 Agent" : "Agent 预设"}
          <select required value={agent} disabled={!!initial && kind === "resident"} onChange={(e) => setAgent(e.target.value)}>{options(agent)}</select>
        </label>}
        {kind === "team" && <>
          <div className="template-field">执行成员 · 只允许向已勾选的成员派活</div>
          {presets.map((p) => <label key={p.name} className="template-check">
            <input type="checkbox" checked={members.includes(p.name)} onChange={(e) =>
              setMembers(e.target.checked ? [...members, p.name] : members.filter((x) => x !== p.name))} />
            {p.title || p.name} <span className="muted">{p.node} / {p.workspace}{p.name === agent && " · 主 Agent"}</span>
          </label>)}
          {members.some((id) => !presets.some((p) => p.name === id)) &&
            <button className="btn btn-ghost" type="button" onClick={() => setMembers(members.filter((id) => presets.some((p) => p.name === id)))}>移除失效成员</button>}
        </>}
        {kind === "resident" && <>
          <p className="handoff-hint">每次派活沿用同一会话。关闭任务后，下次派活会开启新会话。</p>
          <label className="template-check"><input type="checkbox" checked={scheduled} onChange={(e) => setScheduled(e.target.checked)} />定时执行</label>
          {scheduled && <>
            <label className="template-field">间隔（分钟）
              <input type="number" min={5} max={43200} required value={minutes || ""} onChange={(e) => setMinutes(Number(e.target.value))} />
            </label>
            <label className="template-field">定时指令
              <textarea rows={3} required value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="例如，检查最近的构建结果，列出失败原因" />
            </label>
            <p className="handoff-hint">保存或修改间隔和指令后自动计时。关闭网页后仍会运行，可能消耗模型额度。执行沿用节点权限，忙时跳过。</p>
          </>}
        </>}
        {kind === "workflow" && <>
          <p className="handoff-hint">按顺序执行，每一步会收到本次目标和上一步的结果。团队会先提交计划，等你批准后分派。</p>
          {steps.map((s, i) => <fieldset key={i} className="template-step">
            <legend>第 {i + 1} 步</legend>
            <div className="template-step-head">
              <select aria-label={`第 ${i + 1} 步的执行者`} required value={s.team_id ? "team:" + s.team_id : "agent:" + s.agent}
                onChange={(e) => {
                  const v = e.target.value;
                  patch(i, v.startsWith("team:") ? { team_id: v.slice(5), agent: "" } : { team_id: undefined, agent: v.slice(6) });
                }}>
                <optgroup label="Agent">
                  {presets.map((p) => <option key={p.name} value={"agent:" + p.name}>{p.title || p.name} · {p.node} / {p.workspace}{!p.available && "（离线）"}</option>)}
                </optgroup>
                {teams.length > 0 && <optgroup label="团队">
                  {teams.map((t) => <option key={t.id} value={"team:" + t.id}>团队 · {t.name}</option>)}
                </optgroup>}
              </select>
              <button type="button" aria-label="上移" disabled={!i} className="btn btn-ghost btn-sm" onClick={() => move(i, i - 1)}><ArrowUp size={14} /></button>
              <button type="button" aria-label="下移" disabled={i === steps.length - 1} className="btn btn-ghost btn-sm" onClick={() => move(i, i + 1)}><ArrowDown size={14} /></button>
              <button type="button" aria-label="删除步骤" disabled={steps.length === 1} className="btn btn-ghost btn-sm" onClick={() => setSteps(steps.filter((_, j) => j !== i))}><Trash2 size={14} /></button>
            </div>
            <textarea aria-label={`第 ${i + 1} 步的指令`} placeholder="这一步要做什么？" required rows={2} value={s.instruction} onChange={(e) => patch(i, { instruction: e.target.value })} />
            <label className="template-check"><input type="checkbox" checked={!!s.confirm} onChange={(e) => patch(i, { confirm: e.target.checked })} />执行前等我确认</label>
          </fieldset>)}
          <button type="button" className="btn btn-ghost" disabled={steps.length >= 20} onClick={() => setSteps([...steps, { agent: fallback, instruction: "" }])}><Plus size={14} />添加步骤</button>
          <label className="template-check"><input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} />最后一步起草回复，等我审核</label>
          <p className="handoff-hint">从消息页或消息规则启动时生效。只读渠道可复制草稿。</p>
        </>}
        {err && <div className="composer-err" role="alert">{err}</div>}
      </div>
      <div className="handoff-foot">
        <button type="button" disabled={busy} className="btn btn-ghost" onClick={onClose}>取消</button>
        <button className="btn btn-primary" disabled={busy || !name.trim() || (kind === "team" && !members.length)}>{busy ? "保存中…" : "保存"}</button>
      </div>
    </form>
  </dialog>;
}
