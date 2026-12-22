import { ViewTabs } from "../packages/controls";
import { TopicHistory, type Line, type Topic } from "../packages/topics";
import { sendOnEnter } from "../packages/composer";
import { clearSessionDraft, readSessionDraft, useSessionDraft } from "../lib/useSessionDraft";
import { ApprovalCard } from "./TaskDetail";
import { RUNTIME_LABEL } from "../lib/task";
import { assistantSubmissions, useAssistantModels } from "./AssistantModels";
import { Contribute } from "./Knowledge";
import { AlertTriangle, Check, ChevronDown, ChevronRight, CircleDashed, ClipboardList, CornerDownLeft, Ellipsis, RefreshCw, ArrowUp, Plus, ShieldAlert, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, isMock, req, subscribe } from "../api";
import { Hedgehog, type HedgehogMood } from "../hedgehog/Hedgehog";
import { activityLine, elapsed, isLiveAgent, noteAgentState, AGENT_STATE } from "../lib/agents";
import { Md } from "../lib/md";
import { relTime } from "../lib/time";
import { useNow } from "../lib/useNow";
import type { AssistantState, GoalMode, Note, TaskEvent } from "../types";
import { GoalPanel, GoalPicker, VoiceDraft } from "./GoalPanel";
import { AgentRow, inTurn, type AgentItem } from "./AgentRow";
import { StatusMark } from "./StatusMark";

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
  if (needs) return { mood: "waiting", line: `${needs} 项任务等你确认` };
  if (review) return { mood: "thinking", line: `${review} 项任务等小刺验收` };
  if (running) return { mood: "busy", line: `${running} 项任务进行中` };
  return { mood: "happy", line: "手上的事都办完了" };
}

const STATE_LABEL: Record<ReturnType<typeof column>, string> = { needs: "待你处理", review: "待验收", running: "进行中", closed: "已完成" };

function noteItem(n: Note): AgentItem {
  const state = noteAgentState(n);
  return {
    id: n.task_id, title: n.title, state, activity: n.activity,
    fallback: state === "needs" ? n.reason || (n.pending_approvals ? `${n.pending_approvals} 个操作等你批准` : "需要你决定")
      : state === "review" ? "做完了，等小刺验收" : n.state === "closed" ? (n.outcome === "accepted" ? "已验收" : "已取消") : undefined,
    meta: [n.agent_title || n.agent, n.node].filter(Boolean).join(" · "),
    turnAt: n.turn_at, inTurn: n.state !== "closed" && inTurn(n.task_status), updatedAt: n.closed_at || n.updated_at,
  };
}

/** Live line on a note card: status mark, what the agent is doing, how long this turn has run. */
function NoteLive({ n }: { n: Note }) {
  const st = noteAgentState(n);
  const live = isLiveAgent(st);
  const timing = !!n.turn_at && inTurn(n.task_status);
  const now = useNow(timing);
  // "needs you" already has its own reason line on the card.
  if ((!live && st !== "review") || st === "needs") return null;
  return (
    <div className={`note-live is-${st}`}>
      <StatusMark state={st} size={12} />
      <span className="note-live-what">{activityLine(st, n.activity, st === "review" ? "做完了，等小刺验收" : undefined)}</span>
      {timing && <span className="note-live-time">{elapsed(n.turn_at, now)}</span>}
    </div>
  );
}

/** One card per note 小刺 dispatched, live: where it is and what it is doing. */
function HandoffCard({ n, onPeek, selected }: { n: Note; onPeek: (id: string) => void; selected: boolean }) {
  const st = noteAgentState(n);
  const timing = n.state !== "closed" && !!n.turn_at && inTurn(n.task_status);
  const now = useNow(timing);
  const line = activityLine(st, n.activity, noteItem(n).fallback);
  return (
    <button className={`handoff-card is-${st}${selected ? " is-selected" : ""}`} onClick={() => n.task_id && onPeek(n.task_id)} disabled={!n.task_id}>
      <span className="handoff-mark"><StatusMark state={st} /></span>
      <span className="handoff-main">
        <span className="handoff-title">{n.title}</span>
        <span className="handoff-sub">{line}</span>
        <span className="handoff-meta">
          {n.agent_title || n.agent}{n.node ? ` · ${n.node}` : ""} · {AGENT_STATE[st].label}
          {timing ? ` · ${elapsed(n.turn_at, now)}` : ""}
        </span>
      </span>
      <ChevronRight size={14} className="handoff-chev" aria-hidden />
    </button>
  );
}

