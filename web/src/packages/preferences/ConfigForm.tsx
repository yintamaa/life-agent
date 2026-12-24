import { tr } from "@life-agent/language/locale";
import { useEffect, useId, useRef, useState } from "react";
import { useConfigEditor, type Backend, type Editor, type Field } from "./editor";
import "./config.css";

export type Group = { id: string; title: string; hint: string; expanded?: boolean; search?: string; optionLabel?: (value: string) => string };

const units: Record<string, string> = { m: "分钟", h: "小时", s: "秒" };
export function durationLabel(value: string) {
  const parts = /^(\d+)([smh])$/.exec(value);
  return parts ? parts[1] + " " + tr(units[parts[2]]) : value;
}

function Duration({ id, field, value, edit, invalid }: {
  id: string; field: Field; value: string; edit: (v: string) => void; invalid?: boolean;
}) {
  const [custom, setCustom] = useState(false);
  const parts = /^(\d*)([smh])$/.exec(value);
  const simple = parts && !custom;
  return <div className="cfg-time">
    {simple
      ? <input id={id} aria-invalid={invalid} aria-describedby={id + "-hint"} type="number" min="1" required value={parts[1]}
          onChange={e => edit(e.target.value + parts[2])}/>
      : <input id={id} aria-invalid={invalid} aria-describedby={id + "-hint"} type="text" required value={value}
          placeholder={tr("例如 1h30m")} onChange={e => edit(e.target.value)}/>}
    <select aria-label={tr(field.label) + tr("的单位")} value={simple ? parts[2] : "custom"}
      onChange={e => {
        const unit = e.target.value;
        setCustom(unit === "custom");
        if (unit !== "custom") edit((parts?.[1] ?? "") + unit);
      }}>
      {Object.entries(units).map(([key, label]) => <option value={key} key={key}>{tr(label)}</option>)}
      <option value="custom">{tr("自定义")}</option>
    </select>
    {!simple && <small>{tr("例如 1h30m 表示 1 小时 30 分钟")}</small>}
  </div>;
}

