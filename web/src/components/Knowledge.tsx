import { tr, locale } from "@life-agent/language/locale";
import { DeskActions } from "../packages/desk";
import { QueryFeedback, QueryField, useQueryRecovery } from "../packages/controls";
import { BookOpen, BookmarkPlus, Clock3, Link2, Plus, X } from "lucide-react";
import { createPortal } from "react-dom";
import { useEffect, useRef, useState, type ReactNode } from "react";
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
export const stamp = (v: number) => new Date(v).toLocaleString(locale(), { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function StudioDialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const el = ref.current!; el.showModal(); return () => el.close(); }, []);
  return createPortal(<dialog ref={ref} aria-label={title} className="modal studio-dialog" onCancel={e => { e.preventDefault(); close(); }}>
    <div className="studio-row"><h2>{title}</h2><button className="icon-btn" aria-label={tr("关闭")} onClick={close}><X size={18}/></button></div>
    {children}
  </dialog>, document.body);
}

function Editor({ entry, close }: { entry: Entry; close: (changed?: boolean) => void }) {
  const [k, set] = useState(entry);
  const [busy, lock] = useState(false);
  const [error, fail] = useState("");
  const update = (a: Partial<Entry>) => set({ ...k, ...a });
  return <StudioDialog title={entry.id ? entry.state === "pending" ? tr("审核记忆") : tr("编辑知识") : tr("贡献知识")} close={() => !busy && close()}>
    <form onSubmit={async e => {
      e.preventDefault(); if (busy) return;
      lock(true);
      try { await save({ ...k, state: "active" }); close(true); }
      catch (e) { fail((e as Error).message); lock(false); }
    }}>
      <label>{tr("标题")}<input autoFocus required maxLength={100} placeholder={tr("例如，超时重试排查顺序")} value={k.title} onChange={e => update({ title: e.target.value })}/></label>
      <div className="studio-fields">
        <label>{tr("分类")}<select value={k.kind} onChange={e => update({ kind: e.target.value })}>{kinds.map(v => <option key={v} value={v}>{tr(v)}</option>)}</select></label>
        <label>{tr("限定项目")}<input maxLength={60} value={k.project} placeholder={tr("留空可供小刺全局使用")} onChange={e => update({ project: e.target.value })}/></label>
      </div>
      <label>{tr("内容 · Markdown")}<textarea required rows={7} placeholder={tr("记下事实、偏好、经验或长期目标。请勿保存密钥。")} maxLength={8000} value={k.body} onChange={e => update({ body: e.target.value })}/></label>
      {k.body.length > 8000 && <small>{tr("请将正文精简到 8000 字以内。")}</small>}
      <label>{tr("来源")}<input value={k.source} maxLength={300} placeholder={tr("手动贡献，可填写文档地址或出处")} onChange={e => update({ source: e.target.value })}/></label>
      <small>{k.project ? tr("与小刺聊天时单独输入 #{0} 来引用该项目知识。", k.project) : tr("确认后，小刺可在后续对话中引用这些内容。请先核对引用的消息。")} {tr("已发给模型的内容无法撤回。")}</small>
      {error && <p role="alert">{error}</p>}
      <footer><button type="button" className="btn btn-quiet" onClick={() => close()} disabled={busy}>{tr("取消")}</button><button className="btn btn-primary" disabled={busy || k.body.length > 8000 || !k.body.trim() || !k.title.trim()}>{busy ? tr("保存中…") : tr("确认保存")}</button></footer>
    </form>
  </StudioDialog>;
}

export function Contribute({ text = "", source = "", compact = false, project = "", title, onSaved }: { project?: string; title?: string; text?: string; source?: string; compact?: boolean; onSaved?: () => void }) {
  const [open, set] = useState(false);
  const [saved, mark] = useState(false);
  useEffect(() => { if (saved) { const timer = setTimeout(() => mark(false), 2500); return () => clearTimeout(timer); } }, [saved]);
  return <>
    <button className={compact ? "icon-btn im-reply" : text ? "btn btn-quiet btn-sm" : "btn btn-primary"} aria-label={saved ? tr("已保存") : tr("贡献知识")} title={saved ? tr("已保存") : tr("贡献知识")} onClick={() => set(true)}>
      {saved ? tr("已保存") : text ? <><BookmarkPlus size={15}/>{!compact && tr("存为知识")}</> : <><Plus size={15}/>{tr("贡献知识")}</>}
    </button>
    {open && <Editor entry={{ title: title || text.trim().split("\n")[0].slice(0, 36), kind: "知识", project, body: text, source: source.slice(0,300), state: "active" }} close={ok => { set(false); if (ok) { mark(true); onSaved?.(); } }}/>}
  </>;
}

const readMemory = (url: string, signal: AbortSignal) => req<Library>(url, { signal });

