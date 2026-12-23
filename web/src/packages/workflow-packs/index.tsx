import { tr } from "@life-agent/language/locale";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, ChevronDown, Layers, Play } from "lucide-react";
import { Composer } from "./Composer";
import { copyStep, inputFields, label, sourceLabel, type Composition } from "./compose";
import "./packs.css";

export interface PackOption {
  id: string;
  name: string;
  inputs: string[];
  providers?: string[];
  blueprint?: PackPlan;
  base?: string;
  example_only: boolean;
  error?: string;
}

export interface PackStep {
  id: string;
  action: string;
  provider: string;
  actor?: string;
  role?: string;
  project?: string;
  connection?: string;
  confirm?: boolean;
  args: Record<string, string | { ref: string }> | null;
  contract: { effect: "read" | "draft_only"; outputs: Record<string, string> };
}

export interface PackPlan {
  id: string;
  space_id: string;
  environment: string;
  revision: number;
  flow: string;
  inputs: Record<string, string>;
  result: string;
  composition?: Composition;
  steps: PackStep[];
  example_only: boolean;
}

export interface PackRequest { id: string; inputs: Record<string, string>; composition?: Composition; fingerprint?: string }
export interface PackPreview { plan: PackPlan; fingerprint: string }
export interface PackRun { plan: PackPlan; inputs: Record<string, string>; result?: string }

type Props = {
  list: () => Promise<PackOption[]>;
  preview: (request: PackRequest) => Promise<PackPreview>;
  start: (request: PackRequest, key: string) => Promise<{ id: string }>;
  newKey: () => string;
  onRun: (id: string) => void;
  storage?: () => Pick<Storage, "getItem" | "setItem">;
};

const names: Record<string, string> = { "issue.read@1": "读取需求", "agent.draft@1": "生成草稿" };
export const actionName = (step: PackStep) => names[step.action] ? tr(names[step.action]) : step.action;
const platforms: Record<string, string> = { "mock.meego@1.0": "Meegle", "mock.jira@1.0": "Jira", "meego.cli@1": "Meegle", "meegle.cli@1": "Meegle" };

function optionLabel(option: PackOption) {
  const [space, environment, flow] = (option.example_only ? option.id.slice(5) : option.id).split("/");
  const providers = option.providers?.map(provider => platforms[provider] ?? provider) ?? [];
  return [option.error ? tr("不可用") : option.example_only ? tr("模拟") : tr("正式"), option.name, `${space} / ${environment}`, ...providers, flow].join(" · ");
}

export function StepLabel({ step }: { step: PackStep }) {
  return <div className="pack-step">
    <strong>{actionName(step)}</strong>
    {step.confirm && <span className="pack-check">{tr("执行前确认")}</span>}
    <span>{[step.provider, step.connection, step.project, step.actor].filter(Boolean).join(" · ")}</span>
  </div>;
}

export function ConfirmInputs({ pack, current, steps }: {
  pack: PackRun; current: number; steps: { fields?: Record<string, string> }[];
}) {
  const args = Object.entries(pack.plan.steps[current].args ?? {}).filter(([key]) => key !== "instruction");
  if (!args.length) return null;
  return <div className="pack-evidence">
    <strong>{tr("请核对本步输入")}</strong>
    {args.map(([key, value]) => {
      const [source, field] = typeof value === "string" ? [] : value.ref.split(".");
      const data = source === "input" ? pack.inputs : steps[pack.plan.steps.findIndex(step => step.id === source)]?.fields;
      return <div key={key}>
        <span>{label(key, tr)} · {typeof value === "string" ? tr("固定值") : sourceLabel(pack.plan, value.ref, tr)}</span>
        <pre>{typeof value === "string" ? value : data?.[field] ?? tr("来源不可用")}</pre>
      </div>;
    })}
  </div>;
}