function NoteCard({ n, onPeek, onChanged }: { n: Note; onPeek: (id: string) => void; onChanged: () => void }) {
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
      <NoteLive n={n} />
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
          <textarea rows={2} autoFocus value={reply} title="Enter 发送，Shift+Enter 换行"
            onKeyDown={e => sendOnEnter(e, () => { if (!busy && reply.trim()) act("resume", reply); })} placeholder="告诉 Agent 接下来怎么做（留空就是“继续”）" onChange={(e) => setReply(e.target.value)} />
          <div className="note-actions">
            <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => act("resume", reply)}>发送并继续</button>
            <button className="btn btn-quiet btn-sm" onClick={() => setReply(null)}>取消回复</button>
          </div>
        </div>
      )}
      {err && <div className="note-err">{err}</div>}
      <div className="note-actions">
        {col === "needs" && n.pending_approvals > 0 && n.state !== "needs_user" && (
          <button className="btn btn-primary btn-sm" onClick={() => onPeek(n.task_id)}>查看审批</button>
        )}
        {n.state === "needs_user" && reply === null && (
          <>
            <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setReply("")}>继续任务</button>
            <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => act("accept")}>验收通过</button>
            <button className="btn btn-quiet btn-sm" disabled={busy} onClick={() => act("cancel")}>取消任务</button>
          </>
        )}
        {n.task_id && (
          <button className="btn btn-quiet btn-sm note-open" onClick={() => onPeek(n.task_id)}>查看过程 <ChevronRight size={12} /></button>
        )}
      </div>
    </li>
  );
}

