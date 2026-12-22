import {
  activeLibraryChips, isLinkDraftDirty, parseLinkLines, QueryFeedback, QueryField, useQueryRecovery,
  type LinkFailure,
} from "../packages/controls";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { BookOpen, FileText, GitBranch, Link2, X } from "lucide-react";
import { postJSON, req } from "../api";
import { admin, Contribute, knowledgeFilter, linkDrafts, stamp, StudioDialog } from "./Knowledge";

type Inventory = { members?: { title:string; link:string }[]; skipped:number };
type Source = { members?:Source[]; pending?:number; failed?:number; title?:string; id:string; link:string; project:string; kind:string; checked:number; disabled:boolean; due:number; revision:string; problem:string; parts:number; files:number; skipped:number };
type Report = { id:string; state:string; task:string; result?:string };
type Group = { topic:string; project:string; count:number; duplicates:number; conflicts:number; reports?:Report[] };
type Ref = { title:string; link:string; file:string };
type Article = { id:string; title:string; project:string; kind:string; state:string; body:string; sources:Ref[]; conflict:boolean };
type Catalogue = { sources:Source[]; groups:Group[]; items:Article[]; total:number; auto:boolean };
const change = (action:string, value:object) => postJSON("/api/library/" + action, value, admin);
const groupName = (g:Group) => (g.project ? "#" + g.project : "全局") + " · " + g.topic;
const groupKey = (g:Group) => JSON.stringify([g.project, g.topic]);