function Control({ field: f, editor, match, optionLabel }: { field: Field; editor: Editor; match: boolean; optionLabel?: Group["optionLabel"] }) {
  const id = useId();
  const row = useRef<HTMLDivElement>(null);
  const value = editor.draft[f.key] ?? f.value;
  const edit = (v: string) => editor.edit(f, v);
  const review = f.key in editor.draft && editor.review.includes(f.key);
  const latest = f.kind === "bool" ? (f.value === "true" ? tr("开启") : tr("关闭"))
    : f.kind === "duration" ? durationLabel(f.value) : f.kind === "choice" && optionLabel ? optionLabel(f.value) : f.value;
  const problem = editor.feedback?.error?.includes(f.label);
  useEffect(() => {
    if (match) row.current?.scrollIntoView({block:"nearest"});
  }, [match]);
  useEffect(() => {
    if (problem) row.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [problem]);
  const props = { id, "aria-describedby": id + "-hint", "aria-invalid": problem || undefined };
  return <div ref={row} className={"cfg-row cfg-" + f.kind + (match ? " cfg-match" : "")}>
    <div>
      <label htmlFor={id}>{tr(f.label)}</label>
      {f.pending && <small className="cfg-pending">{f.live ? tr("待应用") : tr("待重启")}</small>}
      <div id={id + "-hint"}>
        {f.hint && <small>{tr(f.hint)}</small>}
        {review && <small className="cfg-review">{tr("其他地方已改成「{0}」", latest || tr("未设置"))}</small>}
      </div>
    </div>
    {f.kind === "bool"
      ? <input {...props} type="checkbox" role="switch" checked={value === "true"} onChange={e => edit(String(e.target.checked))}/>
      : f.kind === "choice"
      ? <select {...props} value={value} onChange={e => edit(e.target.value)}>
          {f.options?.map(option => <option key={option} value={option}>{optionLabel ? optionLabel(option) : option}</option>)}
        </select>
      : f.kind === "list" || f.kind === "patterns"
      ? <textarea {...props} rows={2} placeholder={tr("未设置")} value={value} onChange={e => edit(e.target.value)}/>
      : f.kind === "duration" ? <Duration id={id} field={f} invalid={problem || undefined} value={value} edit={edit}/>
      : <input {...props} type="number" required min={f.kind === "limit" ? 0 : 1}
          max={1000000} value={value} onChange={e => edit(e.target.value)}/>}
  </div>;
}

function Section({ group, fields, editor }: { group: Group; fields: Field[]; editor: Editor }) {
  const { feedback, saving, loading } = editor;
  const count = fields.filter(f => f.key in editor.draft).length;
  const info = feedback?.group === group.id ? feedback : null;
  const busy = !!saving || loading;
  const pending = fields.some(f => f.pending && !f.live);
  const unconfirmed = fields.some(f => f.pending && f.live);
  const term = group.search?.trim().toLowerCase();
  const match = term && fields.find(f => tr(f.label).toLowerCase().includes(term));
  return <form className="cfg-form" aria-label={group.title} onSubmit={e => {
    e.preventDefault();
    void editor.submit(group.id);
  }}>
    <p>{group.hint}</p>
    <fieldset disabled={busy}>
      {fields.map(f => <Control key={f.key} field={f} editor={editor} optionLabel={group.optionLabel} match={match === f}/>)}
    </fieldset>
    {count > 0 && <footer>
      {info?.error && <div role="alert">{info.error}
        {!fields.some(f => info.error?.includes(f.label)) &&
          <button type="button" disabled={busy} onClick={() => editor.compare(group.id)}>{tr("重新读取")}</button>}
      </div>}
      {info?.message && <div role="status">{info.message}</div>}
      <span role="status">{loading ? tr("正在读取…") : saving === group.id ? tr("正在保存…") : count + " " + tr("项未保存")}</span>
      <button type="button" disabled={busy} onClick={() => editor.clearGroup(group.id)}>{tr("撤销")}</button>
      <button type="submit" disabled={busy}>{tr("保存更改")}</button>
    </footer>}
    {!count && unconfirmed && <div className="cfg-result" role={info?.error ? "alert" : "status"}>
      {info?.error || tr("设置已保存，节点尚未确认生效。请核对电脑上的节点配置，再重新读取。")}
      <button type="button" className="btn btn-quiet btn-sm" disabled={busy} onClick={() => editor.compare(group.id)}>{loading ? tr("正在读取…") : tr("重新读取")}</button>
    </div>}
    {!count && !unconfirmed && (info?.message || pending) && <p className={info?.message ? "cfg-result cfg-saved" : "cfg-result"} role="status">
      {info?.message}{pending && (info?.message ? "，" : "") + tr("重启工作台后生效")}
    </p>}
  </form>;
}

function Sections({ editor, groups }: { editor: Editor; groups: Group[] }) {
  const snapshot = editor.snapshot;
  if (!snapshot) return editor.error
    ? <p role="alert">{editor.error} <button onClick={editor.reload}>{tr("重新读取")}</button></p>
    : <p role="status">{tr("正在读取设置…")}</p>;
  return <>{groups.map(group => {
    const fields = snapshot.fields.filter(f => f.group === group.id);
    if (!fields.length) return null;
    const section = <Section key={group.id} group={group} fields={fields} editor={editor}/>;
    return groups.length === 1 ? section : <details key={group.id} open={group.expanded}>
      <summary>{group.title}{fields.some(f => f.key in editor.draft) && " " + tr("· 未保存")}</summary>
      {section}
    </details>;
  })}</>;
}

function Standalone({ groups, load, save }: Backend & { groups: Group[] }) {
  const editor = useConfigEditor({load, save});
  return <Sections groups={groups} editor={editor}/>;
}

export function ConfigForm(props: { groups: Group[] } & (Backend | { editor: Editor })) {
  return "editor" in props ? <Sections {...props}/> : <Standalone {...props}/>;
}