function Wall({ notes, onPeek, onChanged }: { notes: Note[]; onPeek: (id: string) => void; onChanged: () => void }) {
  const [showClosed, setShowClosed] = useState(false);
  const groups = (["needs", "review", "running", "closed"] as const).map((k) => ({ k, list: notes.filter((n) => column(n) === k) }));
  if (!notes.length) return <div className="wall-empty">小刺分派的任务会显示在这里。</div>;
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
              {shown.map((n) => <NoteCard key={n.id} n={n} onPeek={onPeek} onChanged={onChanged} />)}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function Timeline({ events, busy, notes, onPeek, peek }: { events: TaskEvent[]; busy: boolean; notes: Note[]; onPeek: (id: string) => void; peek: string | null }) {
  const byId = new Map(notes.map((n) => [n.id, n]));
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
                <div className="chat-bubble">{p.text}{(p.runtime || p.model || p.effort) && <span className="chat-queued">{[p.runtime && RUNTIME_LABEL[p.runtime], p.model, p.effort].filter(Boolean).join(" · ")}</span>}{p.queued && <span className="chat-queued">已排队</span>}{p.mode && <span className="chat-queued">{p.mode === "steer" ? "已追加" : "后台执行"}</span>}</div>
              </div>
            );
          case "result": {
            const text = stripActions(p.text ?? "");
            if (!text) return null;
            return (
              <div key={e.seq} className="chat-row is-xiaoci">
                <Hedgehog mood="idle" size={32} animate={false} className="chat-avatar" />
                <div className="chat-bubble is-md"><Md text={text} /><Contribute text={text} source={"小刺回复 · " + e.at} /><span className="chat-time">{relTime(e.at)}</span></div>
              </div>
            );
          }
          case "assistant_actions": {
            // Dispatched notes still on the board get a live card; everything else stays a one-line record.
            const cards = (p.notes ?? []).map((id) => byId.get(id)).filter((n): n is Note => !!n);
            const carded = new Set(cards.map((n) => n.id));
            const lines = (p.applied ?? []).filter((a) => ![...carded].some((id) => a.includes(`（${id}）`)));
            return (
              <div key={e.seq} className="chat-dispatch">
                {p.goal && <GoalPanel goal={p.goal} notes={notes} busy={false} peek={onPeek}/>}
                {cards.length > 0 && (
                  <div className="handoff-list">
                    {cards.map((n) => <HandoffCard key={n.id} n={n} onPeek={onPeek} selected={peek === n.task_id} />)}
                  </div>
                )}
                {!p.goal && (lines.length > 0 || (p.errors ?? []).length > 0) && (
                  <ul className="chat-actions">
                    {lines.map((a, i) => <li key={i}><ClipboardList size={12} /> {a}</li>)}
                    {(p.errors ?? []).map((a, i) => <li key={`e${i}`} className="is-error"><AlertTriangle size={12} /> {a}</li>)}
                  </ul>
                )}
              </div>
            );
          }
          case "supervision": {
            const lines = p.lines ?? [];
            const isOpen = open[e.seq];
            return (
              <div key={e.seq} className="chat-supervision">
                <button onClick={() => setOpen((o) => ({ ...o, [e.seq]: !o[e.seq] }))} aria-expanded={!!isOpen}>
                  {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />} 进度更新 · {lines.length} 项任务 · {relTime(e.at)}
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
 * 逐条验收，有事才找你。对话、进度和分工独立查看。
 */
/** "3 项进行中 · 1 项待你处理" above the composer; opens into the list of live agents. */
function RunningTray({ notes, onPeek, peek }: { notes: Note[]; onPeek: (id: string) => void; peek: string | null }) {
  const [open, setOpen] = useState(false);
  const live = notes.filter((n) => n.state !== "closed" && n.task_id).map(noteItem)
    .filter((a) => isLiveAgent(a.state) || a.state === "review")
    .sort((a, b) => Number(b.state === "needs") - Number(a.state === "needs"));
  if (!live.length) return null;
  const needs = live.filter((a) => a.state === "needs").length;
  const working = live.filter((a) => a.state === "working" || a.state === "queued").length;
  const review = live.length - needs - working;
  const head = [working && `${working} 项进行中`, needs && `${needs} 项待你处理`, review && `${review} 项待验收`].filter(Boolean).join(" · ");
  return (
    <div className={`run-tray${open ? " is-open" : ""}`}>
      <button className="run-tray-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <StatusMark state={needs ? "needs" : working ? "working" : "review"} />
        <span>{head}</span>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
      {open && (
        <div className="run-tray-list">
          {live.map((a) => <AgentRow key={a.id} a={a} onOpen={onPeek} selected={peek === a.id} />)}
        </div>
      )}
    </div>
  );
}

const submission = assistantSubmissions.chat;

type StrandedDraft = { key: string; text: string };
let rememberedStranded: StrandedDraft | null = null;
let lastKnownMainId = "";

function topicSummary(raw?: string, max = 42) {
  const line = (raw ?? "").replace(/\r/g, "").split("\n").map(s => s.replace(/^#+\s*/, "").trim()).find(Boolean) ?? "";
  if (!line) return "";
  return line.length > max ? line.slice(0, max - 1) + "…" : line;
}

async function readTopic(id: string) {
  const lines: Line[] = [];
  let after = 0;
  while (true) {
    const batch = await api.taskEvents(id, after);
    for (const e of batch) {
      if (!["user", "result", "error"].includes(e.type)) continue;
      const raw = e.payload.text || "";
      const text = e.type === "result" ? stripActions(raw) : raw.trim();
      if (!text) continue;
      lines.push({
        author: e.type === "user" ? "我" : e.type === "error" ? "错误" : "小刺",
        kind: e.type === "user" ? "user" : e.type === "error" ? "error" : "assistant",
        text,
        at: e.at ? new Date(e.at).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : undefined,
      });
    }
    if (batch.length < 500) return lines;
    const next = batch[batch.length - 1].seq;
    if (next <= after) return lines;
    after = next;
  }
}

export function AssistantPage({ onCountsChanged, onPeek, peek, resume }: {
  resume?: boolean;
  onCountsChanged?: () => void;
  /** open an agent's live session in the side panel */
  onPeek: (id: string) => void;
  peek: string | null;
}) {
  const [state, setState] = useState<AssistantState | null>(null);
  const [events, setEvents] = useState<TaskEvent[]>([]);
  const [disabled, setDisabled] = useState("");
  const [view, setView] = useState<"current" | "new" | null>(resume ? "current" : null);
  const viewRef = useRef(view);
  viewRef.current = view;
  useEffect(() => {
    if (resume) setView("current");
  }, [resume]);

  const hasTopics = state?.can_start_topic !== undefined;
  // Decouple editing view from live eligibility so background updates never yank an active new-topic draft.
  const editingNew = !state?.main || (hasTopics && (view === "new" || (view === null && !!state?.can_start_topic)));
  const newTopicBlocked = !!state?.main && view === "new" && state.can_start_topic === false;
  const fresh = !!state?.main && editingNew && !!state?.can_start_topic;
  const blank = !state?.main || editingNew;
  const currentDraftKey = state?.main ? "assistant-" + state.main.id : "";
  const draftKey = blank ? "assistant-new" : currentDraftKey;
  const [text, setText] = useSessionDraft(draftKey);
  const [newDraft] = useSessionDraft("assistant-new");
  const [currentDraft] = useSessionDraft(currentDraftKey);
  const [stranded, setStranded] = useState<StrandedDraft | null>(() => rememberedStranded);
  const [modeDraft, chooseGoal] = useSessionDraft(draftKey + "-goal");
  const goalMode = modeDraft as GoalMode | "";
  const [limitDraft, saveLimit] = useSessionDraft(draftKey + "-limit");
  const limit = Number(limitDraft) || 12;
  const setLimit = (value: number) => saveLimit(String(value));
  const goal = state?.main?.team?.goal;
  const openGoal = goal?.state === "active" || goal?.state === "paused";
  const sending = useSyncExternalStore(submission.subscribe, submission.pending);
  const { accepted, error: sendError } = useSyncExternalStore(submission.subscribe, submission.snapshot);
  const [replyTo, setReplyTo] = useSessionDraft(draftKey + "-reply");
  const newGoal = !openGoal && !replyTo && !isMock() ? goalMode : "";
  const models = useAssistantModels(state, sending, "chat", editingNew);
  const [err, setErr] = useState("");
  const [handoffing, setHandoffing] = useState(false);
  const handoffLock = useRef(false);
  const [tab, setTab] = useState<"chat" | "wall" | "team">("chat");
  const mainRef = useRef<string>("");
  const seqRef = useRef(0);
  const draft = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDetailsElement>(null);

  const request = useRef(0);
  const load = useCallback(async () => {
    const seq = ++request.current;
    try {
      const s = await api.assistant();
      if (seq !== request.current) return;
      const prevMain = mainRef.current || lastKnownMainId;
      const id = s.main?.id ?? "";
      if (prevMain && id && prevMain !== id) {
        const oldDraft = readSessionDraft("assistant-" + prevMain);
        if (oldDraft.trim()) {
          rememberedStranded = { key: "assistant-" + prevMain, text: oldDraft };
          setStranded(rememberedStranded);
        }
      }
      if (id) lastKnownMainId = id;
      let effective = viewRef.current;
      if (s.main && effective === null) {
        effective = s.can_start_topic ? "new" : "current";
        setView(effective);
      } else if (s.main && s.can_start_topic === undefined && effective === "new") {
        effective = "current";
        setView("current");
      }
      setState(s); setDisabled("");
      if (id !== mainRef.current) { mainRef.current = id; seqRef.current = 0; setEvents([]); }
      if (!id) return;
      if (s.can_start_topic !== undefined && effective === "new") return;
      await api.taskEvents(id, seqRef.current).then((evs) => {
        if (seq !== request.current || !evs.length || mainRef.current !== id) return;
        seqRef.current = Math.max(seqRef.current, evs[evs.length - 1].seq);
        // Overlapping loads (StrictMode, SSE + poll) can return the same events: keep each seq once.
        setEvents((cur) => {
          const last = cur.length ? cur[cur.length - 1].seq : 0;
          return [...cur, ...evs.filter((e) => e.seq > last)];
        });
      });
    } catch (e) {
      if (seq === request.current) setDisabled((e as Error).message);
    }
  }, [view]);

  const refresh = useRef(load);
  refresh.current = load;
  useEffect(() => {
    load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = subscribe(() => { clearTimeout(timer); timer = setTimeout(() => refresh.current(), 300); });
    const poll = setInterval(() => refresh.current(), isMock() ? 1500 : 15_000);
    return () => { request.current++; clearTimeout(timer); unsub(); clearInterval(poll); };
  }, [load]);

  useEffect(() => {
    const closeMore = (e: MouseEvent) => {
      if (moreRef.current?.open && e.target instanceof Node && !moreRef.current.contains(e.target)) {
        moreRef.current.open = false;
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && moreRef.current?.open) {
        moreRef.current.open = false;
        moreRef.current.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("mousedown", closeMore);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", closeMore);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [events.length, state?.busy, blank]);

  const questions = state?.main?.team?.questions ?? {};
  useEffect(() => {
    if (!state?.busy || state.ticket || state.runtime === "agy" || state.main?.pending_approvals) return;
    const timer = setTimeout(() => refresh.current(), 2000);
    return () => clearTimeout(timer);
  }, [state]);
  useEffect(() => {
    if (!accepted) return;
    setView("current");
    submission.dismiss();
    void load();
  }, [accepted, load]);
  useEffect(() => {
    if (!sendError) return;
    void refresh.current();
  }, [sendError]);
  const staleReply = !!state && !!replyTo && !questions[replyTo];
  const openCount = state?.notes.filter(n => n.state !== "closed").length ?? 0;
  const goalIssue = openCount ? "请先处理未完成的任务" : "";
  const reviewIssue = state?.review_issue || "";
  const blocked = newGoal && (goalIssue || (newGoal !== "focus" && reviewIssue));
  const canStartReason = state?.can_start_topic === false
    ? (state.busy ? "小刺正在回复，本轮结束后可开新话题"
      : openGoal ? "持续目标进行中，结束后可开新话题"
      : state.approvals?.length ? "有操作等你批准，处理完后可开新话题"
      : Object.keys(questions).length ? "有待答问题，回复后可开新话题"
      : "当前对话还有工作待处理，稍后可开新话题")
    : "";
  const send = (mode?: "steer" | "background") => {
    const t = text.trim();
    if (!t || sending || blocked || staleReply || models.incomplete || goal?.state === "paused" || newTopicBlocked) return;
    setErr("");
    void submission.run(
      () => models.send(t, mode, replyTo || undefined, newGoal || undefined, newGoal ? limit : undefined),
      () => { setText(""); setReplyTo(""); chooseGoal(""); },
    );
  };
  const handoff = () => {
    if (handoffLock.current || sending || state?.busy || openGoal) return;
    const prompt = text.trim()
      ? "交接并继续当前对话？小刺会归档原对话，携带最后回复和未完成任务立即开启新会话。输入框中的未发送草稿会保留供找回。"
      : "交接并继续当前对话？小刺会归档原对话，携带最后回复和未完成任务立即开启新会话，并立即汇报进度。";
    if (!confirm(prompt)) return;
    handoffLock.current = true;
    setHandoffing(true);
    setErr("");
    if (moreRef.current) moreRef.current.open = false;
    api.handoff()
      .then(() => load())
      .catch((e) => setErr((e as Error).message))
      .finally(() => { handoffLock.current = false; setHandoffing(false); });
  };
  const changed = () => { load(); onCountsChanged?.(); };

  const m = mood(state);
  const notes = state?.notes ?? [];
  const needs = notes.filter((n) => column(n) === "needs").length;
  const ready = models.available ?? false;
  const lastTitle = topicSummary(state?.main?.instruction);
  const sendLabel = newGoal ? "启动目标" : state?.busy ? "排到下一轮" : fresh ? "发送并开始新话题" : "发送到当前对话";
  function showCurrent() {
    setView("current");
    setTab("chat");
    requestAnimationFrame(() => draft.current?.focus());
  }
  function restoreStranded() {
    if (!stranded) return;
    setText(text.trim() ? `${text}\n\n${stranded.text}` : stranded.text);
    clearSessionDraft(stranded.key);
    rememberedStranded = null;
    setStranded(null);
    requestAnimationFrame(() => draft.current?.focus());
  }
  function discardStranded() {
    if (!stranded) return;
    clearSessionDraft(stranded.key);
    rememberedStranded = null;
    setStranded(null);
  }

  return (
    <div className="page assistant">
      <header className="page-head assistant-head">
        <div className="page-title-row">
          <Hedgehog mood={m.mood} size={64} label={m.line} className="assistant-hh" />
          <div className="assistant-title">
            <h1>小刺
              {isMock() && <span className="mock-tag" title="后端未连接，正在展示示例数据">示例数据</span>}</h1>
            <div className="assistant-line">{disabled || m.line}</div>
          </div>
          <span className="page-title-actions">
            <Contribute quiet />
          </span>
        </div>
        <ViewTabs<"chat" | "wall" | "team"> className="tabs assistant-tabs" label="小刺" value={tab} onChange={setTab}
          items={[
            { key: "chat", panel: "assistant-chat", label: "对话" },
            { key: "wall", panel: "assistant-work", label: <>任务进度
              {openCount > 0 && <span className="tab-count">{openCount}</span>}
              {needs > 0 && <span className="tab-dot" aria-label={`${needs} 项待你处理`} />}
            </> },
            { key: "team", panel: "assistant-team", label: "团队分工" },
          ]}/>
      </header>

      <div className="assistant-body">
        <section className="assistant-chat" id="assistant-chat" role="tabpanel" aria-labelledby="assistant-chat-tab" hidden={tab !== "chat"}>
          {state?.main && <div className="topic-toolbar">
            <div className="topic-head">
              <strong className={`topic-mode${blank ? " is-new" : ""}`}>{blank ? "新话题" : "当前对话"}</strong>
              {!blank && lastTitle && <span className="topic-title" title={lastTitle}>{lastTitle}</span>}
            </div>
            <div className="topic-actions">
              {!blank && hasTopics && <button type="button" className="topic-btn" disabled={sending || !state.can_start_topic}
                aria-describedby={canStartReason ? "new-topic-reason" : undefined}
                title={canStartReason || "开启全新上下文，旧对话自动归档"} onClick={() => {
                  setView("new");
                  requestAnimationFrame(() => draft.current?.focus());
                }}>
                <Plus size={15} aria-hidden /><span>新话题</span>
                {newDraft.trim() && <span className="topic-draft-tag">草稿</span>}
              </button>}
              {hasTopics && <TopicHistory current={state.main.id} viewingCurrent={!blank} resume={showCurrent}
                list={() => req<Topic[]>("/api/assistant/topics")} read={readTopic}/>}
              {!blank && (state.suggest_handoff ? (
                <button type="button" className="topic-btn is-hint" onClick={handoff} disabled={sending || handoffing || state.busy || openGoal}
                  title="保留最后回复和未完成任务，归档旧对话并立即开启新会话">
                  <RefreshCw size={14} aria-hidden /><span>{handoffing ? "交接中…" : "建议交接并继续"}</span>
                </button>
              ) : (
                <details className="topic-more" ref={moreRef}>
                  <summary aria-label="更多对话操作" title="更多对话操作"><Ellipsis size={16} aria-hidden /></summary>
                  <div className="topic-more-menu">
                    <p>携带最后回复和未完成任务，归档原对话并立即开启新会话。</p>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={handoff} disabled={sending || handoffing || state.busy || openGoal}>
                      <RefreshCw size={13} aria-hidden />{handoffing ? "交接中…" : "交接并继续"}
                    </button>
                  </div>
                </details>
              ))}
            </div>
            {!blank && canStartReason && <div className="topic-hint" id="new-topic-reason">{canStartReason}</div>}
          </div>}
          {!blank && goal && (openGoal || !events.some(event => event.payload.goal?.id === goal.id)) && <GoalPanel key={goal.id} goal={goal} notes={notes} busy={!!state?.busy} refresh={changed} error={setErr} peek={onPeek}/>}
          <div className="assistant-scroll" ref={scroller}>
            {!state ? null : !blank ? <Timeline key={state.main?.id} events={events} busy={state.busy} notes={state.notes} onPeek={onPeek} peek={peek} /> : (
              <div className="assistant-empty">
                <Hedgehog mood={m.mood} size={82} />
                <h2>{state.main ? "开始新话题" : "有什么交给我？"}</h2>
                <p>{state.main
                  ? `发送后开启全新上下文，旧对话自动归档到「历史对话」；长期记忆${notes.some(n => n.state !== "closed") ? "与未完成的任务会继续跟进" : "会保留"}。`
                  : "可以直接问我，也可以让我安排和跟进任务。"}</p>
                {state.main && <button type="button" className="topic-resume" disabled={sending} onClick={showCurrent}>
                  <span className="topic-resume-top">
                    <span>继续上次对话</span>
                    {currentDraft.trim() && <span className="topic-draft-tag">有未发送草稿</span>}
                    <ChevronRight size={15} aria-hidden />
                  </span>
                  <span className="topic-resume-sub">
                    {lastTitle || "查看上次对话记录"}{state.main.updated_at ? ` · 更新于 ${relTime(state.main.updated_at)}` : ""}
                  </span>
                </button>}
              </div>
            )}
          </div>
          <RunningTray notes={notes} onPeek={onPeek} peek={peek} />
          {(!!state?.approvals?.length || !!Object.keys(questions).length) && <div className="assistant-decisions">
            {state?.approvals?.map(a => <ApprovalCard key={a.id} approval={a} onDecided={changed}
              ev={{ type: "approval", seq: 0, at: a.created_at, payload: { id: a.id, tool: a.tool, input: a.input, reason: a.reason, expires_at: a.expires_at } }} />)}
            {Object.entries(questions).map(([id, q]) => <div className="assistant-question" key={id}>
              <span>{q}</span>
              <button type="button" className="btn btn-quiet" disabled={sending} aria-pressed={replyTo === id}
                onClick={() => { setReplyTo(replyTo === id ? "" : id); draft.current?.focus(); }}>
                {replyTo === id ? "取消回复" : "回复问题"}
              </button>
            </div>)}
          </div>}
          {newTopicBlocked && <div className="topic-notice is-warn" role="status">
            <span>{canStartReason || "当前对话有新动态，暂时不能开启新话题"}。你的新话题草稿已保留，未自动发送。</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={showCurrent}>查看当前对话</button>
          </div>}
          {!newTopicBlocked && fresh && currentDraft.trim() && <div className="topic-notice" role="status">
            <span>上次对话还有未发送草稿；发送新话题后旧对话将归档，原草稿仍可找回。</span>
            <button type="button" className="btn btn-quiet btn-sm" onClick={showCurrent}>切回查看</button>
          </div>}
          {stranded && <div className="topic-notice" role="status">
            <span>上一个对话有未发送草稿（已保留，未自动发送）：「{topicSummary(stranded.text, 36)}」</span>
            <div className="topic-notice-actions">
              <button type="button" className="btn btn-ghost btn-sm" onClick={restoreStranded}>填入输入框</button>
              <button type="button" className="btn btn-quiet btn-sm" onClick={discardStranded}>丢弃</button>
            </div>
          </div>}
          {!isMock() && <div className="goal-tools goal-row">
            {!openGoal && !replyTo && <GoalPicker goalIssue={goalIssue} reviewIssue={reviewIssue} mode={goalMode} choose={chooseGoal} limit={limit} setLimit={setLimit} disabled={sending || !!state?.busy || newTopicBlocked}/>}
            {!sending && <VoiceDraft append={phrase => { setText(text + phrase); draft.current?.focus(); }} error={setErr}/>}
          </div>}
          <div className={`composer assistant-composer${!ready ? " is-disabled" : ""}`}>
            <textarea ref={draft} rows={1} value={text} readOnly={sending} title="Enter 发送，Shift+Enter 换行" disabled={!ready && !isMock()}
              placeholder={!ready && !isMock() ? `小刺还不能工作：${state?.agent_reason || "没有可用的 Agent"}` : newTopicBlocked ? "当前对话有工作待处理，草稿已保留（请先查看当前对话）" : replyTo ? "回答选中的问题，其他工作继续执行" : state?.busy ? "回车排到下一轮，独立任务可交给后台" : fresh ? "开始新话题…" : "继续当前对话，跟小刺说要办什么…"}
              onChange={e => { if (!sending) { submission.dismiss(); setText(e.target.value); } }}
              onKeyDown={e => sendOnEnter(e, send)} />
            {err && <span className="composer-err">{err}</span>}
            <button className="btn btn-primary" onClick={() => send()} aria-disabled={sending} disabled={!sending && (!text.trim() || !!blocked || staleReply || models.incomplete || goal?.state === "paused" || newTopicBlocked)} aria-label={sendLabel} title={sendLabel}>
              {state?.busy ? <CornerDownLeft size={14} /> : <ArrowUp size={18} />}
            </button>
            {sending && <span className="assistant-models" role="status">正在发送给小刺…</span>}
            {sendError && <span className="assistant-models" role="alert">发送未确认，草稿已保留。请先核对对话再重试。{sendError}</span>}
            {goal?.state === "paused" && !blank && <span className="assistant-models" role="status">目标已暂停，请先继续或退出目标后再发送。</span>}
            {models.picker}
            {!blank && state?.main && !models.switching && !isMock() && !replyTo && !newGoal && goal?.state !== "paused" && <div className="assistant-dispatch">
              {state.ticket && <button type="button" aria-disabled={sending} disabled={!text.trim()} onClick={() => send("steer")}
                title="使用当前回合的模型，交由原生会话处理">追加到本轮</button>}
              {!openGoal && <button type="button" aria-disabled={sending} disabled={!text.trim() || models.incomplete} onClick={() => send("background")}
                title="新建独立任务，只发送输入框中的内容，结束后向小刺回报">交给后台</button>}
              {state.busy && <span>{state.approvals?.length ? "本轮等你批准，后台可继续工作" : "回车排队"}{state.queued ? " · 等待 " + state.queued + " 条" : ""}</span>}
            </div>}
            {staleReply && <button disabled={sending} className="assistant-exit-reply" onClick={() => setReplyTo("")}>问题已处理，退出回复</button>}
          </div>
        </section>
        <section className="assistant-wall" id="assistant-work" role="tabpanel" aria-labelledby="assistant-work-tab" hidden={tab !== "wall"}>
          <Wall notes={notes} onPeek={onPeek} onChanged={changed} />
        </section>
        <section className="assistant-wall" id="assistant-team" role="tabpanel" aria-labelledby="assistant-team-tab" hidden={tab !== "team"}>
          <div className="role-board">
            <div className="wall-title">后台分工角色 <span>{state?.roles?.length ?? 0}</span>
              <a href="#/agents?tab=resident">配置角色</a>
            </div>
            <p>这些角色由小刺在后台按职责派活与复核，不在这里单独私聊；有需求直接在「对话」里告诉小刺。</p>
            {disabled ? <p className="notice" role="alert">未能读取后台分工角色：{disabled}</p>
              : !state ? <p>正在读取后台分工角色…</p>
              : !state.roles?.length ? <p>还没有配置后台分工角色。可前往「配置角色」添加，或直接回到「对话」让小刺单人处理。</p>
              : <>
                {reviewIssue && <p className="notice">{reviewIssue}。团队复核和双方案比选暂不可用。</p>}
                {goalIssue && <p>{goalIssue}，再起草协作任务。</p>}
                {state.roles.map((role) => {
                  const assigned = notes.filter((note) => note.role_id === role.id && note.state !== "closed");
                  return <div className="role-seat" key={role.id}>
                    <details><summary>{role.name} · {role.kind === "reviewer" ? "只读复核" : "执行"}
                      <span>{!role.available ? "暂不可用" : assigned.length ? `负责 ${assigned.length} 项` : "可由小刺派活"}</span>
                    </summary><p>{role.agent} · {role.brief}</p></details>
                    {assigned.map((note) => <button key={note.id} disabled={!note.task_id} onClick={() => onPeek(note.task_id)}>
                      查看过程 · {AGENT_STATE[noteAgentState(note)].label} · {note.agent_title.startsWith(role.name + " · ") && `${note.agent_title.slice(role.name.length + 3)} · `}{note.title}
                      {note.review_of && ` → ${notes.find((item) => item.id === note.review_of)?.title ?? note.review_of}`}
                    </button>)}
                  </div>;
                })}
                {!openGoal && <>
                  <button type="button" className="btn btn-ghost btn-sm" disabled={!!reviewIssue || !!goalIssue || !!text.trim() || !!replyTo || sending || state.busy}
                    onClick={() => { chooseGoal("team"); setText("请按团队职责分工，独立任务并行，交付后安排独立复核。目标是"); setTab("chat"); requestAnimationFrame(() => draft.current?.focus()); }}>起草协作任务</button>
                  {!reviewIssue && !goalIssue && !!text.trim() && <p className="role-hint">当前对话输入框已有未发送草稿，请先清空或发送后再套用协作模板。</p>}
                </>}
              </>}
          </div>
        </section>
      </div>
    </div>
  );
}
