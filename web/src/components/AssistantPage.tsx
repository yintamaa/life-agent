import { AlertTriangle, Check, ChevronDown, ChevronRight, CircleDashed, ClipboardList, CornerDownLeft, ExternalLink, RefreshCw, Send, ShieldAlert, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, isMock, subscribe } from "../api";
import { Hedgehog, type HedgehogMood } from "../hedgehog/Hedgehog";
import { Md } from "../lib/md";
import { relTime } from "../lib/time";
import type { AssistantState, Note, TaskEvent } from "../types";

// Same rule as the hub: the last ```xiaoci block that starts a line is the action block; text after it stays.
const stripActions = (s: string) => {
  for (let i = s.lastIndexOf("```xiaoci"); i >= 0; i = i > 0 ? s.lastIndexOf("```xiaoci", i - 1) : -1) {
    if (i > 0 && s[i - 1] !== "\n") continue;
    const m = /^```xiaoci[ \t]*\r?\n[\s\S]*?```/.exec(s.slice(i));
    if (m) { s = s.slice(0, i) + s.slice(i + m[0].length); break; }
  }
  return s.replace(/\n{3,}/g, "\n\n").trim();
};

/** Which column of the wall a note belongs in. */
function column(n: Note): "needs" | "review" | "running" | "closed" {
  if (n.state === "closed") return "closed";
  if (n.state === "needs_user" || n.pending_approvals > 0) return "needs";
  if (n.state === "review") return "review";
  return "running";
}

function mood(s: AssistantState | null): { mood: HedgehogMood; line: string } {
  if (!s) return { mood: "idle", line: "" };
  const needs = s.notes.filter((n) => column(n) === "needs").length;
  const running = s.notes.filter((n) => column(n) === "running").length;
  const review = s.notes.filter((n) => column(n) === "review").length;
  if (!s.main) return { mood: "happy", line: "还没开始，跟小刺说说今天要办什么" };
  if (s.busy) return { mood: "thinking", line: s.queued ? `在想事情，你还有 ${s.queued} 条消息排着` : "在想事情…" };
  if (needs) return { mood: "waiting", line: `${needs} 张便签等你拍板` };
  if (review) return { mood: "thinking", line: `${review} 张便签等小刺验收` };
  if (running) return { mood: "busy", line: `${running} 张便签在做` };
  return { mood: "happy", line: "手上的事都办完了" };
}

const STATE_LABEL: Record<ReturnType<typeof column>, string> = { needs: "需要你", review: "待验收", running: "进行中", closed: "已完成" };

