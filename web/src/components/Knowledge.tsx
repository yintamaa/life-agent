import { tr, locale } from "@life-agent/language/locale";
import { DeskActions } from "../packages/desk";
import { audience, LearningSwitch, MemoryReceipt, memoryError, memorySource } from "../packages/memory";
import type { TaskEventPayload } from "../types";
import { QueryFeedback, QueryField, useQueryRecovery } from "../packages/controls";
import { BookOpen, BookmarkPlus, Clock3, Link2, Plus, X } from "lucide-react";
import { createPortal } from "react-dom";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { postJSON, req } from "../api";
import { Md } from "../lib/md";
import { Hedgehog } from "../hedgehog/Hedgehog";
import { LibraryView } from "./LibraryView";
import "./studio.css";

type Entry = { automatic?: boolean; shared?: boolean; replaces?: boolean; task?: string; id?: string; kind: string; title: string; body: string; source: string; project: string; state: string; updated?: number };
type Review = { day: string; at: number; added: number; pending: number };
type Library = { learning?: boolean; items: Entry[]; last: Review; handoff: boolean; auto?: boolean; digest?: { state: string; id: string; added: number } };
const kinds = ["知识", "偏好", "经验", "目标", "技能"];
const states = { active: "生效中", library: "知识库", pending: "建议", archive: "已归档" };
export const admin = { "X-Lifeagent-Admin": "1" };
const undo = (id: string, updated: number, restore: boolean) => postJSON<void>(restore ? "/api/knowledge/restore" : "/api/knowledge/undo", { id, updated }, admin);
export function TurnMemory({ payload }: { payload: TaskEventPayload }) {
  return <MemoryReceipt receipt={payload.memory} changed={payload.memory_changed} undo={undo} href="#/memory"/>;
}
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
  return <StudioDialog title={entry.id ? entry.state === "pending" ? tr("采纳建议") : tr("编辑知识") : tr("贡献知识")} close={() => !busy && close()}>
    <form onSubmit={async e => {
      e.preventDefault(); if (busy) return;
      lock(true);
      try { await save({ ...k, state: "active" }); close(true); }
      catch (e) { fail(memoryError(e)); lock(false); }
    }}>
      <label>{tr("标题")}<input autoFocus required maxLength={100} placeholder={tr("例如，超时重试排查顺序")} value={k.title} onChange={e => update({ title: e.target.value })}/></label>
      <div className="studio-fields">
        <label>{tr("分类")}<select value={k.kind} onChange={e => update({ kind: e.target.value })}>{kinds.map(v => <option key={v} value={v}>{tr(v)}</option>)}</select></label>
        <label>{tr("限定项目")}<input readOnly={!!k.task} maxLength={60} value={k.project} placeholder={tr("留空可供小刺全局使用")} onChange={e => update({ project: e.target.value })}/></label>
      </div>
      <label>{tr("内容 · Markdown")}<textarea required rows={7} placeholder={tr("记下事实、偏好、经验或长期目标。请勿保存密钥。")} maxLength={8000} value={k.body} onChange={e => update({ body: e.target.value })}/></label>
      {k.body.length > 8000 && <small>{tr("请将正文精简到 8000 字以内。")}</small>}
      <label>{tr("来源")}<input value={k.source} maxLength={300} placeholder={tr("手动贡献，可填写文档地址或出处")} onChange={e => update({ source: e.target.value })}/></label>
      <small>{k.shared ? tr("同一工作区的会话、团队成员和复核者可参考此条。范围固定，归档后停止引用。") : k.project ? tr("小刺仅在消息中单独写出 #{0} 时引用。", k.project) : tr("仅供小刺在后续对话中参考。")} {tr("已发给模型的内容无法撤回。")}</small>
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
  const [writing, lock] = useState(false);
  const [attach, show] = useState(false);
  const [q, search] = useState("");
  const [edit, open] = useState<Entry>();
  const [error, fail] = useState("");
  const [msg, say] = useState("");
  const query = useQueryRecovery(state === "library" ? null : "/api/knowledge?" + new URLSearchParams({ state, q }),
    readMemory, q ? 180 : 0, v => v.digest?.state === "running" ? 6000 : 0);
  const { data, refresh } = query;
  const learning = data?.learning ?? query.last?.learning;
  async function act(action: string, value: Partial<Entry>) {
    if (writing) return;
    lock(true); fail(""); say("");
    try {
      const result = await postJSON<Review>("/api/knowledge/" + action, value, admin);
      if (action === "review" || action === "distill") setReviewing(false);
      if (action === "review") { select("pending"); search(""); say(tr("复盘完成，新增 {0} 条建议", result.added)); }
      else if (action === "distill") { say(tr("已启动独立复盘任务")); select("pending"); search(""); }
      else if (action === "undo") say(value.replaces ? tr("已撤销，上一版已恢复") : tr("已撤销，可从归档恢复"));
      else if (action === "restore") { select("active"); search(""); say(tr("已恢复记忆")); }
      else if (action === "learning") say(value.state === "no" ? tr("已暂停自动记忆") : tr("已恢复自动记忆"));
      else say(tr("已更新"));
      refresh();
    } catch (e) { fail(memoryError(e)); refresh(); }
    finally { lock(false); }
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
        {state === "active" && learning !== undefined &&
          <LearningSwitch enabled={learning} busy={writing || query.busy || !data} change={on => act("learning", { state: on ? "yes" : "no" })}/>}
        {state === "pending" && <p className="studio-hint">{tr("这些建议不会自动引用，留在这里不影响工作。")}</p>}
        <QueryField className="studio-find" input={query.input} label={tr("搜索知识")} placeholder={tr("搜索标题、内容或项目")} value={q} onChange={search}/>
        {error && <p role="alert">{error}</p>}{msg && <p role="status">{msg}</p>}
        <QueryFeedback query={query} label={tr("知识")}/>
        {data && !data.items.length && <div className="studio-empty">{state === "active" && !q ? <Hedgehog size={72} mood="thinking"/> : <BookOpen size={28}/>}<h2>{q ? tr("没有匹配的知识") : state === "active" ? tr("让小刺记住第一件事") : state === "pending" ? tr("暂无建议") : tr("暂无归档")}</h2>
          <p>{q ? tr("换个关键词，或切换分类查看。") : state === "active" ? data.learning ? tr("试着对小刺说「每次汇报请先放风险」。下一次汇报时，小刺会直接参考这条偏好。") : tr("写下偏好、项目决策或排查经验，也可以挂上文档或仓库链接。") : state === "pending" ? tr("需要时再来查看复盘发现的重复任务。") : tr("归档内容不会再自动引用。")}</p>
          {state === "active" && !q && <button className="btn btn-ghost" onClick={() => open({ title: "", kind: "偏好", project: "", body: "", source: "", state: "active" })}>{tr("写下我的偏好")}</button>}
        </div>}
        {data?.items.map(k => <article className="studio-card" key={k.id}>
          <div className="studio-meta"><span>{kinds.includes(k.kind) ? tr(k.kind) : k.kind}</span><b>{audience(k)}</b><small>{stamp(k.updated!)}</small></div>
          <h2>{k.title}</h2>
          {k.body !== k.title && <div className="studio-body"><Md text={k.body}/></div>}
          <small>{k.task ? <a href={"#/session?id=" + encodeURIComponent(k.task)}>{k.automatic ? memorySource(k.source, k.task) : tr("已编辑")} {tr("· 查看来源")}</a> : tr("来源 ·") + " " + k.source}</small>
          <footer>
          {k.state === "active" && k.automatic && <button className="btn btn-ghost btn-sm" disabled={writing} onClick={() => act("undo", k)}>{k.replaces ? tr("撤销并恢复上一版") : tr("撤销记忆")}</button>}
          {k.state === "archive" && k.automatic ?
            <button className="btn btn-ghost btn-sm" disabled={writing} onClick={() => act("restore", k)}>{tr("恢复记忆")}</button> :
            <button className="btn btn-quiet btn-sm" disabled={writing} onClick={() => open(k)}>{k.state === "pending" ? tr("查看并采纳") : k.state === "archive" ? tr("编辑并恢复") : tr("编辑")}</button>}
          {k.state === "active" && (!k.automatic || k.replaces) && <button disabled={writing} className="btn btn-quiet btn-sm" onClick={() => act("save", { ...k, state: "archive" })}>{tr("归档")}</button>}
          {k.state === "pending" ? <button className="btn btn-quiet btn-sm" disabled={writing} onClick={() => act("save", { ...k, state: "archive" })}>{tr("忽略")}</button> :
          <button className="btn btn-quiet btn-sm" disabled={writing} onClick={() => confirm(tr("删除「{0}」？此操作无法撤销。", k.title)) && act("delete", k)}>{tr("删除")}</button>}</footer>
        </article>)}
        {data?.items.length === 150 && <small>{tr("仅显示最近 150 条，请搜索更早内容。")}</small>}
      </section>
    </div></div>}
    {reviewing && <StudioDialog title={tr("复盘与设置")} close={() => setReviewing(false)}>
      <div className="studio review-panel">
        {error && <p role="alert">{error}</p>}{msg && <p role="status">{msg}</p>}
        <aside><div className="studio-card">
          <h2><Clock3 size={16}/> {tr("每日复盘")}</h2>
          <p>{tr("明确的偏好和项目约定会即时记住。独立复核通过的交付经验自动归入执行项目。每天 04:00 后只为重复验收的便签生成技能建议，不调用模型。")}</p>
          {data?.last.at ? <p>{tr("上次复盘 ·")} {stamp(data.last.at)}<br/>{tr("当天新增 {0} 条，未关闭便签 {1} 张", data.last.added, data.last.pending)}</p> : null}
          {data?.learning === false && <p>{tr("自动记忆已暂停。可在「生效中」恢复。")}</p>}
          <button className="btn btn-ghost" disabled={writing || data?.learning === false} onClick={() => act("review", {})}>{tr("立即复盘")}</button>
          <label className="studio-check"><input type="checkbox" checked={!!data?.handoff} onChange={e => act("handoff", { state: e.target.checked ? "yes" : "no" })}/>{tr("达到设定轮数后，夜间空闲时自动交接")}</label>
          <small>{tr("交接会启动新会话并使用模型额度。")}</small>
        </div>
        <div className="studio-card">
          <h2>{tr("模型深度复盘")}</h2>
          <p>{tr("由小刺的预设另开只读任务，分析近 7 天未标记项目、未经自动记忆处理的小刺用户消息，使用模型额度。只生成建议。")}</p>
          <button className="btn btn-ghost" disabled={writing || data?.learning === false || data?.digest?.state === "running"} onClick={() => act("distill", {})}>{tr("深度复盘一次")}</button>
          <label className="studio-check"><input type="checkbox" checked={!!data?.auto} onChange={e => act("digest", { state: e.target.checked ? "yes" : "no" })}/>{tr("每日复盘时自动运行")}</label>
          {data?.digest?.id && <a href={"#/session?id=" + encodeURIComponent(data.digest.id)}><small>{data.digest.state === "running" ? tr("复盘中") : data.digest.state === "done" ? tr("已生成") + " " + data.digest.added + " " + tr("条建议") : data.digest.state === "paused" ? tr("已暂停") : data.digest.state === "invalid" ? tr("结果格式不符") : tr("复盘失败")} {tr("· 查看会话")}</small></a>}
        </div>
        <div className="studio-hint">{tr("和小刺聊天时，用独立的 #工作区名 指定项目。与小刺当前工作区匹配的自动记忆可供该项目成员参考。仅供小刺的条目不会自动交给其他 Agent。")}</div>
        </aside>
      </div>
    </StudioDialog>}
    {edit && <Editor entry={edit} close={ok => { open(undefined); if (ok) { say(tr("记忆已生效")); refresh(); } }}/>}
  </div>;
}
