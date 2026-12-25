import { createContext, useContext, useRef, useState } from "react";
import { Check, ChevronDown, ExternalLink, Plus, X } from "lucide-react";
import { tr } from "@life-agent/language/locale";
import { shortcuts, webOrigin, type Shortcut } from "./links";
import "./switch.css";

export const Workspace = createContext<{ name: string; native?: string } | undefined>(undefined);

export function WorkspaceSwitch({ place }: { place: "rail" | "today" | "more" }) {
  const current = useContext(Workspace);
  if (!current || (place === "more" && !current.native)) return null;
  const label = tr("切换工作台，当前为{0}", current.name);
  const content = <><bdi>{current.name}</bdi><ChevronDown size={14} aria-hidden/></>;
  const props = { className: "ws-switch ws-" + place, "aria-label": label, title: label };
  if (current.native) return <a {...props} href={current.native}>{content}</a>;
  return <BrowserSwitch name={current.name} trigger={open =>
    <button type="button" {...props} aria-haspopup="dialog" onClick={open}>{content}</button>}/>;
}

const key = "moki.workspace.links.v1";
function BrowserSwitch({ name, trigger }: { name: string; trigger: (open: () => void) => React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [rows, setRows] = useState<Shortcut[]>([]);
  const [mode, setMode] = useState<"list" | "add" | "edit">("list");
  const [error, setError] = useState("");
  const origin = location.origin;
  const unavailable = tr("浏览器无法保存工作台网址，请检查网站存储权限。");
  function open() {
    setMode("list");
    setError("");
    try { setRows(shortcuts(localStorage.getItem(key) ?? "[]", origin)); }
    catch { setError(unavailable); }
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
        <header><strong>{mode === "add" ? tr("添加工作台") : tr("切换工作台")}</strong>
          {mode !== "add" && !!rows.length && <button type="button" onClick={() => setMode(mode === "edit" ? "list" : "edit")}>
            {mode === "edit" ? tr("完成") : tr("管理")}</button>}
          <button type="button" aria-label={tr("关闭")} onClick={() => ref.current?.close()}><X size={18}/></button>
        </header>
        {mode === "add" ? <form onInput={() => setError("")} onSubmit={event => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const url = webOrigin(String(data.get("url")));
          if (!url) return setError(tr("请填写工作台的 HTTPS 网址或本机网址，不能使用配对邀请。"));
          if (url === origin || rows.some(row => row.origin === url)) return setError(tr("此工作台已在列表中。"));
          save([...rows, { origin: url, name: String(data.get("name")).trim() || new URL(url).host }]);
        }}>
          <label>{tr("工作台网址")}<input autoFocus required autoComplete="off" name="url" inputMode="url"
            placeholder="https://…" maxLength={2048}/></label>
          <label>{tr("名称（可选）")}<input name="name" maxLength={48}/></label>
          <p>{tr("只在此浏览器保存网址和名称。新标签页使用目标工作台自己的登录。")}</p>
          <footer><button type="button" onClick={() => { setError(""); setMode("list"); }}>{tr("取消")}</button>
            <button type="submit">{tr("添加")}</button></footer>
        </form> : <>
          <div className="ws-row" aria-current="true"><span><bdi>{name}</bdi><small>{origin}</small></span>
            <Check size={16} aria-hidden/>{tr("当前")}</div>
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