function AddLinks({ close, onAdded }: { close:()=>void; onAdded:(added:number)=>void }) {
  const draft = useSyncExternalStore(linkDrafts.subscribe, linkDrafts.snapshot);
  const { links, project, code, folder, failures, summary } = draft;
  const [preview, result] = useState<Inventory>();
  const [checking, check] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [busy, lock] = useState(false);
  const previewAbort = useRef<AbortController | null>(null);
  const submitting = useRef(false);
  const kind = code ? "codebase" : folder ? "lark_dir" : "lark";
  const list = parseLinkLines(links);
  const dirty = isLinkDraftDirty(draft);

  const abortPreview = () => {
    if (previewAbort.current) {
      previewAbort.current.abort();
      previewAbort.current = null;
    }
    check(false);
  };

  const clearPreview = () => {
    abortPreview();
    result(undefined);
    setPreviewError("");
  };

  useEffect(() => () => { previewAbort.current?.abort(); }, []);

  async function inspect() {
    if (busy || checking || !list.length) return;
    clearPreview();
    const controller = new AbortController();
    previewAbort.current = controller;
    check(true);
    try {
      const all: Inventory = { members: [], skipped: 0 };
      const failedPreview: string[] = [];
      for (const link of list) {
        if (controller.signal.aborted) return;
        try {
          const v = await req<Inventory>("/api/library/preview", {
            method: "POST",
            signal: controller.signal,
            headers: { "Content-Type": "application/json", ...admin },
            body: JSON.stringify({ link, kind }),
          });
          all.members!.push(...(v.members ?? []));
          all.skipped += v.skipped;
        } catch (e) {
          if (controller.signal.aborted) return;
          failedPreview.push(link + "（" + ((e as Error).message || "查询失败") + "）");
        }
      }
      if (controller.signal.aborted) return;
      all.members = Array.from(new Map(all.members!.map(m => [m.link, m])).values());
      if (all.members.length || !failedPreview.length) result(all);
      if (failedPreview.length) setPreviewError("以下链接未能预览：" + failedPreview.join("；"));
    } finally {
      if (previewAbort.current === controller) {
        previewAbort.current = null;
        check(false);
      }
    }
  }

  function dismiss() {
    if (busy) return;
    abortPreview();
    close();
  }

  function discard() {
    if (busy) return;
    clearPreview();
    linkDrafts.clear();
    close();
  }

  return <StudioDialog title="挂链接" close={dismiss}>
    <form onSubmit={async e => {
      e.preventDefault();
      if (submitting.current || busy || checking || !list.length) return;
      submitting.current = true;
      lock(true);
      setPreviewError("");
      const failed: LinkFailure[] = [];
      let added = 0;
      for (const link of list) {
        try {
          await change("add", { link, project, kind });
          added++;
        } catch (err) {
          failed.push({ link, reason: (err as Error).message || "添加失败" });
        }
      }
      if (added > 0) onAdded(added);
      const allDone = linkDrafts.applyBatchResult(added, failed);
      submitting.current = false;
      lock(false);
      if (allDone) {
        close();
        return;
      }
      result(undefined);
    }}>
      {dirty && <div className="draft-banner" role="status">
        <span>{failures.length ? "已保留未添加链接与失败原因，关闭不会丢失。" : "未提交的链接会暂存在本标签页。"}</span>
        <button type="button" className="btn btn-quiet btn-sm" disabled={busy} onClick={discard}>清空草稿</button>
      </div>}
      <div className="library-modes" role="group" aria-label="知识类型">
        <button type="button" aria-pressed={!code} disabled={busy} onClick={() => { clearPreview(); linkDrafts.update({ code: false, failures: [], summary: "" }); }}><FileText size={17}/>文档</button>
        <button type="button" aria-pressed={code} disabled={busy} onClick={() => { clearPreview(); linkDrafts.update({ code: true, failures: [], summary: "" }); }}><GitBranch size={17}/>代码</button>
      </div>
      {!code && <div className="library-range">
        <label className="studio-check"><input type="radio" name="scope" disabled={busy} checked={!folder} onChange={() => { clearPreview(); linkDrafts.update({ folder: false, failures: [], summary: "" }); }}/>当前文档</label>
        <label className="studio-check"><input type="radio" name="scope" disabled={busy} checked={folder} onChange={() => { clearPreview(); linkDrafts.update({ folder: true, failures: [], summary: "" }); }}/>当前目录</label>
      </div>}
      <label>{code ? "Codebase 仓库或前缀" : folder ? "飞书 Wiki 节点或云盘文件夹" : "飞书文档链接"} · 每行一个
        <textarea required autoFocus rows={3} disabled={busy} placeholder={code ? "team/*\nteam/service-*\nteam/one-repo" : folder ? "https://example.feishu.cn/wiki/…\nhttps://example.feishu.cn/drive/folder/…" : "https://example.feishu.cn/docx/…"} value={links}
          onChange={e => { clearPreview(); linkDrafts.update({ links: e.target.value, failures: [], summary: "" }); }}/>
      </label>
      <small>{code ? "使用 bytedcli。支持仓库链接或路径，末尾 * 匹配此前缀下所有可读仓库。同步根目录、说明文档、依赖清单和 docs、doc 下的文档。" : folder ? "使用 lark-cli 递归读取该 Wiki 节点及子节点，或云盘文件夹下的飞书新版文档。跳过快捷方式、表格等其他类型。" : "使用 lark-cli 仅读取链接指向的飞书新版文档或 Wiki 单页。"}</small>
      {checking && <div className="query-wait" role="status">
        <span>正在预览匹配范围（目录或仓库前缀可能较慢）…</span>
      </div>}
      {preview && <div className="library-preview" role="status">
        <b>匹配 {preview.members?.length ?? 0} {code ? "个仓库" : "篇文档"}{preview.skipped > 0 && " · 已跳过 " + preview.skipped + " 项"}</b>
        {preview.members?.map(m => <div key={m.link}>{m.title || m.link}</div>)}
      </div>}
      <label>限定项目<input maxLength={60} disabled={busy} placeholder="留空为全局" value={project} onChange={e => linkDrafts.update({ project: e.target.value })}/></label>
      <small>每 24 小时重新检查范围并同步。小刺会在相关对话中引用正文{project && "，提问时单独写出 #" + project}。启用自动归纳后会将正文发送给模型。</small>
      {previewError && <div role="alert">{previewError}</div>}
      {summary && <div className="library-failures" role="alert">
        <strong>{summary}</strong>
        {!!failures.length && <ul>{failures.map(f => <li key={f.link}><span>{f.link}</span><small>{f.reason}</small></li>)}</ul>}
      </div>}
      <footer><button disabled={busy} type="button" className="btn btn-quiet" onClick={dismiss}>{dirty ? "暂存关闭" : "取消"}</button>
        {(folder || code) && (checking
          ? <button type="button" className="btn btn-ghost" onClick={abortPreview}>中止预览</button>
          : <button type="button" disabled={busy || !list.length} className="btn btn-ghost" onClick={() => void inspect()}>预览范围</button>)}
        <button className="btn btn-primary" disabled={busy || checking || !list.length}>{busy ? "添加中…" : "添加并同步"}</button></footer>
    </form>
  </StudioDialog>;
}

