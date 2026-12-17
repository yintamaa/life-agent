import { useEffect, useState } from "react";
import "./config.css";

type Field = {
  key: string; label: string; hint: string; group: string; value: string; pending?: boolean;
  kind: "bool" | "list" | "patterns" | "duration" | "number" | "limit";
};
export type Snapshot = { version: string; fields: Field[] };
export type Change = { version: string; values: Record<string, string> };
type Group = { id: string; title: string; hint: string; expanded?: boolean };

export function changes(snapshot: Snapshot, draft: Record<string, string>): Change {
  const values: Record<string, string> = {};
  for (const field of snapshot.fields) {
    const next = draft[field.key];
    if (next !== undefined && next !== field.value) values[field.key] = next;
  }
  return { version: snapshot.version, values };
}

export function ConfigForm({ groups, load, save }: {
  groups: Group[];
  load: () => Promise<Snapshot>;
  save: (change: Change) => Promise<Snapshot>;
}) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let alive = true;
    setError("");
    load().then(data => { if (alive) setSnapshot(data); })
      .catch(e => { if (alive) setError(e.message); });
    return () => { alive = false; };
  }, [load, retry]);

  const change = snapshot && changes(snapshot, draft);
  const count = change ? Object.keys(change.values).length : 0;
  useEffect(() => {
    if (!count) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [count]);

  function reload() {
    if (count && !window.confirm("放弃未保存的改动并重新读取配置？")) return;
    setDraft({}); setSaved(false); setSnapshot(undefined); setRetry(n => n + 1);
  }

  if (!snapshot || !change) return error
    ? <p role="alert">{error} <button onClick={reload}>重新读取</button></p>
    : <p role="status">读取配置中…</p>;

  return <form className="cfg-form" onInvalid={e => { const section = (e.target as HTMLElement).closest("details"); if (section) section.open = true; }} onSubmit={async e => {
    e.preventDefault();
    if (busy || !count) return;
    setBusy(true); setError("");
    try {
      setSnapshot(await save(change));
      setDraft({}); setSaved(true);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }}>
    {groups.map(group => {
      const fields = snapshot.fields.filter(f => f.group === group.id);
      if (!fields.length) return null;
      return <details key={group.id} open={group.expanded}>
        <summary>{group.title}
          {fields.some(f => f.pending) && <small>待重启</small>}
          {fields.some(f => f.key in change.values) && <small>未保存</small>}
        </summary>
        <p>{group.hint}</p>
        {fields.map(f => {
          const value = draft[f.key] ?? f.value;
          function edit(v: string) {
            setDraft(d => ({ ...d, [f.key]: v })); setSaved(false); setError("");
          }
          const props = { disabled: busy, "aria-label": f.label };
          return <label key={f.key}>
            <span>{f.label}{f.pending && <em>待重启</em>}{f.hint && <small>{f.hint}</small>}</span>
            {f.kind === "bool"
              ? <input {...props} type="checkbox" checked={value === "true"} onChange={e => edit(String(e.target.checked))}/>
              : f.kind === "list" || f.kind === "patterns"
              ? <textarea {...props} rows={2} placeholder="未设置" value={value} onChange={e => edit(e.target.value)}/>
              : <input {...props} type={f.kind === "duration" ? "text" : "number"} required min={f.kind === "limit" ? 0 : 1}
                  max={1000000} value={value} onChange={e => edit(e.target.value)}/>}
          </label>;
        })}
      </details>;
    })}
    <footer>
      {error && <div role="alert">{error} <button type="button" onClick={reload}>重新读取</button></div>}
      <span role="status">{busy ? "正在保存…" : count ? count + " 项未保存" : saved ? "已保存" : "服务端配置"}</span>
      {count > 0 && <button type="button" disabled={busy} onClick={() => { setDraft({}); setError(""); }}>撤销</button>}
      <button type="submit" disabled={busy || !count}>保存配置</button>
    </footer>
  </form>;
}
