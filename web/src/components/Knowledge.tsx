import {
  createKnowledgeDrafts, createKnowledgeFilterStore, createLinkDraftStore, findKnowledgeMatches, isConflictSaveError,
  isKnowledgeDraftDirty, isUncertainSaveError, knowledgeDraftKey, QueryFeedback, QueryField, useQueryRecovery,
  type KnowledgeDraftFields, type KnowledgeDraftRecord,
} from "../packages/controls";
import { BookOpen, BookmarkPlus, Clock3, Link2, Plus, X } from "lucide-react";
import { createPortal } from "react-dom";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { postJSON, req } from "../api";
import { Md } from "../lib/md";
import { Hedgehog } from "../hedgehog/Hedgehog";
import { LibraryView } from "./LibraryView";
import "./studio.css";

type Entry = { id?: string; kind: string; title: string; body: string; source: string; project: string; state: string; updated?: number };
type Review = { day: string; at: number; added: number; pending: number };
type Library = { items: Entry[]; last: Review; handoff: boolean; auto?: boolean; digest?: { state: string; id: string; added: number } };
const kinds = ["知识", "偏好", "经验", "目标", "技能"];
const states = { active: "已确认", library: "知识库", pending: "待审核", archive: "已归档" };
export const admin = { "X-Lifeagent-Admin": "1" };
const save = (k: Entry) => postJSON<Entry>("/api/knowledge/save", k, admin);
export const stamp = (v: number) => new Date(v).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
export const knowledgeFilter = createKnowledgeFilterStore();
export const knowledgeDrafts = createKnowledgeDrafts();
export const linkDrafts = createLinkDraftStore();

export function StudioDialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const el = ref.current!; el.showModal(); return () => el.close(); }, []);
  return createPortal(<dialog ref={ref} aria-label={title} className="modal studio-dialog"
    onKeyDown={e => e.stopPropagation()}
    onClick={e => e.stopPropagation()}
    onCancel={e => { e.preventDefault(); close(); }}>
    <div className="studio-row"><h2>{title}</h2><button type="button" className="icon-btn" aria-label="关闭" onClick={close}><X size={18}/></button></div>
    {children}
  </dialog>, document.body);
}