function Address({ link }: { link:string }) {
  return link.startsWith("https://") ? <a href={link} target="_blank" rel="noreferrer">{link}</a> : <span>{link}</span>;
}

const readLibrary = (url: string, signal: AbortSignal) => req<Catalogue>(url, { signal });
const syncing = (s:Source) => !s.disabled && (s.due <= Date.now() || !!s.pending);

export function LibraryView({ attach, show }: { attach:boolean; show:(v:boolean)=>void }) {
  const filterState = useSyncExternalStore(knowledgeFilter.subscribe, knowledgeFilter.snapshot);
  const { source, topicKey: key, q, conflicts, offset } = filterState;
  const [error, fail] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, lock] = useState(false);
  const [project, topic] = key ? JSON.parse(key) : ["",""];
  const params = new URLSearchParams({ source, project, topic, q, conflicts: conflicts ? "1" : "", offset: String(offset) });
  const query = useQueryRecovery("/api/library?" + params, readLibrary, q ? 220 : 0,
    v => v.sources.some(syncing) ? 2400 : v.auto ? 12000 : 60000);
  const { data, refresh, last } = query;
  const pending = last?.sources.some(syncing);
  useEffect(() => {
    if (!data) return;
    knowledgeFilter.reconcile(
      data.sources.map(s => s.id),
      data.groups.map(groupKey),
      data.total,
    );
  }, [data]);
  const locked = busy || !data || query.busy || !!query.error;
  async function act(action:string, id = "", enabled = false) {
    if (locked) return;
    lock(true); fail(""); setNotice("");
    try { await change(action, { id, enabled }); refresh(); }
    catch (e) { fail((e as Error).message); }
    finally { lock(false); }
  }
  const groups = (data ?? last)?.groups ?? [];
  const allSources = (data ?? last)?.sources ?? [];
  const count = groups.reduce((v,g) => v + g.count, 0);
  const scoped = !!(source || key || conflicts || offset > 0);
  const noMatch = count > 0 && (!!q.trim() || scoped);
  const dup = groups.reduce((v,g) => v + g.duplicates, 0);
  const disputed = groups.reduce((v,g) => v + g.conflicts, 0);
  const activeSource = allSources.find(s => s.id === source);
  const activeGroup = groups.find(g => groupKey(g) === key);
  const chips = activeLibraryChips(filterState, {
    sourceLabel: activeSource?.title || activeSource?.link,
    topicLabel: activeGroup ? groupName(activeGroup) : undefined,
  });

  function removeChip(id: "source" | "topic" | "conflicts" | "page") {
    if (id === "source") knowledgeFilter.clearSource();
    else if (id === "topic") knowledgeFilter.clearTopic();
    else if (id === "conflicts") knowledgeFilter.setConflicts(false);
    else knowledgeFilter.firstPage();
  }

  return <div className="studio-scroll">
    {attach && <AddLinks
      onAdded={added => {
        setNotice(`已添加 ${added} 条知识来源，开始同步`);
        refresh();
      }}
      close={() => show(false)}
    />}
    <div className="studio-grid library-view">
      <section>
        <div className="studio-meta library-stats"><b>{count} 条知识</b> · {groups.length} 个主题 · 已合并 {dup} 处重复
          {!!disputed && <button type="button" className="btn btn-ghost btn-sm" aria-pressed={conflicts} onClick={() => knowledgeFilter.toggleConflicts()}>{conflicts ? "取消同名筛选" : disputed + " 条同名待核对"}</button>}
        </div>
        <div className="library-find">
          <QueryField className="studio-find" input={query.input} label="搜索全库" placeholder="搜索正文、标题或出处"
            value={q} onChange={value => knowledgeFilter.setQuery(value)}/>
          <select aria-label="选择主题" value={key} onChange={e => knowledgeFilter.setTopic(e.target.value)}>
            <option value="">全部主题</option>{groups.map(g => <option value={groupKey(g)} key={groupKey(g)}>{groupName(g)} ({g.count})</option>)}
          </select>
        </div>
        {!!chips.length && <div className="filter-chips" role="group" aria-label="当前已选筛选条件">
          {chips.map(chip => <button type="button" key={chip.id} className="btn btn-quiet btn-sm library-selected"
            aria-label={chip.actionLabel} onClick={() => removeChip(chip.id)}>
            <span>{chip.label}</span>
            {chip.id === "page" ? <small>回到第 1 页</small> : <X size={13} aria-hidden="true"/>}
          </button>)}
          {chips.length > 1 && <button type="button" className="btn btn-quiet btn-sm" onClick={() => knowledgeFilter.clearLibraryFilters()}>清除条件</button>}
        </div>}
        {notice && <div className="library-notice" role="status">
          <span>{notice}</span>
          {(scoped || !!q.trim()) && <button type="button" className="btn btn-quiet btn-sm" onClick={() => { knowledgeFilter.clearAll(); setNotice(""); query.input.current?.focus(); }}>查看全部来源</button>}
        </div>}
        {error && <p role="alert">{error}</p>}
        <QueryFeedback query={query} label="知识库"/>
        {data && !q && !conflicts && !offset && data.groups.map(g => g.reports?.length ? <details className="studio-card library-report" key={groupKey(g)} open={!!key}>
          <summary>{groupName(g)} · 已归纳 {g.reports.filter(r => r.state === "done").length}/{g.reports.length}</summary>
          {g.reports.map((r,i) => <div key={r.id}>
            <small>第 {i+1} 批 · {({running:"整理中",queued:"排队中",failed:"整理失败",done:"模型归纳，请核对原文"} as Record<string,string>)[r.state]} {r.task && <a href={"#/session?id=" + encodeURIComponent(r.task)}>查看会话</a>}</small>
            {r.state === "failed" && data?.auto && <button type="button" disabled={locked} className="btn btn-quiet btn-sm" onClick={() => act("retry",r.id)}>重试</button>}
            {r.result && <><div className="studio-body">{r.result}</div><Contribute project={g.project} title={g.topic + " · 归纳"} text={r.result} source={"归纳任务 " + r.task} onSaved={refresh}/></>}
          </div>)}
        </details> : null)}
        {data && !data.items.length && <div className="studio-empty"><BookOpen size={28}/>
          <h2>{noMatch ? "未找到匹配的知识" : pending ? "正在同步知识来源" : count ? "暂无可显示的知识" : "知识库暂无内容"}</h2>
          <p>{noMatch ? (q.trim() ? `当前关键词「${q.trim()}」${scoped ? "与已选筛选" : ""}下没有匹配结果。` : "换个关键词，或调整筛选条件。") : !pending && !count ? "添加知识来源，或在长期记忆中确认知识后再搜索。" : null}
            {pending && (noMatch ? "部分来源正在同步，结果会自动更新。" : "同步完成后会自动更新结果。")}</p>
          {(scoped || !!q.trim()) && <button type="button" className="btn btn-ghost" onClick={() => { knowledgeFilter.clearAll(); query.input.current?.focus(); }}>清除全部筛选</button>}
          {!count && !pending && <footer><button type="button" className="btn btn-ghost" onClick={() => show(true)}>添加知识来源</button></footer>}
        </div>}
        {data?.items.map(a => <article key={a.id} className="studio-card">
          <div className="studio-meta"><span>{a.state === "active" ? "已确认" : "外部资料"}</span>{a.project && <b>#{a.project}</b>}{a.kind}{a.conflict && <b>同名内容有差异</b>}</div>
          <h2>{a.title}</h2>
          <div className="studio-body library-text">{a.body}</div>
          {a.sources.map((c,i) => <small className="library-source" key={i}>{c.link ? <><Address link={c.link}/>{c.file && " · " + c.file}{c.title !== a.title && " · " + c.title}</> : c.title}</small>)}
          {a.state === "linked" && <footer><Contribute project={a.project} title={a.title} text={a.body} source={a.sources[0].link + " " + a.sources[0].file} onSaved={refresh}/></footer>}
        </article>)}
        {data && data.total > 25 && <div className="studio-row"><button type="button" className="btn btn-ghost" disabled={!offset} onClick={() => knowledgeFilter.setOffset(offset-25)}>上一页</button><small>{offset+1}–{offset+data.items.length} / {data.total}</small><button type="button" className="btn btn-ghost" disabled={offset+25 >= data.total} onClick={() => knowledgeFilter.setOffset(offset+25)}>下一页</button></div>}
      </section>
      <aside>
        <div className="studio-card">
          <h2><Link2 size={16}/>知识来源 · {data?.sources.length ?? 0}</h2>
          <p>每 24 小时同步，失败后 1 小时重试。暂停会保留已同步的内容。</p>
          {data?.sources.map(s => <div className="library-origin" key={s.id}>
            <div className="studio-meta">{s.kind === "git" || s.kind === "codebase" ? <GitBranch size={15}/> : <FileText size={15}/>}<b>{s.project ? "#" + s.project : "全局"}</b>{s.kind === "codebase" ? "Codebase" : s.kind === "lark_dir" ? "飞书目录" : ""}
              <span>{s.disabled ? "已暂停" : syncing(s) ? s.pending ? s.pending + " 项待同步" : "正在同步" : s.problem ? "同步失败" : s.failed ? s.failed + " 项失败" : "已同步"}</span></div>
            <Address link={s.link}/>
            {(s.kind === "codebase" || s.kind === "lark_dir") && !!s.checked && <details>
              <summary>{s.members?.length ?? 0} {s.kind === "codebase" ? "个仓库" : "篇文档"} · 展开清单</summary>
              <div className="library-members">{s.members?.map(m => <div key={m.id}>
                <a target="_blank" rel="noreferrer" href={m.link}>{m.title || m.link}</a>
                <small>{m.problem || (!m.checked || !m.due ? "待同步" : m.parts + " 条 · " + stamp(m.checked))}</small>
              </div>)}</div>
            </details>}
            {!!s.parts && <button type="button" className="btn btn-quiet btn-sm" aria-pressed={source === s.id}
              onClick={() => { knowledgeFilter.setSource(s.id); query.input.current?.focus(); }}>
              {source === s.id ? "当前已筛选此来源" : "查看此来源知识"}
            </button>}
            <small>{s.checked ? "上次尝试 " + stamp(s.checked) : "首次读取"}{s.revision && " · " + s.revision.slice(0,9)}{s.files ? " · " + s.files + " 份资料" : ""}{s.skipped ? " · 跳过 " + s.skipped + " 份" : ""}</small>
            {!s.disabled && s.due > Date.now() && <small>下次同步 {stamp(s.due)}</small>}
            {s.problem && <p role="alert">{s.problem}{s.parts ? "。保留上次成功版本。" : ""}</p>}
            <footer>
              <button type="button" disabled={locked || syncing(s)} className="btn btn-ghost btn-sm" onClick={() => act("sync",s.id)}>{s.disabled ? "恢复同步" : "立即同步"}</button>
              {!s.disabled && <button type="button" disabled={locked} className="btn btn-quiet btn-sm" onClick={() => act("pause",s.id)}>暂停</button>}
              <button type="button" disabled={locked} className="btn btn-quiet btn-sm" onClick={() => confirm("移除此来源及其独有的资料？手动保存的知识和历史任务会保留。") && act("remove",s.id)}>移除</button>
            </footer>
          </div>)}
        </div>
        <div className="studio-card">
          <h2>整理方式</h2>
          <p>默认在本机分段、归类、去重，标记同名差异。待审核与归档内容不参与整理。</p>
          <label className="studio-check"><input type="checkbox" checked={!!last?.auto} disabled={locked} onChange={e => act("auto","",e.target.checked)}/>自动归纳全库</label>
          <small>开启后按项目和主题分批发送全文给小刺的模型，生成有出处的笔记。每 24 小时最多 12 批，内容不变不重复调用。关闭后不再启动新任务，已发送内容无法撤回。</small>
        </div>
      </aside>
    </div>
  </div>;
}
