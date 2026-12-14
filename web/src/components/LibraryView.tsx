import { useEffect, useState } from "react";
import { BookOpen, FileText, GitBranch, Link2, Search } from "lucide-react";
import { postJSON, req } from "../api";
import { admin, Contribute, stamp, StudioDialog } from "./Knowledge";

type Source = { id:string; link:string; project:string; kind:string; checked:number; disabled:boolean; due:number; revision:string; problem:string; parts:number; files:number; skipped:number };
type Report = { id:string; state:string; task:string; result?:string };
type Group = { topic:string; project:string; count:number; duplicates:number; conflicts:number; reports?:Report[] };
type Ref = { title:string; link:string; file:string };
type Article = { id:string; title:string; project:string; kind:string; state:string; body:string; sources:Ref[]; conflict:boolean };
type Catalogue = { sources:Source[]; groups:Group[]; items:Article[]; total:number; auto:boolean };
const change = (action:string, value:object) => postJSON("/api/library/" + action, value, admin);
const groupName = (g:Group) => (g.project ? "#" + g.project : "全局") + " · " + g.topic;
const groupKey = (g:Group) => JSON.stringify([g.project, g.topic]);

function AddLinks({ close, refresh }: { close:()=>void; refresh:()=>void }) {
  const [links, set] = useState("");
  const [project, scope] = useState("");
  const [kind, type] = useState("auto");
  const [error, fail] = useState("");
  const [busy, lock] = useState(false);
  const list = [...new Set(links.split("\n").map(s => s.trim()).filter(Boolean))];
  return <StudioDialog title="挂链接" close={() => !busy && close()}>
    <form onSubmit={async e => {
      e.preventDefault();
      if (busy || !list.length) return;
      lock(true);
      const bad:string[] = [], errors = new Set<string>();
      for (const link of list) {
        try { await change("add", { link, project, kind }); }
        catch (e) { bad.push(link); errors.add((e as Error).message); }
      }
      refresh();
      if (!bad.length) { close(); return; }
      set(bad.join("\n")); lock(false);
      fail("已添加 " + (list.length - bad.length) + " 条，以下链接未添加。" + [...errors].join(" · "));
    }}>
      <label>知识来源 · 每行一个<textarea required autoFocus rows={5} placeholder={"https://github.com/owner/repo\nhttps://example.feishu.cn/wiki/…\nhttps://example.com/guide.md"} value={links} onChange={e => set(e.target.value)}/></label>
      <div className="studio-fields">
        <label>类型<select value={kind} onChange={e => type(e.target.value)}><option value="auto">自动识别</option><option value="git">Git 仓库</option><option value="doc">文档</option></select></label>
        <label>限定项目<input maxLength={60} placeholder="留空为全局" value={project} onChange={e => scope(e.target.value)}/></label>
      </div>
      <small>支持 HTTPS 网页、Markdown、TXT、DOCX、飞书文档与 Wiki 单页。Git 支持 HTTPS、git@ 和本机仓库绝对路径，读取已提交的文档、依赖清单和源码目录。</small>
      <small>请勿粘贴含密钥的地址。Git 单次最多读取 500 个文件、8 MB 文本。每 24 小时同步一次。小刺回答相关问题时可引用原文，限定项目需在提问时单独写出 #{project || "项目名"}。启用自动归纳后，正文会发送给小刺的模型。</small>
      {error && <div role="alert">{error}</div>}
      <footer><button disabled={busy} type="button" className="btn btn-quiet" onClick={close}>取消</button><button className="btn btn-primary" disabled={busy || !list.length}>{busy ? "添加中…" : "添加并同步"}</button></footer>
    </form>
  </StudioDialog>;
}

function Address({ link }: { link:string }) {
  return link.startsWith("https://") ? <a href={link} target="_blank" rel="noreferrer">{link}</a> : <span>{link}</span>;
}

