import { tr } from "@life-agent/language/locale";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronRight, Folder, FolderOpen, FolderPlus, Monitor, RefreshCw, X } from "lucide-react";
import { compactPath, projectName, type Computer, type FolderPage, type Project } from "./choices";
import type { DialogComponent, FolderActions } from "./index";

export function projectHint(node: Computer) {
  if (node.workspace_restart) return "";
  if (node.workspace_access === "restart" || node.project_access === "update")
    return tr("请在执行电脑上更新节点，空闲时完整重启后刷新列表");
  if (node.project_access === "pair") return tr("请先将执行电脑与这个工作台配对");
  if (node.project_access === "disabled") return tr("这台电脑未开放项目目录");
  if (node.project_access === "restricted") return tr("要添加项目，请使用已有管理权限的设备。");
  if (!node.workspace_access && !node.project_access) return tr("要添加项目，请在电脑工作台的「新建会话 → 工作区」中添加，再回来刷新。");
  return "";
}

export function ComputerSelect({ nodes, value, onChange, all, disabled }: {
  nodes: readonly Computer[]; value: string; onChange: (name: string) => void; all?: boolean; disabled?: boolean;
}) {
  const online = nodes.filter(n => n.online);
  if (online.length <= 3 && online.reduce((len, n) => len + n.name.length, 0) <= 24 && (!value || online.some(n => n.name === value))) {
    return <div role="group" aria-label={tr("执行电脑")} className="workspace-computers">
      <Monitor size={16} aria-hidden/>
      {all && <button type="button" disabled={disabled} aria-pressed={!value} onClick={() => onChange("")}>{tr("全部电脑")}</button>}
      {online.map(n => <button type="button" key={n.name} disabled={disabled} aria-pressed={n.name === value}
        aria-label={tr("执行电脑 · {0}", n.name)} onClick={() => onChange(n.name)}>{n.name}</button>)}
    </div>;
  }
  return <label className="workspace-computer">
    <Monitor size={16} aria-hidden/>{tr("执行电脑")}
    <select aria-label={tr("执行电脑 · {0}", value || (all ? tr("全部电脑") : tr("选择电脑")))} disabled={disabled} value={value} onChange={event => onChange(event.target.value)}>
      {(all || !value) && <option value="" disabled={!all}>{all ? tr("全部电脑") : tr("选择电脑")}</option>}
      {value && !nodes.some(n => n.name === value) && <option disabled value={value}>{tr("已离线 · {0}", value)}</option>}
      {nodes.map(n => <option key={n.name} disabled={!n.online} value={n.name}>
        {n.online ? n.name : tr("已离线 · {0}", n.name)}
      </option>)}
    </select>
  </label>;
}

function Location({ path }: {path: string}) {
  return <details className="workspace-location">
    <summary>{tr("查看完整路径")}</summary>
    <small dir="auto">{path}</small>
  </details>;
}

function message(reason: unknown) {
  return reason instanceof Error && !(reason instanceof TypeError) ? tr(reason.message) : tr("操作未确认，请刷新列表后重试。");
}