export function MemoryPage() {
  const [state, select] = useState(location.hash.includes("tab=library") ? "library" : "active");
  const [reviewing, setReviewing] = useState(false);
  const [attach, show] = useState(false);
  const [q, search] = useState("");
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
      if (action === "review") { select("pending"); search(""); say(tr("复盘完成，新增") + " " + result.added + " " + tr("条建议")); }
      else if (action === "distill") { say(tr("已启动独立复盘任务")); select("pending"); search(""); }
      else say(tr("已更新"));
      refresh();
    } catch (e) { fail((e as Error).message); }
  }
  return <div className="page studio memory-page">
    <header className="page-head">
      <div className="page-title-row"><h1>{tr("长期记忆")}</h1><div className="studio-meta">
        {state !== "library" && <button className="btn btn-quiet" onClick={() => { say(""); setReviewing(true); }}><Clock3 size={16}/>{tr("复盘")}</button>}
        <button className="btn btn-ghost" onClick={() => { select("library"); show(true); }}><Link2 size={16}/>{tr("挂链接")}</button>
        <Contribute onSaved={() => { select("active"); search(""); refresh(); }}/>
      </div><DeskActions/></div>
      <div className="tabs">{Object.entries(states).map(([s, label]) => <button key={s} className={"tab" + (state === s ? " is-active" : "")} onClick={() => { select(s); show(false); fail(""); say(""); }}>{tr(label)}</button>)}</div>
    </header>
    {state === "library" ? <LibraryView attach={attach} show={show}/> : <div className="studio-scroll"><div className="memory-list">
      <section>
        <QueryField className="studio-find" input={query.input} label={tr("搜索知识")} placeholder={tr("搜索标题、内容或项目")} value={q} onChange={search}/>
        {error && <p role="alert">{error}</p>}{msg && <p role="status">{msg}</p>}
        <QueryFeedback query={query} label={tr("知识")}/>
        {data && !data.items.length && <div className="studio-empty">{state === "active" && !q ? <Hedgehog size={72} mood="thinking"/> : <BookOpen size={28}/>}<h2>{q ? tr("没有匹配的知识") : state === "active" ? tr("让小刺记住第一件事") : state === "pending" ? tr("没有待审核的建议") : tr("暂无归档")}</h2>
          <p>{q ? tr("换个关键词，或切换分类查看。") : state === "active" ? tr("写下偏好、项目决策或排查经验，也可以挂上飞书文档或 Codebase 仓库链接。") : state === "pending" ? tr("复盘建议经你确认后，才会进入小刺的记忆。") : tr("归档内容不会再自动引用。")}</p>
          {state === "active" && !q && <button className="btn btn-ghost" onClick={() => open({ title: "", kind: "偏好", project: "", body: "", source: "", state: "active" })}>{tr("写下我的偏好")}</button>}
        </div>}
        {data?.items.map(k => <article className="studio-card" key={k.id}>
          <div className="studio-meta"><span>{kinds.includes(k.kind) ? tr(k.kind) : k.kind}</span>{k.project && <b>#{k.project}</b>}<small>{stamp(k.updated!)}</small></div>
          <h2>{k.title}</h2>
          <div className="studio-body"><Md text={k.body}/></div>
          <small>{tr("来源 ·")} {k.source}</small>
          <footer><button className="btn btn-ghost btn-sm" onClick={() => open(k)}>{k.state === "pending" ? tr("审核并保存") : k.state === "archive" ? tr("编辑并恢复") : tr("编辑")}</button>
          {k.state === "active" && <button className="btn btn-quiet btn-sm" onClick={() => act("save", { ...k, state: "archive" })}>{tr("归档")}</button>}
          <button className="btn btn-quiet btn-sm" onClick={() => confirm(tr("删除「{0}」？此操作无法撤销。", k.title)) && act("delete", k)}>{k.state === "pending" ? tr("忽略") : tr("删除")}</button></footer>
        </article>)}
        {data?.items.length === 150 && <small>{tr("仅显示最近 150 条，请搜索更早内容。")}</small>}
      </section>
    </div></div>}
    {reviewing && <StudioDialog title={tr("复盘与设置")} close={() => setReviewing(false)}>
      <div className="studio review-panel">
        {error && <p role="alert">{error}</p>}{msg && <p role="status">{msg}</p>}
        <aside><div className="studio-card">
          <h2><Clock3 size={16}/> {tr("每日复盘")}</h2>
          <p>{tr("每天 04:00 后整理小刺对话里的偏好、已验收便签和重复任务。只生成建议，不调用模型。")}</p>
          {data?.last.at ? <p>{tr("上次复盘 ·")} {stamp(data.last.at)}<br/>{tr("当天新增 {0} 条，未关闭便签 {1} 张", data.last.added, data.last.pending)}</p> : null}
          <button className="btn btn-ghost" onClick={() => act("review", {})}>{tr("立即复盘")}</button>
          <label className="studio-check"><input type="checkbox" checked={!!data?.handoff} onChange={e => act("handoff", { state: e.target.checked ? "yes" : "no" })}/>{tr("达到设定轮数后，夜间空闲时自动交接")}</label>
          <small>{tr("交接会启动新会话并使用模型额度。")}</small>
        </div>
        <div className="studio-card">
          <h2>{tr("模型深度复盘")}</h2>
          <p>{tr("由小刺的预设另开只读任务，提炼最近 7 天新增的主对话和已验收结果，使用模型额度。仅写入待审核。")}</p>
          <button className="btn btn-ghost" disabled={data?.digest?.state === "running"} onClick={() => act("distill", {})}>{tr("深度复盘一次")}</button>
          <label className="studio-check"><input type="checkbox" checked={!!data?.auto} onChange={e => act("digest", { state: e.target.checked ? "yes" : "no" })}/>{tr("每日复盘时自动运行")}</label>
          {data?.digest?.id && <a href={"#/session?id=" + encodeURIComponent(data.digest.id)}><small>{data.digest.state === "running" ? tr("复盘中") : data.digest.state === "done" ? tr("已生成") + " " + data.digest.added + " " + tr("条建议") : data.digest.state === "invalid" ? tr("结果格式不符") : tr("复盘失败")} {tr("· 查看会话")}</small></a>}
        </div>
        <div className="studio-hint">{tr("已确认的全局知识会按相关性、类别和时间选取。限定项目的内容仅在给小刺的消息中单独写出 #项目名 时选取。")}</div>
        </aside>
      </div>
    </StudioDialog>}
    {edit && <Editor entry={edit} close={ok => { open(undefined); if (ok) { say(tr("已保存到已确认记忆")); refresh(); } }}/>}
  </div>;
}
