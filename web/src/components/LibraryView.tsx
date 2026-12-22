import { tr } from "@life-agent/language/locale";
import { QueryFeedback, QueryField, useQueryRecovery } from "../packages/controls";
import { Md } from "../lib/md";
import { useEffect, useState } from "react";
import { BookOpen, FileText, GitBranch, Link2 } from "lucide-react";
import { postJSON, req } from "../api";
import { admin, Contribute, stamp, StudioDialog } from "./Knowledge";

type Inventory = { members?: { title:string; link:string }[]; skipped:number };
type Source = { members?:Source[]; pending?:number; failed?:number; title?:string; id:string; link:string; project:string; kind:string; checked:number; disabled:boolean; due:number; revision:string; problem:string; parts:number; files:number; skipped:number };
type Report = { id:string; state:string; task:string; result?:string };
type Group = { topic:string; project:string; count:number; duplicates:number; conflicts:number; reports?:Report[] };
type Ref = { title:string; link:string; file:string };
type Article = { id:string; title:string; project:string; kind:string; state:string; body:string; sources:Ref[]; conflict:boolean };
type Catalogue = { sources:Source[]; groups:Group[]; items:Article[]; total:number; auto:boolean };
const change = (action:string, value:object) => postJSON("/api/library/" + action, value, admin);
const groupName = (g:Group) => (g.project ? "#" + g.project : tr("全局")) + " · " + g.topic;
const groupKey = (g:Group) => JSON.stringify([g.project, g.topic]);

function AddLinks({ close, refresh }: { close:()=>void; refresh:()=>void }) {
  const [links, set] = useState("");
  const [project, scope] = useState("");
  const [code, mode] = useState(false);
  const [folder, directory] = useState(false);
  const [preview, result] = useState<Inventory>();
  const [checking, check] = useState(false);
  const kind = code ? "codebase" : folder ? "lark_dir" : "lark";
  const clear = () => { result(undefined); fail(""); };
  const [error, fail] = useState("");
  const [busy, lock] = useState(false);
  const list = [...new Set(links.split("\n").map(s => s.trim()).filter(Boolean))];
  async function inspect() {
    check(true); clear();
    try {
      const all: Inventory = { members: [], skipped: 0 };
      for (const link of list) {
        const v = await postJSON<Inventory>("/api/library/preview", { link, kind }, admin);
        all.members!.push(...(v.members ?? [])); all.skipped += v.skipped;
      }
      all.members = Array.from(new Map(all.members!.map(m => [m.link, m])).values());
      result(all);
    } catch (e) { fail((e as Error).message); }
    finally { check(false); }
  }
  return <StudioDialog title={tr("挂链接")} close={() => !busy && close()}>
    <form onSubmit={async e => {
      e.preventDefault();
      if (busy || checking || !list.length) return;
      lock(true);
      const bad:string[] = [], errors = new Set<string>();
      for (const link of list) {
        try { await change("add", { link, project, kind }); }
        catch (e) { bad.push(link); errors.add((e as Error).message); }
      }
      refresh();
      if (!bad.length) { close(); return; }
      result(undefined); set(bad.join("\n")); lock(false);
      fail(tr("已添加") + " " + (list.length - bad.length) + " " + tr("条，以下链接未添加。") + [...errors].join(" · "));
    }}>
      <div className="library-modes" role="group" aria-label={tr("知识类型")}>
        <button type="button" aria-pressed={!code} disabled={checking || busy} onClick={() => { mode(false); clear(); }}><FileText size={17}/>{tr("文档")}</button>
        <button type="button" aria-pressed={code} disabled={checking || busy} onClick={() => { mode(true); clear(); }}><GitBranch size={17}/>{tr("代码")}</button>
      </div>
      {!code && <div className="library-range">
        <label className="studio-check"><input type="radio" name="scope" disabled={checking || busy} checked={!folder} onChange={() => { directory(false); clear(); }}/>{tr("当前文档")}</label>
        <label className="studio-check"><input type="radio" name="scope" disabled={checking || busy} checked={folder} onChange={() => { directory(true); clear(); }}/>{tr("当前目录")}</label>
      </div>}
      <label>{code ? tr("Codebase 仓库或前缀") : folder ? tr("飞书 Wiki 节点或云盘文件夹") : tr("飞书文档链接")} {tr("· 每行一个")}
        <textarea required autoFocus rows={3} disabled={checking || busy} placeholder={code ? "team/*\nteam/service-*\nteam/one-repo" : folder ? "https://example.feishu.cn/wiki/…\nhttps://example.feishu.cn/drive/folder/…" : "https://example.feishu.cn/docx/…"} value={links} onChange={e => { set(e.target.value); clear(); }}/>
      </label>
      <small>{code ? tr("使用 bytedcli。支持仓库链接或路径，末尾 * 匹配此前缀下所有可读仓库。同步根目录、说明文档、依赖清单和 docs、doc 下的文档。") : folder ? tr("使用 lark-cli 递归读取该 Wiki 节点及子节点，或云盘文件夹下的飞书新版文档。跳过快捷方式、表格等其他类型。") : tr("使用 lark-cli 仅读取链接指向的飞书新版文档或 Wiki 单页。")}</small>
      {preview && <div className="library-preview" role="status">
        <b>{tr("匹配")} {preview.members?.length ?? 0} {code ? tr("个仓库") : tr("篇文档")}{preview.skipped > 0 && " " + tr("· 已跳过") + " " + preview.skipped + " " + tr("项")}</b>
        {preview.members?.map(m => <div key={m.link}>{m.title || m.link}</div>)}
      </div>}
      <label>{tr("限定项目")}<input maxLength={60} disabled={busy} placeholder={tr("留空为全局")} value={project} onChange={e => scope(e.target.value)}/></label>
      <small>{tr("每 24 小时重新检查范围并同步。小刺会在相关对话中引用正文")}{project && tr("，提问时单独写出 #") + project}{tr("。启用自动归纳后会将正文发送给模型。")}</small>
      {error && <div role="alert">{error}</div>}
      <footer><button disabled={busy} type="button" className="btn btn-quiet" onClick={close}>{tr("取消")}</button>
        {(folder || code) && <button type="button" disabled={busy || checking || !list.length} className="btn btn-ghost" onClick={inspect}>{checking ? tr("查询中…") : tr("预览范围")}</button>}
        <button className="btn btn-primary" disabled={busy || checking || !list.length}>{busy ? tr("添加中…") : tr("添加并同步")}</button></footer>
    </form>
  </StudioDialog>;
}