export function FolderBrowser({ Dialog, nodes, computer, value, onChange, actions, onClose, onNative, onAdded }: {
  Dialog: DialogComponent; nodes: readonly Computer[]; computer?: Computer; value: string; onChange: (name: string) => void;
  actions: FolderActions; onClose: () => void; onNative: () => void; onAdded: (project: Project) => void;
}) {
  const [page, setPage] = useState<FolderPage>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [worktree, isolate] = useState(false);
  const read = useRef<AbortController>();
  const lock = useRef(false);
  const previousName = useRef("");
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const ready = computer?.project_access === "ready";
  const projects = computer?.info?.workspaces ?? [];
  const parent = page?.path ? page : page?.folders.find(folder => folder.container);
  const existing = page && projects.find(project => project.path === page.path && project.worktree === worktree);
  const mayBind = page?.path && !page.container;

  function suggested(folder: FolderPage, copy = false) {
    return projectName({ name: folder.name, path: folder.path, worktree: copy }, projects);
  }
  async function browse(path: string, after = "") {
    read.current?.abort();
    const request = read.current = new AbortController();
    setError("");
    setLoading(true);
    try {
      const result = await actions.browse(value, path, after, request.signal);
      if (request.signal.aborted) return;
      if (result.path !== path) throw Error(tr("项目位置已变化，请刷新后重新选择"));
      if (after && page?.path === path) {
        setPage({ ...result, folders: [...page.folders, ...result.folders] });
      } else {
        setPage(result);
        setName(suggested(result));
        isolate(false);
        if (list.current) list.current.scrollTop = 0;
      }
    } catch (e) {
      if (!request.signal.aborted) setError(message(e));
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }
  useEffect(() => {
    if (ready) void browse("");
    else { setPage(undefined); setCreating(false); setError(""); }
    return () => read.current?.abort();
  }, [ready, value]);

  function newProject(start: boolean) {
    setCreating(start);
    setError("");
    if (start) previousName.current = name;
    setName(start ? "" : previousName.current);
    if (start) requestAnimationFrame(() => field.current?.focus());
  }
  async function submit() {
    if (!parent || !ready || loading || lock.current || !name.trim() || (!creating && !mayBind)) return;
    lock.current = true;
    setSaving(true);
    setError("");
    try {
      const { project } = await actions.register(value, {
        action: creating ? "create" : "bind", path: parent.path, name, worktree: !creating && worktree,
      });
      onAdded(project);
    } catch (e) {
      setError(message(e));
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }

  const title = creating ? tr("新建项目") : tr("添加工作区");
  return <Dialog className="workspace-add workspace-browser" title={title} busy={saving}
    onDismiss={() => creating ? newProject(false) : onClose()}>
    <header><h3>{title}</h3>
      <button type="button" className="btn btn-quiet" aria-label={tr("关闭")} disabled={saving} onClick={onClose}><X size={18}/></button>
    </header>
    {nodes.length > 1 || !computer ?
      <ComputerSelect nodes={nodes} value={value} onChange={onChange} disabled={saving}/> :
      <p className="workspace-machine"><Monitor size={16} aria-hidden/>{tr("执行电脑 · {0}", value)}</p>}
    {!computer && <p>{value ? tr("电脑已离线，请刷新列表或另选电脑。") : tr("先选择项目要放在哪台电脑上。")}</p>}
    {computer && !ready && <p>{projectHint(computer)}</p>}
    {ready && !creating && <>
      <div className="workspace-directory">
        {page?.path ? <button type="button" className="btn btn-quiet" onClick={() => void browse(page.parent)} disabled={loading || saving}
          aria-label={tr("上一级")}><ArrowLeft size={17}/></button> : <span>{tr("项目位置")}</span>}
        {page?.path && <b title={page.path}>{page.container ? tr("工作台项目") : page.name}</b>}
        <button type="button" className="btn btn-quiet" title={tr("刷新目录")} aria-label={tr("刷新目录")}
          disabled={loading || saving} onClick={() => void browse(page?.path ?? "")}><RefreshCw size={16}/></button>
        {parent && <button type="button" className="btn btn-ghost" disabled={loading || saving}
          onClick={() => newProject(true)}><FolderPlus size={16}/>{tr("新建项目")}</button>}
      </div>
      {page?.path && <Location key={page.path} path={page.path}/>}
      <div className="workspace-folders" ref={list} aria-busy={loading}>
        {page?.folders.map(folder => <button type="button" key={folder.path} disabled={loading || saving}
          onClick={() => void browse(folder.path)}>
          <Folder size={17} aria-hidden/><span>{folder.container ? tr("工作台项目") : folder.name}
            {!page.path && <small title={folder.path}>{folder.container ? tr("仅供此工作台使用") : compactPath(folder.path)}</small>}</span><ChevronRight size={16} aria-hidden/>
        </button>)}
        {page?.next && <button type="button" disabled={loading || saving} onClick={() => void browse(page.path, page.next)}>
          {tr("加载更多文件夹")}</button>}
        {loading ? <p role="status">{tr("正在读取…")}</p> : page && !page.folders.length &&
          <p>{tr("这里没有子文件夹")}</p>}
      </div>
      {!page?.path && computer?.workspace_access && <button type="button" className="btn btn-quiet workspace-native" disabled={saving}
        onClick={onNative}><FolderOpen size={16}/>{tr("另选本机文件夹")}</button>}
      {!page?.path && <small>{tr("只显示已开放的目录。默认在「工作台项目」新建。")}</small>}
    </>}
    {ready && creating && parent && <div className="workspace-path">
      {tr("创建位置 · {0}", parent.container ? tr("工作台项目") : compactPath(parent.path))}
      <Location path={parent.path}/>
    </div>}
    {ready && (creating || mayBind) && <>
      <label>{creating ? tr("项目名称") : tr("工作区名称")}
        <input ref={field} value={name} readOnly={saving || loading || !!existing && !creating} maxLength={255}
          autoComplete="off" spellCheck={false} onChange={event => { setName(event.target.value); setError(""); }}
          onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); void submit(); } }}/>
      </label>
      {!creating && <label className="workspace-copy"><input type="checkbox" checked={worktree} disabled={saving || loading} onChange={event => {
        isolate(event.target.checked); setError(""); setName(suggested(page!, event.target.checked));
      }}/>{tr("使用独立副本（需 Git 项目）")}</label>}
      <small>{creating ? tr("创建一个空文件夹，并将它用作工作区。") : worktree ?
        tr("从 Git 项目当前提交创建工作树，不含未提交的改动。") : tr("直接在此文件夹工作，能看到未提交的改动。支持非 Git 文件夹。")}</small>
    </>}
    {error && <p role="alert">{error}</p>}
    <footer>
      <button type="button" className="btn btn-quiet" disabled={saving} onClick={() => creating ? newProject(false) : onClose()}>
        {creating ? tr("上一步") : tr("取消")}</button>
      {ready && (creating || mayBind) && <button type="button" className="btn btn-primary" disabled={loading || saving || !name.trim()} onClick={() => void submit()}>
        {saving ? tr("正在处理…") : creating ? tr("创建并选用") : existing ? tr("选用工作区") : tr("使用此文件夹")}</button>}
    </footer>
  </Dialog>;
}