function Editor({ entry, close }: { entry: Entry; close: (changed?: boolean) => void }) {
  const draftKey = knowledgeDraftKey(entry);
  const [{ record: initRec, restored }] = useState<{ record: KnowledgeDraftRecord; restored: boolean }>(() => {
    const initial: KnowledgeDraftFields = {
      title: entry.title, kind: entry.kind, project: entry.project, body: entry.body, source: entry.source,
    };
    return knowledgeDrafts.open(draftKey, initial, { id: entry.id, updated: entry.updated });
  });
  const record = useSyncExternalStore(knowledgeDrafts.subscribe, () => knowledgeDrafts.get(draftKey)) ?? initRec;
  const k = record.draft;
  const [busy, lock] = useState(false);
  const [checking, setChecking] = useState(false);
  const submitting = useRef(false);
  const verifyBtn = useRef<HTMLButtonElement>(null);
  const dirty = isKnowledgeDraftDirty(k, record.base);
  const uncertain = record.status === "uncertain";
  const conflict = record.status === "conflict";
  const invalid = k.body.length > 8000 || !k.body.trim() || !k.title.trim();

  const update = (a: Partial<KnowledgeDraftFields>) => {
    if (busy || checking || uncertain) return;
    knowledgeDrafts.edit(draftKey, a);
  };

  function dismiss() {
    if (busy || checking) return;
    knowledgeDrafts.dismiss(draftKey);
    close(false);
  }

  function discard() {
    if (busy || checking) return;
    knowledgeDrafts.discard(draftKey);
    close(false);
  }

  async function verifyLanded() {
    if (checking || busy) return;
    setChecking(true);
    try {
      const q = k.title.trim() || k.body.trim().slice(0, 24);
      const res = await req<Library>("/api/knowledge?" + new URLSearchParams({ state: "active", q }));
      const matches = findKnowledgeMatches(k, res.items ?? []);
      knowledgeDrafts.recordCandidates(draftKey, matches);
    } catch (e) {
      knowledgeDrafts.recordCandidates(draftKey, [], "核对失败：" + ((e as Error).message || "请检查连接"));
    } finally {
      setChecking(false);
      queueMicrotask(() => verifyBtn.current?.focus());
    }
  }

  async function loadLatestForConflict() {
    if (checking || busy || !record.entryId) return;
    setChecking(true);
    try {
      const statesToTry = entry.state === "active" ? ["active", "archive"] : [entry.state, "active", "archive"];
      let found: Entry | undefined;
      for (const st of statesToTry) {
        const res = await req<Library>("/api/knowledge?" + new URLSearchParams({ state: st, q: "" }));
        found = (res.items ?? []).find(item => item.id === record.entryId);
        if (found) break;
      }
      if (!found || !found.id || !found.updated) {
        knowledgeDrafts.recordCandidates(draftKey, [], "未找到该条目的最新版本，可能已被删除；请先复制正文备份或另存为新知识。");
        return;
      }
      knowledgeDrafts.recordLatest(draftKey, {
        id: found.id, title: found.title, kind: found.kind, project: found.project,
        body: found.body, source: found.source, updated: found.updated,
      });
    } catch (e) {
      knowledgeDrafts.recordCandidates(draftKey, [], "拉取最新版本失败：" + ((e as Error).message || "请检查连接"));
    } finally {
      setChecking(false);
    }
  }

  async function performSave() {
    if (submitting.current || busy || checking || invalid) return;
    submitting.current = true;
    lock(true);
    const startedAt = Date.now();
    try {
      await save({
        ...entry,
        ...k,
        id: record.entryId,
        updated: record.entryUpdated,
        state: "active",
      });
      knowledgeDrafts.clear(draftKey);
      close(true);
    } catch (e) {
      const msg = (e as Error).message || "保存失败";
      if (!record.entryId && isUncertainSaveError(e)) {
        knowledgeDrafts.markUncertain(draftKey, msg, startedAt);
        queueMicrotask(() => verifyBtn.current?.focus());
      } else if (record.entryId && isConflictSaveError(e)) {
        knowledgeDrafts.markConflict(draftKey, msg);
      } else {
        knowledgeDrafts.markDefiniteError(draftKey, msg);
      }
      lock(false);
    } finally {
      submitting.current = false;
    }
  }

  return <StudioDialog title={entry.id ? entry.state === "pending" ? "审核记忆" : "编辑知识" : "贡献知识"} close={dismiss}>
    <form onSubmit={e => {
      e.preventDefault();
      if (uncertain) {
        void verifyLanded();
        return;
      }
      if (conflict) return;
      void performSave();
    }}>
      {(restored || dirty || uncertain || conflict) && <div className="draft-banner" role="status">
        <span>{restored ? "已恢复未保存草稿，直接关闭会继续暂存在本标签页。" : "有未保存修改，关闭会暂存在本标签页。"}</span>
        <button type="button" className="btn btn-quiet btn-sm" disabled={busy || checking} onClick={discard}>放弃修改</button>
      </div>}
      <label>标题<input autoFocus required readOnly={busy || uncertain} maxLength={100} placeholder="例如，超时重试排查顺序" value={k.title} onChange={e => update({ title: e.target.value })}/></label>
      <div className="studio-fields">
        <label>分类<select disabled={busy || uncertain} value={k.kind} onChange={e => update({ kind: e.target.value })}>{kinds.map(v => <option key={v}>{v}</option>)}</select></label>
        <label>限定项目<input maxLength={60} readOnly={busy || uncertain} value={k.project} placeholder="留空可供小刺全局使用" onChange={e => update({ project: e.target.value })}/></label>
      </div>
      <label>内容 · Markdown<textarea required readOnly={busy || uncertain} rows={7} placeholder="记下事实、偏好、经验或长期目标。请勿保存密钥。" maxLength={8000} value={k.body} onChange={e => update({ body: e.target.value })}/></label>
      {k.body.length > 8000 && <small>请将正文精简到 8000 字以内。</small>}
      <label>来源<input readOnly={busy || uncertain} value={k.source} maxLength={300} placeholder="手动贡献，可填写文档地址或出处" onChange={e => update({ source: e.target.value })}/></label>
      <small>{k.project ? "与小刺聊天时单独输入 #" + k.project + " 来引用该项目知识。" : "确认后，小刺可在后续对话中引用这些内容。请先核对引用的消息。"} 已发给模型的内容无法撤回。</small>

      {uncertain && <div className="recovery-panel" role="region" aria-label="保存回执未确认">
        <p role="alert">未收到保存回执（{record.error}），首次写入可能已在服务端落盘。草稿已锁定保留，请先核对后再决定是否重存。</p>
        {record.checkError && <p role="alert">{record.checkError}</p>}
        {record.checked && (record.candidates.length > 0 ? <div className="recovery-candidates">
          <strong>在最近已确认知识中找到 {record.candidates.length} 条相近记录（请人工核对，不会自动清稿）：</strong>
          <ul>{record.candidates.slice(0, 5).map(c => <li key={c.id}>
            <span><b>{c.title}</b>{c.exact ? " · 内容一致" : " · 标题或正文相近"}{c.project ? ` · #${c.project}` : ""}</span>
            {c.updated && <small>{stamp(c.updated)}</small>}
          </li>)}</ul>
        </div> : <p role="status">最近 150 条已确认知识中暂未查到相近记录。慢网下首次写入可能仍在落盘，建议稍后再次核对。</p>)}
        <div className="recovery-actions">
          <button ref={verifyBtn} type="button" className="btn btn-primary" disabled={busy || checking} onClick={() => void verifyLanded()}>
            {checking ? "核对中…" : record.checked ? "再次核对" : "核对是否已入库"}
          </button>
          <button type="button" className="btn btn-ghost" disabled={busy || checking} onClick={() => { knowledgeDrafts.clear(draftKey); close(true); }}>
            确认已入库并关闭
          </button>
        </div>
        <label className="studio-check">
          <input type="checkbox" disabled={busy || checking} checked={record.confirmDuplicate}
            onChange={e => knowledgeDrafts.setConfirmDuplicate(draftKey, e.target.checked)}/>
          我已核对并确认未入库，接受重存可能产生重复条目
        </label>
        <div className="recovery-actions">
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy || checking || !record.confirmDuplicate}
            onClick={() => void performSave()}>
            {busy ? "保存中…" : "确认未入库，仍重新保存"}
          </button>
          <button type="button" className="btn btn-quiet btn-sm" disabled={busy || checking}
            onClick={() => knowledgeDrafts.resumeEditing(draftKey)}>
            返回继续编辑
          </button>
        </div>
      </div>}

      {conflict && <div className="recovery-panel" role="region" aria-label="记录版本冲突恢复">
        <p role="alert">{record.error}。当前编辑草稿已保留，不会丢失。</p>
        {record.checkError && <p role="alert">{record.checkError}</p>}
        {record.latest ? <div className="recovery-candidates">
          <strong>服务端最新版本（{stamp(record.latest.updated)}）：{record.latest.title}</strong>
          <small>{record.latest.body.slice(0, 160)}{record.latest.body.length > 160 ? "…" : ""}</small>
          <div className="recovery-actions">
            <button type="button" className="btn btn-primary btn-sm" disabled={busy || checking}
              onClick={() => knowledgeDrafts.adoptLatestBaseline(draftKey)}>保留我的修改并更新基线</button>
            <button type="button" className="btn btn-quiet btn-sm" disabled={busy || checking}
              onClick={() => knowledgeDrafts.adoptLatestContent(draftKey)}>采用服务端最新版</button>
          </div>
        </div> : <div className="recovery-actions">
          <button type="button" className="btn btn-ghost" disabled={busy || checking}
            onClick={() => void loadLatestForConflict()}>{checking ? "拉取中…" : "拉取最新版本核对"}</button>
        </div>}
      </div>}

      {!uncertain && !conflict && record.error && <p role="alert">{record.error}</p>}
      <footer>
        <button type="button" className="btn btn-quiet" onClick={dismiss} disabled={busy || checking}>{dirty || uncertain || conflict ? "暂存关闭" : "取消"}</button>
        {!uncertain && !conflict && <button className="btn btn-primary" disabled={busy || invalid}>{busy ? "保存中…" : "确认保存"}</button>}
      </footer>
    </form>
  </StudioDialog>;
}