function Address({ link }: { link:string }) {
  return link.startsWith("https://") ? <a href={link} target="_blank" rel="noreferrer">{link}</a> : <span>{link}</span>;
}

const readLibrary = (url: string, signal: AbortSignal) => req<Catalogue>(url, { signal });
const syncing = (s:Source) => !s.disabled && (s.due <= Date.now() || !!s.pending);

export function LibraryView({ attach, show }: { attach:boolean; show:(v:boolean)=>void }) {
  const [source, filter] = useState("");
  const [key, select] = useState("");
  const [q, search] = useState("");
  const [conflicts, flag] = useState(false);
  const [offset, page] = useState(0);
  const [error, fail] = useState("");
  const [busy, lock] = useState(false);
  const reset = () => { filter(""); select(""); search(""); page(0); flag(false); };
  const [project, topic] = key ? JSON.parse(key) : ["",""];
  const params = new URLSearchParams({ source, project, topic, q, conflicts: conflicts ? "1" : "", offset: String(offset) });
  const query = useQueryRecovery("/api/library?" + params, readLibrary, q ? 220 : 0,
    v => v.sources.some(syncing) ? 2400 : v.auto ? 12000 : 60000);
  const { data, refresh, last } = query;
  const pending = last?.sources.some(syncing);
  useEffect(() => {
    if (!data) return;
    if (source && !data.sources.some(s => s.id === source)) { filter(""); page(0); }
    if (key && !data.groups.some(g => groupKey(g) === key)) { select(""); page(0); }
    if (offset && data.total <= offset) page(0);
  }, [data, source, key, offset]);
  const locked = busy || !data || query.busy || !!query.error;
  async function act(action:string, id = "", enabled = false) {
    if (locked) return;
    lock(true); fail("");
    try { await change(action, { id, enabled }); refresh(); }
    catch (e) { fail((e as Error).message); }
    finally { lock(false); }
  }
  const groups = last?.groups ?? [];
  const count = groups.reduce((v,g) => v + g.count, 0);
  const scoped = !!(source || key || conflicts);
  const noMatch = count > 0 && (!!q.trim() || scoped);
  const dup = groups.reduce((v,g) => v + g.duplicates, 0);
  const disputed = groups.reduce((v,g) => v + g.conflicts, 0);
  return <div className="studio-scroll">
    {attach && <AddLinks refresh={() => { reset(); refresh(); }} close={() => show(false)}/>}
    <div className="studio-grid library-view">
      <section>
        <div className="studio-meta library-stats"><b>{count} {tr("条知识")}</b> · {groups.length} {tr("个主题 · 已合并")} {dup} {tr("处重复")}
          {!!disputed && <button className="btn btn-ghost btn-sm" aria-pressed={conflicts} onClick={() => { select(""); flag(!conflicts); page(0); }}>{conflicts ? tr("取消筛选") : disputed + " " + tr("条同名待核对")}</button>}
        </div>
        {source && <button className="btn btn-quiet btn-sm library-selected" onClick={reset}>{tr("已筛选 ·")} {last?.sources.find(s => s.id === source)?.link} ×</button>}
        <div className="library-find">
          <QueryField className="studio-find" input={query.input} label={tr("搜索全库")} placeholder={tr("搜索正文、标题或出处")}
            value={q} onChange={value => { search(value); page(0); }}/>
          <select aria-label={tr("选择主题")} value={key} onChange={e => { select(e.target.value); page(0); }}>
            <option value="">{tr("全部主题")}</option>{groups.map(g => <option value={groupKey(g)} key={groupKey(g)}>{groupName(g)} ({g.count})</option>)}
          </select>
        </div>
        {error && <p role="alert">{error}</p>}
        <QueryFeedback query={query} label={tr("知识库")}/>
        {data && !q && !conflicts && !offset && data.groups.map(g => g.reports?.length ? <details className="studio-card library-report" key={groupKey(g)} open={!!key}>
          <summary>{groupName(g)} {tr("· 已归纳")} {g.reports.filter(r => r.state === "done").length}/{g.reports.length}</summary>
          {g.reports.map((r,i) => <div key={r.id}>
            <small>{tr("第 {0} 批 ·", i + 1)} {({running:tr("整理中"),queued:tr("排队中"),failed:tr("整理失败"),done:tr("模型归纳，请核对原文")} as Record<string,string>)[r.state]} {r.task && <a href={"#/session?id=" + encodeURIComponent(r.task)}>{tr("查看会话")}</a>}</small>
            {r.state === "failed" && data?.auto && <button disabled={locked} className="btn btn-quiet btn-sm" onClick={() => act("retry",r.id)}>{tr("重试")}</button>}
            {r.result && <><div className="studio-body"><Md text={r.result} session={r.task}/></div><Contribute project={g.project} title={g.topic + " " + tr("· 归纳")} text={r.result} source={tr("归纳任务") + " " + r.task} onSaved={refresh}/></>}
          </div>)}
        </details> : null)}
        {data && !data.items.length && <div className="studio-empty"><BookOpen size={28}/>
          <h2>{noMatch ? tr("未找到匹配的知识") : pending ? tr("正在同步知识来源") : count ? tr("暂无可显示的知识") : tr("知识库暂无内容")}</h2>
          <p>{noMatch ? tr("换个关键词，或调整筛选条件。") : !pending && !count ? tr("添加知识来源，或在长期记忆中确认知识后再搜索。") : null}
            {pending && (noMatch ? tr("部分来源正在同步，结果会自动更新。") : tr("同步完成后会自动更新结果。"))}</p>
          {scoped && <button type="button" className="btn btn-ghost" onClick={() => { reset(); query.input.current?.focus(); }}>{tr("清除全部筛选")}</button>}
          {!count && !pending && <footer><button type="button" className="btn btn-ghost" onClick={() => show(true)}>{tr("添加知识来源")}</button></footer>}
        </div>}
        {data?.items.map(a => <article key={a.id} className="studio-card">
          <div className="studio-meta"><span>{a.state === "active" ? tr("已确认") : tr("外部资料")}</span>{a.project && <b>#{a.project}</b>}{a.kind}{a.conflict && <b>{tr("同名内容有差异")}</b>}</div>
          <h2>{a.title}</h2>
          <div className="studio-body library-text">{a.body}</div>
          {a.sources.map((c,i) => <small className="library-source" key={i}>{c.link ? <><Address link={c.link}/>{c.file && " · " + c.file}{c.title !== a.title && " · " + c.title}</> : c.title}</small>)}
          {a.state === "linked" && <footer><Contribute project={a.project} title={a.title} text={a.body} source={a.sources[0].link + " " + a.sources[0].file} onSaved={refresh}/></footer>}
        </article>)}
        {data && data.total > 25 && <div className="studio-row"><button className="btn btn-ghost" disabled={!offset} onClick={() => page(offset-25)}>{tr("上一页")}</button><small>{offset+1}–{offset+data.items.length} / {data.total}</small><button className="btn btn-ghost" disabled={offset+25 >= data.total} onClick={() => page(offset+25)}>{tr("下一页")}</button></div>}
      </section>
      <aside>
        <div className="studio-card">
          <h2><Link2 size={16}/>{tr("知识来源 ·")} {data?.sources.length ?? 0}</h2>
          <p>{tr("每 24 小时同步，失败后 1 小时重试。暂停会保留已同步的内容。")}</p>
          {data?.sources.map(s => <div className="library-origin" key={s.id}>
            <div className="studio-meta">{s.kind === "git" || s.kind === "codebase" ? <GitBranch size={15}/> : <FileText size={15}/>}<b>{s.project ? "#" + s.project : tr("全局")}</b>{s.kind === "codebase" ? "Codebase" : s.kind === "lark_dir" ? tr("飞书目录") : ""}
              <span>{s.disabled ? tr("已暂停") : syncing(s) ? s.pending ? s.pending + " " + tr("项待同步") : tr("正在同步") : s.problem ? tr("同步失败") : s.failed ? s.failed + " " + tr("项失败") : tr("已同步")}</span></div>
            <Address link={s.link}/>
            {(s.kind === "codebase" || s.kind === "lark_dir") && !!s.checked && <details>
              <summary>{s.members?.length ?? 0} {s.kind === "codebase" ? tr("个仓库") : tr("篇文档")} {tr("· 展开清单")}</summary>
              <div className="library-members">{s.members?.map(m => <div key={m.id}>
                <a target="_blank" rel="noreferrer" href={m.link}>{m.title || m.link}</a>
                <small>{m.problem || (!m.checked || !m.due ? tr("待同步") : m.parts + " " + tr("条 ·") + " " + stamp(m.checked))}</small>
              </div>)}</div>
            </details>}
            {!!s.parts && <button className="btn btn-quiet btn-sm" onClick={() => { reset(); filter(s.id); }}>{tr("查看此来源知识")}</button>}
            <small>{s.checked ? tr("上次尝试") + " " + stamp(s.checked) : tr("首次读取")}{s.revision && " · " + s.revision.slice(0,9)}{s.files ? " · " + s.files + " " + tr("份资料") : ""}{s.skipped ? " " + tr("· 跳过") + " " + s.skipped + " " + tr("份") : ""}</small>
            {!s.disabled && s.due > Date.now() && <small>{tr("下次同步")} {stamp(s.due)}</small>}
            {s.problem && <p role="alert">{s.problem}{s.parts ? tr("。保留上次成功版本。") : ""}</p>}
            <footer>
              <button disabled={locked || syncing(s)} className="btn btn-ghost btn-sm" onClick={() => act("sync",s.id)}>{s.disabled ? tr("恢复同步") : tr("立即同步")}</button>
              {!s.disabled && <button disabled={locked} className="btn btn-quiet btn-sm" onClick={() => act("pause",s.id)}>{tr("暂停")}</button>}
              <button disabled={locked} className="btn btn-quiet btn-sm" onClick={() => confirm(tr("移除此来源及其独有的资料？手动保存的知识和历史任务会保留。")) && act("remove",s.id)}>{tr("移除")}</button>
            </footer>
          </div>)}
        </div>
        <div className="studio-card">
          <h2>{tr("整理方式")}</h2>
          <p>{tr("默认在本机分段、归类、去重，标记同名差异。待审核与归档内容不参与整理。")}</p>
          <label className="studio-check"><input type="checkbox" checked={!!last?.auto} disabled={locked} onChange={e => act("auto","",e.target.checked)}/>{tr("自动归纳全库")}</label>
          <small>{tr("开启后按项目和主题分批发送全文给小刺的模型，生成有出处的笔记。每 24 小时最多 12 批，内容不变不重复调用。关闭后不再启动新任务，已发送内容无法撤回。")}</small>
        </div>
      </aside>
    </div>
  </div>;
}