export function LibraryView({ attach, show }: { attach:boolean; show:(v:boolean)=>void }) {
  const [data, set] = useState<Catalogue>();
  const [key, select] = useState("");
  const [q, search] = useState("");
  const [conflicts, flag] = useState(false);
  const [offset, page] = useState(0);
  const [error, fail] = useState("");
  const [rev, load] = useState(0);
  const [busy, lock] = useState(false);
  const refresh = () => load(n => n + 1);
  const reset = () => { select(""); search(""); page(0); flag(false); };
  useEffect(() => {
    let live = true;
    const [project, topic] = key ? JSON.parse(key) : ["",""];
    const params = new URLSearchParams({ project, topic, q, conflicts: conflicts ? "1" : "", offset: String(offset) });
    const timer = setTimeout(() => {
      req<Catalogue>("/api/library?" + params).then(v => {
        if (!live) return;
        if (key && !v.groups.some(g => groupKey(g) === key)) { select(""); page(0); }
        if (offset && v.total <= offset) page(0);
        set(v);
      }).catch(e => { if (live) fail(e.message); });
    }, q ? 220 : 0);
    return () => { live = false; clearTimeout(timer); };
  }, [key, q, offset, conflicts, rev]);
  const syncing = (s:Source) => !s.disabled && s.due <= Date.now();
  const pending = data?.sources.some(syncing);
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) refresh(); }, pending ? 2400 : data?.auto ? 12000 : 60000);
    return () => clearInterval(t);
  }, [pending, data?.auto]);
  async function act(action:string, id = "", enabled = false) {
    if (busy) return;
    lock(true); fail("");
    try { await change(action, { id, enabled }); refresh(); }
    catch (e) { fail((e as Error).message); }
    finally { lock(false); }
  }
  const groups = data?.groups ?? [];
  const count = groups.reduce((v,g) => v + g.count, 0);
  const dup = groups.reduce((v,g) => v + g.duplicates, 0);
  const disputed = groups.reduce((v,g) => v + g.conflicts, 0);
  return <div className="studio-scroll">
    {attach && <AddLinks refresh={() => { reset(); refresh(); }} close={() => show(false)}/>}
    <div className="studio-grid library-view">
      <section>
        <div className="studio-meta library-stats"><b>{count} 条知识</b> · {groups.length} 个主题 · 已合并 {dup} 处重复
          {!!disputed && <button className="btn btn-ghost btn-sm" aria-pressed={conflicts} onClick={() => { select(""); flag(!conflicts); page(0); }}>{conflicts ? "取消筛选" : disputed + " 条同名待核对"}</button>}
        </div>
        <div className="library-find">
          <label className="studio-find"><Search size={16}/><input aria-label="搜索全库" placeholder="搜索正文、标题或出处" value={q} onChange={e => { search(e.target.value); page(0); }}/></label>
          <select aria-label="选择主题" value={key} onChange={e => { select(e.target.value); page(0); }}>
            <option value="">全部主题</option>{groups.map(g => <option value={groupKey(g)} key={groupKey(g)}>{groupName(g)} ({g.count})</option>)}
          </select>
        </div>
        {error && <p role="alert">{error}</p>}
        {!q && !conflicts && !offset && groups.map(g => g.reports?.length ? <details className="studio-card library-report" key={groupKey(g)} open={!!key}>
          <summary>{groupName(g)} · 已归纳 {g.reports.filter(r => r.state === "done").length}/{g.reports.length}</summary>
          {g.reports.map((r,i) => <div key={r.id}>
            <small>第 {i+1} 批 · {({running:"整理中",queued:"排队中",failed:"整理失败",done:"模型归纳，请核对原文"} as Record<string,string>)[r.state]} {r.task && <a href={"#/todo?t=" + r.task}>查看任务</a>}</small>
            {r.state === "failed" && data?.auto && <button className="btn btn-quiet btn-sm" onClick={() => act("retry",r.id)}>重试</button>}
            {r.result && <><div className="studio-body">{r.result}</div><Contribute project={g.project} title={g.topic + " · 归纳"} text={r.result} source={"归纳任务 " + r.task} onSaved={refresh}/></>}
          </div>)}
        </details> : null)}
        {data && !data.items.length && <div className="studio-empty"><BookOpen size={28}/><h2>{count ? "未找到匹配的知识" : pending ? "正在同步知识来源" : "把仓库和文档放在一起"}</h2>
          <p>{count ? "试试其他关键词或主题。" : "小刺会按项目和主题整理已确认知识与链接正文，相同内容合并，保留各处来源。"}</p>
          {!pending && <footer><button className="btn btn-ghost" onClick={() => count ? reset() : show(true)}>{count ? "清除筛选" : "添加知识来源"}</button></footer>}
        </div>}
        {data?.items.map(a => <article key={a.id} className="studio-card">
          <div className="studio-meta"><span>{a.state === "active" ? "已确认" : "外部资料"}</span>{a.project && <b>#{a.project}</b>}{a.kind}{a.conflict && <b>同名内容有差异</b>}</div>
          <h2>{a.title}</h2>
          <div className="studio-body library-text">{a.body}</div>
          {a.sources.map((c,i) => <small className="library-source" key={i}>{c.link ? <><Address link={c.link}/>{c.file && " · " + c.file}{c.title !== a.title && " · " + c.title}</> : c.title}</small>)}
          {a.state === "linked" && <footer><Contribute project={a.project} title={a.title} text={a.body} source={a.sources[0].link + " " + a.sources[0].file} onSaved={refresh}/></footer>}
        </article>)}
        {data && data.total > 25 && <div className="studio-row"><button className="btn btn-ghost" disabled={!offset} onClick={() => page(offset-25)}>上一页</button><small>{offset+1}–{offset+data.items.length} / {data.total}</small><button className="btn btn-ghost" disabled={offset+25 >= data.total} onClick={() => page(offset+25)}>下一页</button></div>}
      </section>
      <aside>
        <div className="studio-card">
          <h2><Link2 size={16}/>知识来源 · {data?.sources.length ?? 0}</h2>
          <p>每 24 小时同步，失败后 1 小时重试。暂停会保留已同步的内容。</p>
          {data?.sources.map(s => <div className="library-origin" key={s.id}>
            <div className="studio-meta">{s.kind === "git" ? <GitBranch size={15}/> : <FileText size={15}/>}<b>{s.project ? "#" + s.project : "全局"}</b><span>{s.disabled ? "已暂停" : syncing(s) ? "等待同步" : s.problem ? "同步失败" : s.parts+" 条"}</span></div>
            <Address link={s.link}/>
            {!!s.parts && <button className="btn btn-quiet btn-sm" onClick={() => { reset(); search(s.link); }}>查看此来源的 {s.parts} 条知识</button>}
            <small>{s.checked ? "上次尝试 " + stamp(s.checked) : "首次读取"}{s.revision && " · " + s.revision.slice(0,9)}{s.files ? " · " + s.files + " 份资料" : ""}{s.skipped ? " · 跳过 " + s.skipped + " 份" : ""}</small>
            {!s.disabled && s.due > Date.now() && <small>下次同步 {stamp(s.due)}</small>}
            {s.problem && <p role="alert">{s.problem}{s.parts ? "。保留上次成功版本。" : ""}</p>}
            <footer>
              <button disabled={busy || syncing(s)} className="btn btn-ghost btn-sm" onClick={() => act("sync",s.id)}>{s.disabled ? "恢复同步" : "立即同步"}</button>
              {!s.disabled && <button disabled={busy} className="btn btn-quiet btn-sm" onClick={() => act("pause",s.id)}>暂停</button>}
              <button disabled={busy} className="btn btn-quiet btn-sm" onClick={() => confirm("移除此来源及其独有的资料？手动保存的知识和历史任务会保留。") && act("remove",s.id)}>移除</button>
            </footer>
          </div>)}
        </div>
        <div className="studio-card">
          <h2>整理方式</h2>
          <p>默认在本机分段、归类、去重，标记同名差异。待审核与归档内容不参与整理。</p>
          <label className="studio-check"><input type="checkbox" checked={!!data?.auto} disabled={!data || busy} onChange={e => act("auto","",e.target.checked)}/>自动归纳全库</label>
          <small>开启后按项目和主题分批发送全文给小刺的模型，生成有出处的笔记。每 24 小时最多 12 批，内容不变不重复调用。关闭后不再启动新任务，已发送内容无法撤回。</small>
        </div>
      </aside>
    </div>
  </div>;
}