export function Contribute({ text = "", source = "", compact = false, project = "", title, onSaved }: { project?: string; title?: string; text?: string; source?: string; compact?: boolean; onSaved?: () => void }) {
  const [open, set] = useState(false);
  const [saved, mark] = useState(false);
  const defaultTitle = title || text.trim().split("\n")[0].slice(0, 36);
  const trimmedSource = source.slice(0, 300);
  const draftKey = knowledgeDraftKey({ source: trimmedSource, title: defaultTitle });
  const hasDraft = useSyncExternalStore(knowledgeDrafts.subscribe, () => knowledgeDrafts.has(draftKey));
  useEffect(() => { if (saved) { const timer = setTimeout(() => mark(false), 2500); return () => clearTimeout(timer); } }, [saved]);
  const label = saved ? "已保存" : hasDraft ? "继续编辑知识草稿" : "贡献知识";
  return <>
    <button type="button" className={(compact ? "icon-btn im-reply" : text ? "btn btn-quiet btn-sm" : "btn btn-primary") + (hasDraft ? " has-draft" : "")}
      aria-label={label} title={label} onClick={() => set(true)}>
      {saved ? "已保存" : hasDraft ? (compact ? <BookmarkPlus size={15}/> : <><BookmarkPlus size={15}/>继续编辑草稿</>) : text ? <><BookmarkPlus size={15}/>{!compact && "存为知识"}</> : <><Plus size={15}/>贡献知识</>}
    </button>
    {open && <Editor entry={{ title: defaultTitle, kind: "知识", project, body: text, source: trimmedSource, state: "active" }} close={ok => { set(false); if (ok) { mark(true); onSaved?.(); } }}/>}
  </>;
}