function NoteCard({ n, onOpenTask, onChanged }: { n: Note; onOpenTask: (id: string) => void; onChanged: () => void }) {
  const col = column(n);
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const act = (action: "accept" | "cancel" | "resume", text?: string) => {
    setBusy(true); setErr("");
    api.noteAction(n.id, action, text).then(() => { setReply(null); onChanged(); })
      .catch((e) => setErr((e as Error).message)).finally(() => setBusy(false));
  };
  // Same wording first; otherwise the i-th verdict belongs to the i-th criterion.
  const checkOf = (c: string, i: number) =>
    n.checks.find((x) => x.criterion === c) ?? (n.checks.length === n.done_when.length ? n.checks[i] : undefined);
  return (
    <li className={`note note-${col}${n.outcome === "cancelled" ? " is-cancelled" : ""}`}>
      <div className="note-head">
        <span className="note-title">{n.title}</span>
        {n.round > 0 && <span className="note-chip">返工 {n.round}</span>}
      </div>
      <div className="note-meta">
        {n.agent_title || n.agent}{n.node ? ` · ${n.node}` : ""} · {relTime(n.closed_at || n.updated_at)}
        {n.outcome === "cancelled" && " · 已取消"}
      </div>
      {col === "needs" && (
        <div className="note-reason">
          {n.pending_approvals > 0 && n.state !== "needs_user"
            ? <><ShieldAlert size={13} /> 有 {n.pending_approvals} 个操作等你批准</>
            : <><AlertTriangle size={13} /> {n.reason || "需要你决定"}</>}
        </div>
      )}
      <ul className="note-checks">
        {n.done_when.map((c, i) => {
          const ck = checkOf(c, i);
          return (
            <li key={c} className={ck ? (ck.met ? "is-met" : "is-unmet") : ""} title={ck?.evidence}>
              {ck ? (ck.met ? <Check size={12} /> : <X size={12} />) : <CircleDashed size={12} />}
              <span>{c}</span>
            </li>
          );
        })}
      </ul>
      {reply !== null && (
        <div className="note-reply">
          <textarea rows={2} autoFocus value={reply} placeholder="告诉 Agent 接下来怎么做（留空就是“继续”）" onChange={(e) => setReply(e.target.value)} />
          <div className="note-actions">
            <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => act("resume", reply)}>发给它</button>
            <button className="btn btn-quiet btn-sm" onClick={() => setReply(null)}>算了</button>
          </div>
        </div>
      )}
      {err && <div className="note-err">{err}</div>}
      <div className="note-actions">
        {col === "needs" && n.pending_approvals > 0 && n.state !== "needs_user" && (
          <button className="btn btn-primary btn-sm" onClick={() => onOpenTask(n.task_id)}>去批准</button>
        )}
        {n.state === "needs_user" && reply === null && (
          <>
            <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setReply("")}>让它继续</button>
            <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => act("accept")}>算它通过</button>
            <button className="btn btn-quiet btn-sm" disabled={busy} onClick={() => act("cancel")}>取消</button>
          </>
        )}
        {n.task_id && (
          <button className="btn btn-quiet btn-sm note-open" onClick={() => onOpenTask(n.task_id)}>过程 <ExternalLink size={12} /></button>
        )}
      </div>
    </li>
  );
}

