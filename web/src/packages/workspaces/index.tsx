import { createContext, useContext, useRef, useState, useSyncExternalStore } from "react";
import { Check, ChevronDown, ExternalLink, Plus, X } from "lucide-react";
import { tr } from "@life-agent/language/locale";
import { shortcuts, webOrigin, workspaceNote, workspaceNoteKey, type Shortcut } from "./links";
import "./switch.css";

type Current = { name: string; native?: string; scope?: string };
export const Workspace = createContext<Current | undefined>(undefined);
declare global { interface Window { LifeAgentWorkspaceNote?: string } }
const noteEvent = "lifeagent:workspace-note";
function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(noteEvent, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(noteEvent, onChange);
  };
}

export function WorkspaceSwitch({ place }: { place: "rail" | "today" | "more" }) {
  const current = useContext(Workspace);
  const noteKey = workspaceNoteKey(current?.scope);
  const note = useSyncExternalStore(subscribe, () => {
    if (current?.native) return workspaceNote(window.LifeAgentWorkspaceNote);
    try { return noteKey ? workspaceNote(localStorage.getItem(noteKey)) : ""; }
    catch { return ""; }
  }, () => "");
  if (!current || (place === "more" && !current.native)) return null;
  const name = note || current.name;
  const label = tr("切换工作台，当前为{0}", name);
  const content = <><bdi>{name}</bdi><ChevronDown size={14} aria-hidden/></>;
  const props = { className: "ws-switch ws-" + place, "aria-label": label, title: label };
  if (current.native) return <a {...props} href={current.native}>{content}</a>;
  return <BrowserSwitch name={current.name} note={note} noteKey={noteKey} trigger={open =>
    <button type="button" {...props} aria-haspopup="dialog" onClick={open}>{content}</button>}/>;
}

const key = "moki.workspace.links.v1";
function BrowserSwitch({ name, note, noteKey, trigger }: {
  name: string; note: string; noteKey?: string; trigger: (open: () => void) => React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [rows, setRows] = useState<Shortcut[]>([]);
  const [mode, setMode] = useState<"list" | "add" | "edit" | "note">("list");
  const [error, setError] = useState("");
  const origin = location.origin;
  const unavailable = tr("浏览器无法保存工作台网址，请检查网站存储权限。");
  function open() {
    setMode("list");
    setError("");
    try { setRows(shortcuts(localStorage.getItem(key) ?? "[]", origin)); }
    catch { setRows([]); setError(unavailable); }
    ref.current?.showModal();
  }
  function save(next: Shortcut[]) {
    try { localStorage.setItem(key, JSON.stringify(next)); }
    catch { setError(unavailable); return; }
    setRows(next);
    setMode("list");
    setError("");
  }
  return <>
    {trigger(open)}
    <dialog className="ws-dialog" ref={ref} aria-label={tr("切换工作台")}
      onClick={event => { if (event.target === event.currentTarget) ref.current?.close(); }}>
      <div>
        <header><strong>{mode === "note" ? tr("本机备注") : mode === "add" ? tr("添加工作台") : tr("切换工作台")}</strong>
          {(mode === "list" || mode === "edit") && !!rows.length && <button type="button" onClick={() => setMode(mode === "edit" ? "list" : "edit")}>
            {mode === "edit" ? tr("完成") : tr("管理")}</button>}
          <button type="button" aria-label={tr("关闭")} onClick={() => ref.current?.close()}><X size={18}/></button>
        </header>
        {mode === "note" && noteKey ? <form key="note" onInput={() => setError("")} onSubmit={event => {
          event.preventDefault();
          const raw = String(new FormData(event.currentTarget).get("note") ?? "").trim();
          const next = workspaceNote(raw);
          if (raw && !next) return setError(tr("请使用 48 个字以内的单行备注。"));
          try {
            if (next) localStorage.setItem(noteKey, next);
            else localStorage.removeItem(noteKey);
          } catch { return setError(tr("未保存备注。请允许浏览器存储后重试。")); }
          window.dispatchEvent(new Event(noteEvent));
          setError("");
          setMode("list");
        }}>
          <label>{tr("工作台名称")}<input name="note" autoComplete="off" autoFocus placeholder={name} defaultValue={note}/></label>
          <p>{tr("仅在此浏览器显示。留空可恢复为「{0}」。", name)}</p>
          <footer><button type="button" onClick={() => { setError(""); setMode("list"); }}>{tr("取消")}</button>
            <button type="submit">{tr("保存")}</button></footer>
        </form> : mode === "add" ? <form key="add" onInput={() => setError("")} onSubmit={event => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const url = webOrigin(String(data.get("url")));
          if (!url) return setError(tr("请填写工作台的 HTTPS 网址或本机网址，不能使用配对邀请。"));
          if (url === origin || rows.some(row => row.origin === url)) return setError(tr("此工作台已在列表中。"));
          const raw = String(data.get("name") ?? "").trim();
          if (raw && !workspaceNote(raw)) return setError(tr("请使用 48 个字以内的单行备注。"));
          save([...rows, { origin: url, name: raw || new URL(url).host }]);
        }}>
          <label>{tr("工作台网址")}<input autoFocus required autoComplete="off" name="url" inputMode="url"
            placeholder="https://…" maxLength={2048}/></label>
          <label>{tr("名称（可选）")}<input name="name"/></label>
          <p>{tr("只在此浏览器保存网址和名称。新标签页使用目标工作台自己的登录。")}</p>
          <footer><button type="button" onClick={() => { setError(""); setMode("list"); }}>{tr("取消")}</button>
            <button type="submit">{tr("添加")}</button></footer>
        </form> : <>
          <div className="ws-row" aria-current="true">
            <Check size={16} aria-label={tr("当前")}/><span><bdi>{note || name}</bdi><small>{origin}</small></span>
            {noteKey ? <button type="button" onClick={() => { setError(""); setMode("note"); }}>{tr("本机备注")}</button> : tr("当前")}
          </div>
          {rows.map(row => {
            const title = <span><bdi>{row.name}</bdi><small>{row.origin}</small></span>;
            return mode === "edit" ? <div key={row.origin} className="ws-row">{title}
              <button type="button" aria-label={tr("移除 {0}", row.name)} onClick={() => save(rows.filter(v => v !== row))}>{tr("移除")}</button>
            </div> : <a key={row.origin} className="ws-row" href={row.origin} target="_blank" rel="noopener noreferrer"
              onClick={() => ref.current?.close()}>{title}<ExternalLink size={15} aria-label={tr("在新标签页打开")}/></a>;
          })}
          {mode === "list" && <button className="ws-add" type="button" onClick={() => { setError(""); setMode("add"); }}>
            <Plus size={16}/>{tr("添加工作台")}</button>}
        </>}
        {error && <p role="alert">{error}</p>}
      </div>
    </dialog>
  </>;
}
