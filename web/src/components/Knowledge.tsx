import { createQueryAction, QueryFeedback, QueryField, useQueryRecovery } from "../packages/controls";
import { BookOpen, BookmarkPlus, Clock3, Link2, Plus, X } from "lucide-react";
import { createPortal } from "react-dom";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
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

function hashTab() {
  const params = new URLSearchParams(location.hash.split("?")[1] || "");
  const tab = params.get("tab");
  return tab && tab in states ? tab : null;
}

export function StudioDialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    el.showModal();
    return () => {
      const shouldRestore = el.contains(document.activeElement) || document.activeElement === document.body;
      el.close();
      if (shouldRestore && opener?.isConnected) opener.focus();
    };
  }, []);
  return createPortal(<dialog ref={ref} aria-label={title} className="modal studio-dialog" onCancel={e => { e.preventDefault(); close(); }}>
    <div className="studio-row"><h2>{title}</h2><button type="button" className="icon-btn" aria-label="关闭" onClick={close}><X size={18}/></button></div>
    {children}
  </dialog>, document.body);
}

function Editor({ entry, close }: { entry: Entry; close: (changed?: boolean) => void }) {
  const [k, set] = useState(entry);
  const [busy, lock] = useState(false);
  const [error, fail] = useState("");
  const update = (a: Partial<Entry>) => set(prev => ({ ...prev, ...a }));
  const invalid = k.body.length > 8000 || !k.body.trim() || !k.title.trim();
  return <StudioDialog title={entry.id ? entry.state === "pending" ? "审核记忆" : "编辑知识" : "贡献知识"} close={() => !busy && close()}>
    <form onSubmit={async e => {
      e.preventDefault(); if (busy || invalid) return;
      lock(true); fail("");
      try { await save({ ...k, state: "active" }); close(true); }
      catch (e) { fail((e as Error).message); lock(false); }
    }}>
      <label>标题<input autoFocus required disabled={busy} maxLength={100} placeholder="例如，超时重试排查顺序" value={k.title} onChange={e => update({ title: e.target.value })}/></label>
      <div className="studio-fields">
        <label>分类<select disabled={busy} value={k.kind} onChange={e => update({ kind: e.target.value })}>{kinds.map(v => <option key={v}>{v}</option>)}</select></label>
        <label>限定项目<input disabled={busy} maxLength={60} value={k.project} placeholder="留空可供小刺全局使用" onChange={e => update({ project: e.target.value })}/></label>
      </div>
      <label>内容 · Markdown<textarea required disabled={busy} rows={7} placeholder="记下事实、偏好、经验或长期目标。请勿保存密钥。" maxLength={8000} value={k.body} onChange={e => update({ body: e.target.value })}/></label>
      {k.body.length > 8000 && <small>请将正文精简到 8000 字以内。</small>}
      <label>来源<input disabled={busy} value={k.source} maxLength={300} placeholder="手动贡献，可填写文档地址或出处" onChange={e => update({ source: e.target.value })}/></label>
      <small>{k.project ? "与小刺聊天时单独输入 #" + k.project + " 来引用该项目知识。" : "确认后，小刺可在后续对话中引用这些内容。请先核对引用的消息。"} 已发给模型的内容无法撤回。</small>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" className="btn btn-quiet" onClick={() => close()} disabled={busy}>取消</button>
        <button className="btn btn-primary" disabled={invalid} aria-disabled={busy || undefined}>{busy ? "保存中…" : "确认保存"}</button>
      </footer>
    </form>
  </StudioDialog>;
}

export function Contribute({ text = "", source = "", compact = false, project = "", title, onSaved }: { project?: string; title?: string; text?: string; source?: string; compact?: boolean; onSaved?: () => void }) {
  const [open, set] = useState(false);
  const [saved, mark] = useState(false);
  useEffect(() => { if (saved) { const timer = setTimeout(() => mark(false), 2500); return () => clearTimeout(timer); } }, [saved]);
  return <>
    <button className={compact ? "icon-btn im-reply" : text ? "btn btn-quiet btn-sm" : "btn btn-primary"} aria-label={saved ? "已保存" : "贡献知识"} title={saved ? "已保存" : "贡献知识"} onClick={() => set(true)}>
      {saved ? "已保存" : text ? <><BookmarkPlus size={15}/>{!compact && "存为知识"}</> : <><Plus size={15}/>贡献知识</>}
    </button>
    {open && <Editor entry={{ title: title || text.trim().split("\n")[0].slice(0, 36), kind: "知识", project, body: text, source: source.slice(0,300), state: "active" }} close={ok => { set(false); if (ok) { mark(true); onSaved?.(); } }}/>}
  </>;
}