export function PackLauncher({ list, preview, start, newKey, onRun, storage }: Props) {
  const [options, setOptions] = useState<PackOption[]>([]);
  const [open, setOpen] = useState(false);
  const [id, setId] = useState("");
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [review, setReview] = useState<PackPreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copies, setCopies] = useState<Composition[]>([]);
  const [selected, setSelected] = useState(-1);
  const [editing, setEditing] = useState<Composition>();
  const [savingAsNew, setSavingAsNew] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [notice, setNotice] = useState("");
  const copy = copies[selected];
  const storageKey = `workflow-copies:v1:${id}`;
  const savedData = useRef<string | null>(null);
  const requestKey = useRef("");
  const summary = useRef<HTMLHeadingElement>(null);
  const current = options.find(option => option.id === id);
  const fields = inputFields(current?.inputs ?? [], copy);
  useEffect(() => {
    if (!id || !storage) return;
    try {
      const data = storage().getItem(storageKey);
      const saved: Composition[] = JSON.parse(data ?? "[]");
      if (!Array.isArray(saved) || saved.some(item => typeof item?.name !== "string" ||
        !Array.isArray(item.steps) || item.steps.some(step => !step?.refs ||
          (item.base === current?.base && !current?.blueprint?.steps.some(source => source.id === step.source))))) throw Error();
      savedData.current = data;
      setCopies(saved);
    } catch {
      setError(tr("无法读取本机副本，请检查浏览器存储。原流程仍可运行。"));
    }
  }, [storageKey, storage, id, current]);
  useEffect(() => {
    if (!open || options.length) return;
    let active = true;
    setError("");
    list().then(items => {
      if (!active) return;
      setOptions(items);
      setId((items.find(item => !item.error) ?? items[0])?.id ?? "");
      if (!items.length) setError(tr("当前没有可用的流程包"));
    }).catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [open, list, options.length]);
  useEffect(() => { if (review) summary.current?.focus(); }, [review]);
  function reset() {
    setReview(undefined);
    requestKey.current = "";
    setError("");
    setNotice("");
    setRemoving(false);
  }
  function choose(index: number) {
    setSelected(index);
    reset();
  }
  function persist(next: Composition[], index: number) {
    try {
      if (!storage) return;
      if (storage().getItem(storageKey) !== savedData.current) {
        setError(tr("本机副本已变化，为避免覆盖，请刷新后再编辑。")); return;
      }
      const data = JSON.stringify(next);
      storage().setItem(storageKey, data);
      savedData.current = data;
      setCopies(next);
      choose(index);
      setEditing(undefined);
      setNotice(index < 0 ? tr("已移除本机副本，已切回原流程。") : tr("已保存并选中副本，预览后即可运行。"));
    } catch {
      setError(tr("未能保存到当前浏览器，编辑内容已保留，请检查可用存储空间。"));
    }
  }
  function edit(asNew: boolean) {
    if (!current?.blueprint || !current.base) return;
    reset();
    setSavingAsNew(asNew);
    const source = copy ?? { name: current.name, base: current.base, steps: current.blueprint.steps.map(step => copyStep(step)), result: current.blueprint.result };
    setEditing(asNew ? { ...source, name: tr("{0} 副本", source.name) } : source);
  }
  async function submit() {
    if (!current || current.error || busy || editing || (copy && copy.base !== current.base)) return;
    const request = { id, inputs: Object.fromEntries(fields.map(field => [field, inputs[field]])), composition: copy };
    setBusy(true);
    setError("");
    try {
      if (!review) {
        setReview(await preview(request));
      } else {
        requestKey.current ||= newKey();
        const run = await start({ ...request, fingerprint: review.fingerprint }, requestKey.current);
        onRun(run.id);
      }
    } catch (exception) {
      setError((exception as Error).message);
    } finally { setBusy(false); }
  }
  return <section className="pack-launcher">
    <button type="button" className="pack-toggle" aria-expanded={open} disabled={busy} onClick={() => setOpen(!open)}>
      <Layers size={17}/><strong>{tr("业务流程包")}</strong><span>{tr("按空间和平台选择流程")}</span><ChevronDown size={16}/>
    </button>
    <form hidden={!open} onSubmit={event => { event.preventDefault(); if (!review) void submit(); }}>
      {!current && !error && <span role="status">{tr("正在读取流程包…")}</span>}
      {current && <>
        <label>{tr("流程与空间")}<select disabled={busy || !!editing} value={id} onChange={event => {
          const next = options.find(option => option.id === event.target.value);
          if (!next) return;
          setInputs({});
          setCopies([]);
          setSelected(-1);
          setId(next.id); reset();
        }}>
          {options.map(option => <option key={option.id} value={option.id}>
            {optionLabel(option)}
          </option>)}
        </select></label>
        {current.error ? <p role="alert">{current.error}{tr("。请联系管理员核对绑定配置。")}</p>
          : <p>{current.example_only ? tr("仅模拟，不访问平台或调用模型。会保存运行记录，请填写示例数据。") : tr("预览不会执行。正式运行会读取已授权的数据，并保存输入和结果。")}</p>}
        {storage && current.blueprint && !review && (editing ?
          <Composer plan={current.blueprint} initial={editing} describe={actionName}
            cancel={() => { setEditing(undefined); reset(); }} save={draft => {
              const index = savingAsNew ? copies.length : selected;
              if (copies.some((item, position) => position !== index && item.name === draft.name)) {
                setError(tr("已有同名副本，请换一个名称。")); return;
              }
              const next = [...copies];
              next[index] = draft;
              persist(next, index);
            }}/> :
          <div className="pack-tools">
            {copies.length > 0 && <label>{tr("本机版本")}<select disabled={busy} value={selected} onChange={event => choose(Number(event.target.value))}>
              <option value={-1}>{tr("原流程")}</option>
              {copies.map((item, index) => <option key={index} value={index}>
                {item.base !== current.base && tr("已过期 ·") + " "}{item.name}
              </option>)}
            </select></label>}
            {copy && copy.base !== current.base ? <p role="alert">{tr("原流程已更新，请切回原流程重新编排。")}</p> : <>
              <button type="button" disabled={busy} onClick={() => edit(true)}>{tr("创建编排副本")}</button>
              {copy && <button type="button" disabled={busy} onClick={() => edit(false)}>{tr("编辑副本")}</button>}
            </>}
            {copy && (removing ? <>
              <button type="button" disabled={busy} onClick={() => setRemoving(false)}>{tr("保留")}</button>
              <button type="button" disabled={busy} onClick={() => persist(copies.filter(item => item !== copy), -1)}>{tr("确认移除「{0}」", copy.name)}</button>
            </> : <button type="button" disabled={busy} onClick={() => setRemoving(true)}>{tr("移除副本")}</button>)}
          </div>)}
        {notice && <p role="status">{notice}</p>}
        {!editing && fields.map(field => <label key={field}>{label(field, tr)}
          <input required disabled={busy} maxLength={8192} value={inputs[field] ?? ""}
            placeholder={current.example_only && field === "issue" ? tr("例如 1024") : undefined}
            onChange={event => { setInputs({ ...inputs, [field]: event.target.value }); reset(); }}/>
        </label>)}
        {review && <div className="pack-preview">
          <h3 ref={summary} tabIndex={-1}>{tr("执行预览 ·")} {copy?.name ?? current.name} · {review.plan.space_id} / {review.plan.environment} {tr("· 绑定 v")}{review.plan.revision}</h3>
          <ol>{review.plan.steps.map(step => <li key={step.id}>
            <StepLabel step={step}/>
            {typeof step.args?.instruction === "string" && <p>{step.args.instruction}</p>}
            {step.args && Object.keys(step.args).length > 0 && <details><summary>{tr("查看输入来源")}</summary>
              {Object.entries(step.args).map(([key, value]) => <p key={key}>{label(key, tr)} ← {typeof value === "string" ? value : sourceLabel(review.plan, value.ref, tr)}</p>)}
            </details>}
          </li>)}</ol>
          <p>{tr("流程结果取自")} {sourceLabel(review.plan, review.plan.result, tr)}</p>
        </div>}
      </>}
      {error && <p role="alert">{error}</p>}
      {current && !current.error && !editing && (!copy || copy.base === current.base) && <div className="pack-actions">
        {review ? <>
          <button type="button" disabled={busy} onClick={reset}>{tr("返回编辑")}</button>
          <button type="button" className="pack-primary" disabled={busy} onClick={() => void submit()}><Play size={14}/>
            {busy ? tr("正在启动…") : current.example_only ? tr("模拟运行") : tr("确认运行")}</button>
        </> : <button className="pack-primary" type="submit" disabled={busy}>{busy ? tr("正在检查…") : tr("预览步骤")}<ArrowRight size={14}/></button>}
      </div>}
    </form>
  </section>;
}
