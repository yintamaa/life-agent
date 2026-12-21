import { useRef, useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2, Undo2 } from "lucide-react";
import { copyStep, label, outputFields, type Composition, type ComposedStep } from "./compose";
import type { PackPlan, PackStep } from "./index";

export function Composer({ plan, initial, describe, save, cancel }: {
  plan: PackPlan;
  initial: Composition;
  describe: (step: PackStep) => string;
  save: (copy: Composition) => void;
  cancel: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [undo, setUndo] = useState<Composition>();
  const reserved = useRef(new Set([...initial.steps, ...plan.steps].map(step => step.id)));
  const { steps } = draft;
  const outputs = outputFields(plan, steps);
  const inputs = Object.keys(plan.inputs ?? {}).map(field => ({ ref: `input.${field}`, field, index: -1 }));
  const choices = (index: number) => [...inputs, ...outputs.filter(item => item.index < index)];
  const broken = steps.some((step, index) => Object.values(step.refs).some(ref =>
    !choices(index).some(item => item.ref === ref))) || !outputs.some(item => item.ref === draft.result);
  function change(next: ComposedStep[]) {
    setUndo(draft);
    setDraft({ ...draft, steps: next });
  }
  function move(index: number, destination: number) {
    const next = [...steps];
    next.splice(destination, 0, ...next.splice(index, 1));
    change(next);
  }
  function options(items: typeof outputs, value: string) {
    return <>
      {!items.some(item => item.ref === value) && <option value={value} disabled>来源已失效，请重新选择</option>}
      {items.map(item => <option key={item.ref} value={item.ref}>
        {item.index < 0 ? "填写参数" : `第 ${item.index + 1} 步`} · {label(item.field)}
      </option>)}
    </>;
  }
  return <div className="pack-composer">
    <label>副本名称<input autoFocus value={draft.name} maxLength={80}
      onChange={event => setDraft({ ...draft, name: event.target.value })}/></label>
    <p>副本保存在当前浏览器，仅保存编排，不保存这次填写的业务数据。原流程保持不变。</p>
    {steps.map((step, index) => {
      const source = plan.steps.find(item => item.id === step.source)!;
      const update = (patch: Partial<ComposedStep>) =>
        setDraft({ ...draft, steps: steps.map(item => item === step ? { ...step, ...patch } : item) });
      const required = source.confirm && steps.filter(item => item.source === step.source).length === 1;
      return <fieldset key={step.id}>
        <legend>第 {index + 1} 步 · {describe(source)}</legend>
        <div className="pack-tools">
          <span>{[source.actor, source.provider, source.project].filter(Boolean).join(" · ")}</span>
          <button type="button" aria-label={`上移第 ${index + 1} 步`} disabled={!index} onClick={() => move(index, index - 1)}><ArrowUp size={15}/></button>
          <button type="button" aria-label={`下移第 ${index + 1} 步`} disabled={index === steps.length - 1} onClick={() => move(index, index + 1)}><ArrowDown size={15}/></button>
          <button type="button" aria-label={`移除第 ${index + 1} 步`} disabled={required || steps.length === 1}
            onClick={() => change(steps.filter(item => item !== step))}><Trash2 size={15}/></button>
        </div>
        {typeof source.args?.instruction === "string" && <p>{source.args.instruction}</p>}
        {Object.entries(step.refs).map(([key, ref]) => <label key={key}>{label(key)}来源
          <select value={ref} aria-invalid={!choices(index).some(item => item.ref === ref)}
            onChange={event => update({ refs: { ...step.refs, [key]: event.target.value } })}>
            {options(choices(index), ref)}
          </select>
        </label>)}
        <label className="pack-confirm"><input type="checkbox" checked={step.confirm} disabled={source.confirm}
          onChange={event => update({ confirm: event.target.checked })}/>执行前确认{source.confirm && "（原流程要求）"}</label>
      </fieldset>;
    })}
    <div className="pack-tools">
      <strong>添加步骤</strong>
      {plan.steps.map(source => <button type="button" key={source.id} disabled={steps.length >= 20} onClick={() => {
        let serial = 1;
        while (reserved.current.has(`step${serial}`)) serial++;
        reserved.current.add(`step${serial}`);
        change([...steps, copyStep(source, `step${serial}`)]);
      }}><Plus size={14}/>{describe(source)} · {source.actor || source.provider}</button>)}
      {undo && <button type="button" onClick={() => { setDraft({ ...undo, name: draft.name }); setUndo(undefined); }}><Undo2 size={14}/>撤销步骤调整</button>}
    </div>
    <label>最终展示的结果<select value={draft.result} aria-invalid={!outputs.some(item => item.ref === draft.result)}
      onChange={event => setDraft({ ...draft, result: event.target.value })}>{options(outputs, draft.result)}</select></label>
    {broken && <p role="alert">有字段引用了后续步骤或已移除的步骤。请重新选择来源，或撤销步骤调整。</p>}
    <div className="pack-actions">
      <button type="button" onClick={cancel}>取消编辑</button>
      <button type="button" className="pack-primary" disabled={broken || !draft.name.trim()}
        onClick={() => save({ ...draft, name: draft.name.trim() })}>保存副本</button>
    </div>
  </div>;
}