function Wall({ notes, onOpenTask, onChanged }: { notes: Note[]; onOpenTask: (id: string) => void; onChanged: () => void }) {
  const [showClosed, setShowClosed] = useState(() => !notes.some((n) => n.state !== "closed"));
  const groups = (["needs", "review", "running", "closed"] as const).map((k) => ({ k, list: notes.filter((n) => column(n) === k) }));
  if (!notes.length) return <div className="wall-empty">还没有便签。小刺派活时，每件事会变成一张便签贴在这里。</div>;
  return (
    <div className="wall">
      {groups.map(({ k, list }) => {
        if (!list.length) return null;
        const closed = k === "closed";
        const shown = closed && !showClosed ? [] : list;
        return (
          <section key={k} className={`wall-group wall-${k}`}>
            {closed ? (
              <button className="wall-title" onClick={() => setShowClosed((v) => !v)} aria-expanded={showClosed}>
                {showClosed ? <ChevronDown size={13} /> : <ChevronRight size={13} />} {STATE_LABEL[k]} <span>{list.length}</span>
              </button>
            ) : (
              <h3 className="wall-title">{STATE_LABEL[k]} <span>{list.length}</span></h3>
            )}
            <ul className="note-list">
              {shown.map((n) => <NoteCard key={n.id} n={n} onOpenTask={onOpenTask} onChanged={onChanged} />)}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function Timeline({ events, busy }: { events: TaskEvent[]; busy: boolean }) {
  const [open, setOpen] = useState<Record<number, boolean>>({});
  const items = events.filter((e) => ["user", "result", "assistant_actions", "supervision", "error"].includes(e.type));
  return (
    <div className="chat">
      {items.map((e) => {
        const p = e.payload;
        switch (e.type) {
          case "user":
            return (
              <div key={e.seq} className="chat-row is-user">
                <div className="chat-bubble">{p.text}{p.queued && <span className="chat-queued">排队中</span>}</div>
              </div>
            );
          case "result": {
            const text = stripActions(p.text ?? "");
            if (!text) return null;
            return (
              <div key={e.seq} className="chat-row is-xiaoci">
                <Hedgehog mood="idle" size={32} animate={false} className="chat-avatar" />
                <div className="chat-bubble is-md"><Md text={text} /><span className="chat-time">{relTime(e.at)}</span></div>
              </div>
            );
          }
          case "assistant_actions":
            return (
              <ul key={e.seq} className="chat-actions">
                {(p.applied ?? []).map((a, i) => <li key={i}><ClipboardList size={12} /> {a}</li>)}
                {(p.errors ?? []).map((a, i) => <li key={`e${i}`} className="is-error"><AlertTriangle size={12} /> {a}</li>)}
              </ul>
            );
          case "supervision": {
            const lines = p.lines ?? [];
            const isOpen = open[e.seq];
            return (
              <div key={e.seq} className="chat-supervision">
                <button onClick={() => setOpen((o) => ({ ...o, [e.seq]: !o[e.seq] }))} aria-expanded={!!isOpen}>
                  {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />} 督办 · {lines.length} 张便签有变化 · {relTime(e.at)}
                </button>
                {isOpen && <pre>{lines.join("\n")}</pre>}
              </div>
            );
          }
          case "error":
            return <div key={e.seq} className="chat-error"><AlertTriangle size={12} /> {p.text}</div>;
        }
        return null;
      })}
      {busy && (
        <div className="chat-row is-xiaoci">
          <Hedgehog mood="thinking" size={32} className="chat-avatar" />
          <div className="chat-bubble chat-typing"><span /><span /><span /></div>
        </div>
      )}
    </div>
  );
}

/**
 * 小刺：常驻的主会话。你只管说需求，它拆成便签派给各台机器上的 Agent，
 * 逐条验收，有事才找你。左边是和它的对话，右边是便签墙。
 */
export function AssistantPage({ onOpenTask, onCountsChanged }: { onOpenTask: (id: string) => void; onCountsChanged?: () => void }) {
  const [state, setState] = useState<AssistantState | null>(null);
  const [events, setEvents] = useState<TaskEvent[]>([]);
  const [disabled, setDisabled] = useState("");
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState("");
  const [tab, setTab] = useState<"chat" | "wall">("chat");
  const mainRef = useRef<string>("");
  const seqRef = useRef(0);
  const scroller = useRef<HTMLDivElement>(null);

  const load = useCallback(() => api.assistant().then((s) => {
    setState(s); setDisabled("");
    const id = s.main?.id ?? "";
    if (id !== mainRef.current) { mainRef.current = id; seqRef.current = 0; setEvents([]); }
    if (!id) return;
    return api.taskEvents(id, seqRef.current).then((evs) => {
      if (!evs.length || mainRef.current !== id) return;
      seqRef.current = Math.max(seqRef.current, evs[evs.length - 1].seq);
      // Overlapping loads (StrictMode, SSE + poll) can return the same events: keep each seq once.
      setEvents((cur) => {
        const last = cur.length ? cur[cur.length - 1].seq : 0;
        return [...cur, ...evs.filter((e) => e.seq > last)];
      });
    });
  }).catch((e) => setDisabled((e as Error).message)), []);

  const refresh = useRef(load);
  refresh.current = load;
  useEffect(() => {
    load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = subscribe(() => { clearTimeout(timer); timer = setTimeout(() => refresh.current(), 300); });
    const poll = setInterval(() => refresh.current(), isMock() ? 1500 : 15_000);
    return () => { clearTimeout(timer); unsub(); clearInterval(poll); };
  }, [load]);

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [events.length, state?.busy]);

  const send = () => {
    const t = text.trim();
    if (!t || sending) return;
    setSending(true); setErr("");
    api.ask(t).then(() => { setText(""); load(); }).catch((e) => setErr((e as Error).message)).finally(() => setSending(false));
  };
  const handoff = () => {
    if (!confirm("让新的一代小刺接手？没关的便签会原样交给它，旧的对话归档。")) return;
    api.handoff().then(() => load()).catch((e) => setErr((e as Error).message));
  };
  const changed = () => { load(); onCountsChanged?.(); };

  const m = mood(state);
  const notes = state?.notes ?? [];
  const needs = notes.filter((n) => column(n) === "needs").length;
  const ready = state?.agent_ready ?? false;

  return (
    <div className="page assistant">
      <header className="page-head assistant-head">
        <div className="page-title-row">
          <Hedgehog mood={m.mood} size={64} label={m.line} className="assistant-hh" />
          <div className="assistant-title">
            <h1>小刺{state?.main?.team?.generation ? <span className="assistant-gen">第 {state.main.team.generation} 代</span> : null}
              {isMock() && <span className="mock-tag" title="后端未连接，正在展示示例数据">示例数据</span>}</h1>
            <div className="assistant-line">{disabled || m.line}</div>
          </div>
          <span className="page-title-actions">
            {state?.main && (
              <button className={`btn ${state.suggest_handoff ? "btn-ghost is-hint" : "btn-quiet"}`} onClick={handoff} disabled={state.busy}
                title={state.suggest_handoff ? `已经跑了 ${state.main.team?.turns ?? 0} 轮，对话太长会变慢变糊涂，建议换代` : "让新的一代小刺接手"}>
                <RefreshCw size={13} /> <span className="btn-label">{state.suggest_handoff ? "该换代了" : "换代"}</span>
              </button>
            )}
          </span>
        </div>
        <div className="tabs assistant-tabs" role="tablist">
          <button role="tab" aria-selected={tab === "chat"} className={`tab${tab === "chat" ? " is-active" : ""}`} onClick={() => setTab("chat")}>对话</button>
          <button role="tab" aria-selected={tab === "wall"} className={`tab${tab === "wall" ? " is-active" : ""}`} onClick={() => setTab("wall")}>
            便签 {notes.filter((n) => n.state !== "closed").length > 0 && <span className="tab-count">{notes.filter((n) => n.state !== "closed").length}</span>}
            {needs > 0 && <span className="tab-dot" aria-label={`${needs} 张需要你`} />}
          </button>
        </div>
      </header>

      <div className={`assistant-body show-${tab}`}>
        <section className="assistant-chat" aria-label="和小刺的对话">
          <div className="assistant-scroll" ref={scroller}>
            {state?.main ? <Timeline events={events} busy={state.busy} /> : (
              <div className="assistant-empty">
                <Hedgehog mood="happy" size={96} />
                <h2>你说需求，小刺去办</h2>
                <p>它会把事情拆成便签，派给各台机器上的 Agent，做完逐条验收；只有要你拍板的事才来找你。</p>
                <div className="assistant-examples">
                  {["把今天群里 @我 的需求整理成便签，能办的先办", "给 life-agent 的任务列表加分页，前后端一起改", "查一下昨晚的计量告警是怎么回事"].map((ex) => (
                    <button key={ex} className="fact" onClick={() => setText(ex)}>{ex}</button>
                  ))}
                </div>
              </div>
            )}
          </div>
          <div className={`composer assistant-composer${!ready ? " is-disabled" : ""}`}>
            <textarea rows={1} value={text} title="Enter 发送，Shift+Enter 换行" disabled={!ready && !isMock()}
              placeholder={!ready && !isMock() ? `小刺还不能工作：${state?.agent_reason || "没有可用的 Agent"}` : state?.busy ? "小刺在想事情，你说的会排在它想完之后" : "跟小刺说要办什么…"}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
            {err && <span className="composer-err">{err}</span>}
            <button className="btn btn-primary" onClick={send} disabled={!text.trim() || sending} aria-label="发送">
              {state?.busy ? <CornerDownLeft size={14} /> : <Send size={14} />}
            </button>
          </div>
        </section>
        <aside className="assistant-wall" aria-label="便签墙">
          <Wall notes={notes} onOpenTask={onOpenTask} onChanged={changed} />
        </aside>
      </div>
    </div>
  );
}