const readMemory = (url: string, signal: AbortSignal) => req<Library>(url, { signal });

export function MemoryPage() {
  const [state, select] = useState(location.hash.includes("tab=library") ? "library" : "active");
  const [reviewing, setReviewing] = useState(false);
  const [attach, show] = useState(false);
  const filterState = useSyncExternalStore(knowledgeFilter.subscribe, knowledgeFilter.snapshot);
  const q = filterState.q;
  const search = (value: string) => knowledgeFilter.setQuery(value);
  const hasLinkDraft = useSyncExternalStore(linkDrafts.subscribe, linkDrafts.hasDraft);
  useSyncExternalStore(knowledgeDrafts.subscribe, knowledgeDrafts.version);
  const [edit, open] = useState<Entry>();
  const [error, fail] = useState("");
  const [msg, say] = useState("");
  const query = useQueryRecovery(state === "library" ? null : "/api/knowledge?" + new URLSearchParams({ state, q }),
    readMemory, q ? 180 : 0, v => v.digest?.state === "running" ? 6000 : 0);
  const { data, refresh } = query;
  async function act(action: string, value: Partial<Entry>) {
    try {
      const result = await postJSON<Review>("/api/knowledge/" + action, value, admin);
      if (action === "review" || action === "distill") setReviewing(false);
      if (action === "review") { select("pending"); search(""); say("复盘完成，新增 " + result.added + " 条建议"); }
      else if (action === "distill") { say("已启动独立复盘任务"); select("pending"); search(""); }
      else say("已更新");
      refresh();
    } catch (e) { fail((e as Error).message); }
  }
  return <div className="page studio memory-page">
    <header className="page-head">
      <div className="page-title-row"><h1>长期记忆</h1><div className="studio-meta">
        {state !== "library" && <button type="button" className="btn btn-quiet" onClick={() => { say(""); setReviewing(true); }}><Clock3 size={16}/>复盘</button>}
        <button type="button" className={"btn btn-ghost" + (hasLinkDraft ? " has-draft" : "")} onClick={() => { select("library"); show(true); }}>
          <Link2 size={16}/>{hasLinkDraft ? "挂链接（草稿）" : "挂链接"}
        </button>
        <Contribute onSaved={() => {
          const sameKey = state === "active" && !q;
          select("active");
          search("");
          say("已保存到已确认记忆");
          if (sameKey) refresh();
        }}/>
      </div></div>
      <div className="tabs">{Object.entries(states).map(([s, label]) => <button type="button" key={s} className={"tab" + (state === s ? " is-active" : "")} onClick={() => { select(s); show(false); fail(""); say(""); }}>{label}</button>)}</div>
    </header>
    {state === "library" ? <LibraryView attach={attach} show={show}/> : <div className="studio-scroll"><div className="memory-list">
      <section>
        <QueryField className="studio-find" input={query.input} label="搜索知识" placeholder="搜索标题、内容或项目" value={q} onChange={search}/>
        {error && <p role="alert">{error}</p>}{msg && <p role="status">{msg}</p>}
        <QueryFeedback query={query} label="知识"/>
        {data && !data.items.length && <div className="studio-empty">{state === "active" && !q ? <Hedgehog size={72} mood="thinking"/> : <BookOpen size={28}/>}<h2>{q ? "没有匹配的知识" : state === "active" ? "让小刺记住第一件事" : state === "pending" ? "没有待审核的建议" : "暂无归档"}</h2>
          <p>{q ? "换个关键词，或切换分类查看。" : state === "active" ? "写下偏好、项目决策或排查经验，也可以挂上飞书文档或 Codebase 仓库链接。" : state === "pending" ? "复盘建议经你确认后，才会进入小刺的记忆。" : "归档内容不会再自动引用。"}</p>
          {q && <button type="button" className="btn btn-ghost" onClick={() => { search(""); query.input.current?.focus(); }}>清空关键词</button>}
          {state === "active" && !q && <button type="button" className="btn btn-ghost" onClick={() => open({ title: "", kind: "偏好", project: "", body: "", source: "", state: "active" })}>写下我的偏好</button>}
        </div>}
        {data?.items.map(k => {
          const cardHasDraft = k.id ? knowledgeDrafts.has(knowledgeDraftKey({ id: k.id })) : false;
          return <article className="studio-card" key={k.id}>
            <div className="studio-meta"><span>{k.kind}</span>{k.project && <b>#{k.project}</b>}<small>{stamp(k.updated!)}</small></div>
            <h2>{k.title}</h2>
            <div className="studio-body"><Md text={k.body}/></div>
            <small>来源 · {k.source}</small>
            <footer><button type="button" className={"btn btn-ghost btn-sm" + (cardHasDraft ? " has-draft" : "")} onClick={() => open(k)}>
              {cardHasDraft ? "继续编辑草稿" : k.state === "pending" ? "审核并保存" : k.state === "archive" ? "编辑并恢复" : "编辑"}
            </button>
            {k.state === "active" && <button type="button" className="btn btn-quiet btn-sm" onClick={() => act("save", { ...k, state: "archive" })}>归档</button>}
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => confirm("删除「" + k.title + "」？此操作无法撤销。") && act("delete", k)}>{k.state === "pending" ? "忽略" : "删除"}</button></footer>
          </article>;
        })}
        {data?.items.length === 150 && <small>仅显示最近 150 条，请搜索更早内容。</small>}
      </section>
    </div></div>}
    {reviewing && <StudioDialog title="复盘与设置" close={() => setReviewing(false)}>
      <div className="studio review-panel">
        {error && <p role="alert">{error}</p>}{msg && <p role="status">{msg}</p>}
        <aside><div className="studio-card">
          <h2><Clock3 size={16}/> 每日复盘</h2>
          <p>每天 04:00 后整理小刺对话里的偏好、已验收便签和重复任务。只生成建议，不调用模型。</p>
          {data?.last.at ? <p>上次复盘 · {stamp(data.last.at)}<br/>当天新增 {data.last.added} 条，未关闭便签 {data.last.pending} 张</p> : null}
          <button type="button" className="btn btn-ghost" onClick={() => act("review", {})}>立即复盘</button>
          <label className="studio-check"><input type="checkbox" checked={!!data?.handoff} onChange={e => act("handoff", { state: e.target.checked ? "yes" : "no" })}/>达换代轮数后，夜间空闲时自动交接</label>
          <small>交接会启动新会话并使用模型额度。</small>
        </div>
        <div className="studio-card">
          <h2>模型深度复盘</h2>
          <p>由小刺的预设另开只读任务，提炼最近 7 天新增的主对话和已验收结果，使用模型额度。仅写入待审核。</p>
          <button type="button" className="btn btn-ghost" disabled={data?.digest?.state === "running"} onClick={() => act("distill", {})}>深度复盘一次</button>
          <label className="studio-check"><input type="checkbox" checked={!!data?.auto} onChange={e => act("digest", { state: e.target.checked ? "yes" : "no" })}/>每日复盘时自动运行</label>
          {data?.digest?.id && <a href={"#/session?id=" + encodeURIComponent(data.digest.id)}><small>{data.digest.state === "running" ? "复盘中" : data.digest.state === "done" ? "已生成 " + data.digest.added + " 条建议" : data.digest.state === "invalid" ? "结果格式不符" : "复盘失败"} · 查看会话</small></a>}
        </div>
        <div className="studio-hint">已确认的全局知识会按相关性、类别和时间选取。限定项目的内容仅在给小刺的消息中单独写出 #项目名 时选取。</div>
        </aside>
      </div>
    </StudioDialog>}
    {edit && <Editor entry={edit} close={ok => { open(undefined); if (ok) { say("已保存到已确认记忆"); refresh(); } }}/>}
  </div>;
}