const readMemory = (url: string, signal: AbortSignal) => req<Library>(url, { signal });

export function MemoryPage() {
  const [state, select] = useState(() => hashTab() ?? "active");
  const [reviewing, setReviewing] = useState(false);
  const [attach, show] = useState(false);
  const [q, search] = useState("");
  const [edit, open] = useState<Entry>();
  const action = useMemo(() => createQueryAction(), []);
  const actState = useSyncExternalStore(action.subscribe, action.snapshot);
  const reviewActionRef = useRef<HTMLButtonElement>(null);
  const hadQueryError = useRef(false);
  const query = useQueryRecovery(state === "library" ? null : "/api/knowledge?" + new URLSearchParams({ state, q }),
    readMemory, q ? 180 : 0, v => v.digest?.state === "running" ? 6000 : 0);
  const { data, refresh } = query;
  const stale = !data || query.busy || !!query.error;
  const actionLocked = !!actState.pending || stale;
  useEffect(() => {
    const sync = () => {
      const tab = hashTab();
      if (tab) { select(tab); show(false); action.clear(); }
    };
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, [action]);
  useEffect(() => {
    if (query.error) { hadQueryError.current = true; return; }
    if (hadQueryError.current && !query.busy && data) {
      hadQueryError.current = false;
      action.clearError();
    }
  }, [query.error, query.busy, data, action]);
  async function act(kind: string, value: Partial<Entry>, pendingKey = kind) {
    await action.run(pendingKey, async () => {
      const result = await postJSON<Review>("/api/knowledge/" + kind, value, admin);
      if (kind === "review" || kind === "distill") setReviewing(false);
      if (kind === "review") { select("pending"); search(""); refresh(); return "复盘完成，新增 " + result.added + " 条建议"; }
      if (kind === "distill") { select("pending"); search(""); refresh(); return "已启动独立复盘任务"; }
      refresh();
      return "已更新";
    }, {
      stale,
      staleError: query.error ? "当前知识列表刷新失败，请先重试恢复后再操作" : "正在刷新知识列表，请稍后再操作",
    });
  }
  return <div className="page studio memory-page">
    <header className="page-head">
      <div className="page-title-row"><h1>长期记忆</h1><div className="studio-meta">
        {state !== "library" && <button className="btn btn-quiet" onClick={() => { action.clear(); setReviewing(true); }}><Clock3 size={16}/>复盘</button>}
        <button className="btn btn-ghost" onClick={() => { select("library"); show(true); action.clear(); }}><Link2 size={16}/>挂链接</button>
        <Contribute onSaved={() => { select("active"); search(""); action.setNotice("已保存到已确认记忆"); refresh(); }}/>
      </div></div>
      <div className="tabs">{Object.entries(states).map(([s, label]) => <button key={s} className={"tab" + (state === s ? " is-active" : "")} onClick={() => { select(s); show(false); action.clear(); }}>{label}</button>)}</div>
    </header>
    {state === "library" ? <LibraryView attach={attach} show={show}/> : <div className="studio-scroll"><div className="memory-list">
      <section>
        <QueryField className="studio-find" input={query.input} label="搜索知识" placeholder="搜索标题、内容或项目" value={q} onChange={search} onSubmit={query.submit}/>
        {actState.error && <p role="alert">{actState.error}</p>}{actState.notice && <p role="status">{actState.notice}</p>}
        <QueryFeedback query={query} label="知识"/>
        {data && !data.items.length && <div className="studio-empty">{state === "active" && !q.trim() ? <Hedgehog size={72} mood="thinking"/> : <BookOpen size={28}/>}<h2>{q.trim() ? "没有匹配的知识" : state === "active" ? "让小刺记住第一件事" : state === "pending" ? "没有待审核的建议" : "暂无归档"}</h2>
          <p>{q.trim() ? "换个关键词，或切换分类查看。" : state === "active" ? "写下偏好、项目决策或排查经验，也可以挂上飞书文档或 Codebase 仓库链接。" : state === "pending" ? "复盘建议经你确认后，才会进入小刺的记忆。" : "归档内容不会再自动引用。"}</p>
          {q.trim() && <button type="button" className="btn btn-ghost" onClick={() => { search(""); query.input.current?.focus(); }}>清除搜索</button>}
          {state === "active" && !q.trim() && <button className="btn btn-ghost" onClick={() => open({ title: "", kind: "偏好", project: "", body: "", source: "", state: "active" })}>写下我的偏好</button>}
        </div>}
        {data?.items.map(k => {
          const archiving = actState.pending === "archive:" + k.id;
          const deleting = actState.pending === "delete:" + k.id;
          return <article className="studio-card" key={k.id}>
            <div className="studio-meta"><span>{k.kind}</span>{k.project && <b>#{k.project}</b>}<small>{stamp(k.updated!)}</small></div>
            <h2>{k.title}</h2>
            <div className="studio-body"><Md text={k.body}/></div>
            <small>来源 · {k.source}</small>
            <footer>
              <button className="btn btn-ghost btn-sm" disabled={!!actState.pending} onClick={() => open(k)}>{k.state === "pending" ? "审核并保存" : k.state === "archive" ? "编辑并恢复" : "编辑"}</button>
              {k.state === "active" && <button className="btn btn-quiet btn-sm" disabled={actionLocked} onClick={() => void act("save", { ...k, state: "archive" }, "archive:" + k.id)}>{archiving ? "归档中…" : "归档"}</button>}
              <button className="btn btn-quiet btn-sm" disabled={actionLocked} onClick={() => confirm("删除「" + k.title + "」？此操作无法撤销。") && void act("delete", k, "delete:" + k.id)}>{deleting ? "处理中…" : k.state === "pending" ? "忽略" : "删除"}</button>
            </footer>
          </article>;
        })}
        {data?.items.length === 150 && <small>仅显示最近 150 条，请搜索更早内容。</small>}
      </section>
    </div></div>}
    {reviewing && <StudioDialog title="复盘与设置" close={() => !actState.pending && setReviewing(false)}>
      <div className="studio review-panel">
        <QueryFeedback query={query} label="知识" returnFocus={reviewActionRef}/>
        {query.error && <small className="review-stale-hint">刷新恢复前暂不可触发复盘或修改自动设置，请先点击上方「重试」。</small>}
        {actState.error && <p role="alert">{actState.error}</p>}{actState.notice && <p role="status">{actState.notice}</p>}
        <aside><div className="studio-card">
          <h2><Clock3 size={16}/> 每日复盘</h2>
          <p>每天 04:00 后整理小刺对话里的偏好、已验收便签和重复任务。只生成建议，不调用模型。</p>
          {data?.last.at ? <p>上次复盘 · {stamp(data.last.at)}<br/>当天新增 {data.last.added} 条，未关闭便签 {data.last.pending} 张</p> : null}
          <button type="button" ref={reviewActionRef} className="btn btn-ghost" aria-disabled={actionLocked || undefined} onClick={() => void act("review", {})}>{actState.pending === "review" ? "复盘中…" : "立即复盘"}</button>
          <label className="studio-check"><input type="checkbox" disabled={actionLocked} checked={!!data?.handoff} onChange={e => void act("handoff", { state: e.target.checked ? "yes" : "no" })}/>达换代轮数后，夜间空闲时自动交接</label>
          <small>交接会启动新会话并使用模型额度。</small>
        </div>
        <div className="studio-card">
          <h2>模型深度复盘</h2>
          <p>由小刺的预设另开只读任务，提炼最近 7 天新增的主对话和已验收结果，使用模型额度。仅写入待审核。</p>
          <button type="button" className="btn btn-ghost" disabled={data?.digest?.state === "running"} aria-disabled={actionLocked || undefined} onClick={() => void act("distill", {})}>{actState.pending === "distill" ? "启动中…" : "深度复盘一次"}</button>
          <label className="studio-check"><input type="checkbox" disabled={actionLocked} checked={!!data?.auto} onChange={e => void act("digest", { state: e.target.checked ? "yes" : "no" })}/>每日复盘时自动运行</label>
          {data?.digest?.id && <a href={"#/session?id=" + encodeURIComponent(data.digest.id)}><small>{data.digest.state === "running" ? "复盘中" : data.digest.state === "done" ? "已生成 " + data.digest.added + " 条建议" : data.digest.state === "invalid" ? "结果格式不符" : "复盘失败"} · 查看会话</small></a>}
        </div>
        <div className="studio-hint">已确认的全局知识会按相关性、类别和时间选取。限定项目的内容仅在给小刺的消息中单独写出 #项目名 时选取。</div>
        </aside>
      </div>
    </StudioDialog>}
    {edit && <Editor entry={edit} close={ok => { open(undefined); if (ok) { action.setNotice("已保存到已确认记忆"); refresh(); } }}/>}
  </div>;
}
