import { PairingLink } from "../packages/desk";
import { turnProgress } from "../packages/topics/progress";
import {
  RecoveryBanner,
  ViewTabs,
  describeFailure,
  isUncertainFailure,
  isWorkDisabledError,
  uncertainSubmits,
  useRecoveryFocus,
  useUncertainSubmit,
} from "../packages/controls";
import { TopicHistory, type Line, type Topic } from "../packages/topics";
import { sendOnEnter } from "../packages/composer";
import { useSessionDraft } from "../lib/useSessionDraft";
import { ApprovalCard } from "./TaskDetail";
import { RUNTIME_LABEL } from "../lib/task";
import { assistantSubmissions, useAssistantModels } from "./AssistantModels";
import { Contribute } from "./Knowledge";
import { AlertTriangle, Check, ChevronDown, ChevronRight, CircleDashed, ClipboardList, CornerDownLeft, RefreshCw, ArrowUp, Plus, ShieldAlert, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, isMock, req, subscribe } from "../api";
import { Hedgehog, type HedgehogMood } from "../hedgehog/Hedgehog";
import { activityLine, elapsed, isLiveAgent, noteAgentState, AGENT_STATE } from "../lib/agents";
import { Md } from "../lib/md";
import { relTime } from "../lib/time";
import { useNow } from "../lib/useNow";
import type { AssistantState, GoalMode, Note, TaskEvent } from "../types";
import { GoalPicker } from "../packages/goal";
import { VoiceDraft } from "../packages/voice-draft";
import { AssistantProgress } from "./AssistantProgress";
import { AssistantTeam } from "./AssistantTeam";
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

function ReplyProgress({ events, state }: { events: TaskEvent[]; state: AssistantState }) {
  const now = useNow(true);
  const { text, label, count } = turnProgress(events, state.preview);
  const waiting = !!state.approvals?.length;
  const queued = state.main?.status === "queued";
  const line = waiting ? "等你批准操作" : queued ? "正在排队" : label;
  const duration = queued ? "" : elapsed(state.main?.turn_at, now);
  return <div className="chat-bubble reply-progress">
    {text && <Md text={text}/>}
    <small role="status">{line}{count > 0 && ` · 已调用工具 ${count} 次`}{duration && <span aria-hidden="true"> · {duration}</span>}</small>
  </div>;
}

function Timeline({ events, state, notes, onPeek, peek }: { events: TaskEvent[]; state: AssistantState; notes: Note[]; onPeek: (id: string) => void; peek: string | null }) {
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
                <div className="chat-bubble"><Md text={p.text ?? ""} fallback={p.text ?? ""}/>{(p.runtime || p.model || p.effort) && <span className="chat-queued">{[p.runtime && RUNTIME_LABEL[p.runtime], p.model, p.effort].filter(Boolean).join(" · ")}</span>}{p.queued && <span className="chat-queued">已排队</span>}{p.mode && <span className="chat-queued">{p.mode === "steer" ? "已追加" : "后台执行"}</span>}</div>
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
                {p.goal && <AssistantProgress goal={p.goal} notes={notes} peek={onPeek}/>}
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
      {state.busy && (
        <div className="chat-row is-xiaoci">
          <Hedgehog mood="thinking" size={32} className="chat-avatar" />
          <ReplyProgress events={events} state={state} />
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

async function readTopic(id: string) {
  const lines: Line[] = [];
  let after = 0;
  while (true) {
    const batch = await api.taskEvents(id, after);
    for (const e of batch) {
      if (!["user", "result", "error"].includes(e.type)) continue;
      const text = e.payload.text || "";
      lines.push({ type: e.type, author: e.type === "user" ? "我" : e.type === "error" ? "错误" : "小刺",
        text: e.type === "result" ? stripActions(text) : text });
    }
    if (batch.length < 500) return lines;
    after = batch[batch.length - 1].seq;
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
  const [loadErr, setLoadErr] = useState("");
  const [eventsErr, setEventsErr] = useState("");
  const [workOff, setWorkOff] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [view, setView] = useState<"current" | "new" | null>(resume ? "current" : null);
  const fresh = !!state?.can_start_topic && view !== "current";
  const blank = !state?.main || fresh;
  // Isolate all 4 draft keys while state is unknown so assistant-new drafts stay intact across 500s.
  const draftKey = !state ? "assistant-loading" : blank ? "assistant-new" : "assistant-" + state.main?.id;
  const [text, setText, textRev] = useSessionDraft(draftKey);
  const [modeDraft, chooseGoal, modeRev] = useSessionDraft(draftKey + "-goal");
  const goalMode = modeDraft as GoalMode | "";
  const [limitDraft, saveLimit] = useSessionDraft(draftKey + "-limit");
  const limit = Number(limitDraft) || 12;
  const setLimit = (value: number) => saveLimit(String(value));
  const goal = state?.main?.team?.goal;
  const openGoal = goal?.state === "active" || goal?.state === "paused" || goal?.state === "candidate";
  const sending = useSyncExternalStore(submission.subscribe, submission.pending);
  const { accepted, error: sendError } = useSyncExternalStore(submission.subscribe, submission.snapshot);
  const uncertainChat = useUncertainSubmit("assistant:chat");
  const [replyTo, setReplyTo, replyRev] = useSessionDraft(draftKey + "-reply");
  const newGoal = !openGoal && !replyTo && !isMock() ? goalMode : "";
  const models = useAssistantModels(state, sending, "chat", fresh);
  const [err, setErr] = useState("");
  const [tab, setTab] = useState<"chat" | "wall" | "team">("chat");
  const mainRef = useRef<string>("");
  const seqRef = useRef(0);
  const draft = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const hasBanner = !!(loadErr || eventsErr);
  const recoveryRef = useRecoveryFocus(hasBanner, () => [headingRef.current]);

  const request = useRef(0);
  const inFlight = useRef<Promise<boolean> | null>(null);
  const load = useCallback((force = false): Promise<boolean> => {
    if (!force && inFlight.current) return inFlight.current;
    const seq = ++request.current;
    const p = (async () => {
      let s: AssistantState;
      try {
        s = await api.assistant();
      } catch (e) {
        if (!mounted.current || seq !== request.current) return false;
        const off = isWorkDisabledError(e);
        setWorkOff(off);
        setLoadErr(off ? "" : describeFailure(e));
        return false;
      }
      if (!mounted.current || seq !== request.current) return false;
      if (s.main && (!s.can_start_topic || (mainRef.current && mainRef.current !== s.main.id))) setView("current");
      setState(s);
      setWorkOff(false);
      setLoadErr("");
      const id = s.main?.id ?? "";
      if (id !== mainRef.current) { mainRef.current = id; seqRef.current = 0; setEvents([]); setEventsErr(""); }
      if (!id) { setEventsErr(""); return true; }
      if (s.can_start_topic && view !== "current") { setEventsErr(""); return true; }
      try {
        // Catch up across pages (backend returns up to 500 per page).
        for (let page = 0; page < 20; page++) {
          const batch = await api.taskEvents(id, seqRef.current);
          if (!mounted.current || seq !== request.current || mainRef.current !== id) return false;
          if (batch.length) {
            seqRef.current = Math.max(seqRef.current, batch[batch.length - 1].seq);
            setEvents((cur) => {
              const last = cur.length ? cur[cur.length - 1].seq : 0;
              const freshEvs = batch.filter((e) => e.seq > last);
              return freshEvs.length ? [...cur, ...freshEvs] : cur;
            });
          }
          if (batch.length < 500) break;
        }
        setEventsErr("");
        return true;
      } catch (e) {
        if (!mounted.current || seq !== request.current) return false;
        setEventsErr(describeFailure(e));
        return false;
      }
    })().finally(() => {
      if (inFlight.current === p) inFlight.current = null;
    });
    inFlight.current = p;
    return p;
  }, [view]);

  const retryLoad = useCallback(() => {
    if (retrying) return;
    setRetrying(true);
    let done = false;
    const release = () => {
      if (done || !mounted.current) return;
      done = true;
      setRetrying(false);
    };
    const guard = setTimeout(release, 15_000);
    void load(true).finally(() => {
      clearTimeout(guard);
      release();
    });
  }, [retrying, load]);

  const refresh = useRef(load);
  refresh.current = load;
  useEffect(() => {
    void load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = subscribe(() => {
      if (!timer) timer = setTimeout(() => { timer = undefined; void refresh.current(); }, 150);
    });
    const poll = setInterval(() => { void refresh.current(); }, isMock() ? 1500 : 15_000);
    return () => { request.current++; inFlight.current = null; clearTimeout(timer); unsub(); clearInterval(poll); };
  }, [load]);

  const follow = useRef(true);
  useEffect(() => {
    const el = scroller.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [events.length, state?.preview, state?.busy, blank]);

  const questions = state?.main?.team?.questions ?? {};
  useEffect(() => {
    if (!state?.busy || state.ticket || state.runtime === "agy" || state.main?.pending_approvals) return;
    const timer = setTimeout(() => { void refresh.current(); }, 2000);
    return () => clearTimeout(timer);
  }, [state]);
  useEffect(() => {
    if (!accepted) return;
    setView("current");
    submission.dismiss();
    void load(true);
  }, [accepted, load]);
  const staleReply = !!state && !!replyTo && !questions[replyTo];
  const openCount = state?.notes.filter(n => n.state !== "closed").length ?? 0;
  const goalIssue = openCount ? "请先处理未完成的任务" : "";
  const reviewIssue = state?.review_issue || "";
  const blocked = newGoal && (goalIssue || (newGoal !== "focus" && reviewIssue));
  const send = (mode?: "steer" | "background") => {
    const t = text.trim();
    if (!state || !t || sending || !!uncertainChat || blocked || staleReply || models.incomplete || goal?.state === "paused") return;
    setErr("");
    follow.current = true;
    const submittedTextRev = textRev;
    const submittedReplyRev = replyRev;
    const submittedModeRev = modeRev;
    let uncertainErr: unknown;
    void submission.run(
      async () => {
        try {
          await models.send(t, mode, replyTo || undefined, newGoal || undefined, newGoal ? limit : undefined);
        } catch (e) {
          if (isUncertainFailure(e)) uncertainErr = e;
          throw e;
        }
      },
      () => {
        uncertainSubmits.clear("assistant:chat");
        setText("", submittedTextRev);
        setReplyTo("", submittedReplyRev);
        chooseGoal("", submittedModeRev);
      },
    ).then(() => {
      if (uncertainErr) {
        uncertainSubmits.set("assistant:chat", { text: t, message: describeFailure(uncertainErr), at: Date.now() });
      }
    });
  };
  const handoff = () => {
    if (!confirm("交接当前对话？小刺会归档原对话，带着最后的回复和未完成任务开启新会话，并立即汇报进度。")) return;
    api.handoff().then(() => load(true)).catch((e) => setErr(describeFailure(e)));
  };
  const changed = () => { void load(true); onCountsChanged?.(); };

  const m = mood(state);
  const notes = state?.notes ?? [];
  const needs = notes.filter((n) => column(n) === "needs").length;
  const ready = !!state && (models.available ?? false);
  const errorLines = [
    loadErr ? `状态：${loadErr}` : "",
    eventsErr ? `对话记录：${eventsErr}` : "",
  ].filter(Boolean);
  const recoveryBanner = hasBanner ? (
    <RecoveryBanner
      bannerRef={recoveryRef}
      className="assistant-recovery"
      compact={!!state}
      title={!state ? "未能读取小刺状态" : loadErr ? "小刺状态未能刷新，已暂停审批操作并保留当前内容" : "对话记录未能刷新，仍显示上次内容"}
      detail={errorLines.length === 1 ? errorLines[0] : "已保留已加载内容与草稿"}
      details={errorLines}
      retrying={retrying}
      onRetry={retryLoad}
    />
  ) : null;
  function showCurrent() {
    setView("current");
    setTab("chat");
    requestAnimationFrame(() => draft.current?.focus());
  }

  return (
    <div className="page assistant">
      <header className="page-head assistant-head">
        <div className="page-title-row">
          <Hedgehog mood={m.mood} size={64} label={m.line} className="assistant-hh" />
          <div className="assistant-title">
            <h1 ref={headingRef}>小刺
              {isMock() && <span className="mock-tag" title="后端未连接，正在展示示例数据">示例数据</span>}</h1>
            <div className="assistant-line">{workOff ? "还没有启用 Agent 协同" : !state && loadErr ? "暂时无法读取小刺状态" : m.line}</div>
          </div>
          <span className="page-title-actions">
            <Contribute />
            {tab === "chat" && !blank && state?.main && (
              <button className={`btn ${state.suggest_handoff ? "btn-ghost is-hint" : "btn-quiet"}`} onClick={handoff} disabled={sending || state.busy || openGoal}
                aria-label="交接对话" title="保留上次回复和未完成任务，转到新会话继续">
                <RefreshCw size={13} /> <span className="btn-label">{state.suggest_handoff ? "建议交接" : "交接对话"}</span>
              </button>
            )}
          </span>
          <PairingLink/>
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
            <strong>{blank ? "新话题" : "当前对话"}</strong>
            {!blank && state.can_start_topic && <button disabled={sending} onClick={() => {
              setView("new"); draft.current?.focus();
            }}><Plus size={16}/>新话题</button>}
            {state.can_start_topic !== undefined && <TopicHistory current={state.main.id} resume={showCurrent}
              list={() => req<Topic[]>("/api/assistant/topics")} read={readTopic}
              renderLine={line => line.type === "error" ? <p>{line.text}</p> :
                <Md text={line.text} fallback={line.type === "user" ? <p>{line.text}</p> : undefined}/>}/>}
          </div>}
          {tab === "chat" && recoveryBanner}
          {!blank && goal && (openGoal || !events.some(event => event.payload.goal?.id === goal.id)) && <AssistantProgress key={goal.id} goal={goal} notes={notes} busy={!!state?.busy} refresh={changed} peek={onPeek}/>}
          <div className="assistant-scroll" ref={scroller} onScroll={e => {
            const el = e.currentTarget;
            follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
          }}>
            {workOff ? (
              <div className="assistant-empty">
                <Hedgehog mood="idle" size={72} />
                <h2>还没有启用 Agent 协同</h2>
                <p>在 config.yaml 配置 node 并重启服务后即可与小刺对话。</p>
              </div>
            ) : !state ? (
              !loadErr && <div className="thread-empty">正在读取小刺状态…</div>
            ) : !blank ? (
              events.length === 0 && eventsErr ? <div className="thread-empty">未能加载对话记录，请点上方重试。</div>
                : <Timeline key={state.main?.id} events={events} state={state} notes={state.notes} onPeek={onPeek} peek={peek} />
            ) : (
              <div className="assistant-empty">
                <Hedgehog mood={m.mood} size={82} />
                <h2>有什么交给我？</h2>
                <p>{notes.some(n => n.state !== "closed") ? "我会继续跟进未完成的任务。" : "可以直接问我，也可以让我安排和跟进任务。"}</p>
                {fresh && <button className="btn btn-quiet" disabled={sending} onClick={showCurrent}>继续上次对话 <ChevronRight size={14}/></button>}
              </div>
            )}
          </div>
          <RunningTray notes={notes} onPeek={onPeek} peek={peek} />
          {(!!state?.approvals?.length || !!Object.keys(questions).length) && <div className="assistant-decisions">
            {state?.approvals?.map(a => <ApprovalCard key={a.id} approval={a} approvalState={loadErr ? "error" : "ready"} onRetryApprovals={retryLoad} onDecided={changed}
              ev={{ type: "approval", seq: 0, at: a.created_at, payload: { id: a.id, tool: a.tool, input: a.input, reason: a.reason, expires_at: a.expires_at } }} />)}
            {Object.entries(questions).map(([id, q]) => <div className="assistant-question" key={id}>
              <span>{q}</span>
              <button type="button" className="btn btn-quiet" disabled={sending} aria-pressed={replyTo === id}
                onClick={() => { setReplyTo(replyTo === id ? "" : id); draft.current?.focus(); }}>
                {replyTo === id ? "取消回复" : "回复问题"}
              </button>
            </div>)}
          </div>}
          {!isMock() && !!state && <div className="goal-tools goal-row">
            {!openGoal && !replyTo && <GoalPicker goalIssue={goalIssue} reviewIssue={reviewIssue} mode={goalMode} choose={chooseGoal} limit={limit} setLimit={setLimit} disabled={sending || !!state?.busy || !!uncertainChat}/>}
            {!sending && <VoiceDraft append={phrase => { setText(text + phrase); draft.current?.focus(); }} error={setErr}/>}
          </div>}
          {uncertainChat && (
            <RecoveryBanner
              className="assistant-recovery"
              compact
              title="发送结果未确认，草稿已保留"
              detail={`${uncertainChat.message}。后端暂不支持自动去重，请先刷新核对对话记录再决定是否重发`}
              retryLabel="刷新核对"
              retrying={retrying}
              onRetry={retryLoad}
              secondary={{ label: "确认未收到，允许重发", onClick: () => { uncertainSubmits.clear("assistant:chat"); submission.dismiss(); } }}
            />
          )}
          <div className={`composer assistant-composer${!ready ? " is-disabled" : ""}`}>
            <textarea ref={draft} rows={1} value={text} readOnly={sending || !state} title="Enter 发送，Shift+Enter 换行" disabled={(!ready && !isMock()) || !state}
              placeholder={workOff ? "尚未启用 Agent 协同" : !state ? (loadErr ? "连接恢复后可继续输入，原有草稿已保留…" : "正在读取小刺状态…") : !ready && !isMock() ? `小刺还不能工作：${state?.agent_reason || "没有可用的 Agent"}` : replyTo ? "回答选中的问题，其他工作继续执行" : state?.busy ? "回车排到下一轮，独立任务可交给后台" : fresh ? "开始新话题…" : "跟小刺说要办什么…"}
              onChange={e => { if (!sending && state) { submission.dismiss(); setText(e.target.value); } }}
              onKeyDown={e => sendOnEnter(e, send)} />
            {err && <span className="composer-err">{err}</span>}
            <button className="btn btn-primary" onClick={() => send()} aria-disabled={sending || !!uncertainChat} disabled={!sending && (!state || !text.trim() || !!uncertainChat || !!blocked || staleReply || models.incomplete || goal?.state === "paused")} aria-label="发送" title={newGoal ? "启动目标" : state?.busy ? "排到下一轮" : "发送"}>
              {state?.busy ? <CornerDownLeft size={14} /> : <ArrowUp size={18} />}
            </button>
            {sending && <span className="assistant-models" role="status">正在发送给小刺…</span>}
            {!uncertainChat && sendError && <span className="assistant-models" role="alert">发送未确认，草稿已保留。请先核对对话再重试。{sendError}</span>}
            {models.picker}
            {!blank && state?.main && !models.switching && !isMock() && !replyTo && !newGoal && goal?.state !== "paused" && <div className="assistant-dispatch">
              {state.ticket && <button type="button" aria-disabled={sending || !!uncertainChat} disabled={!text.trim() || !!uncertainChat} onClick={() => send("steer")}
                title="使用当前回合的模型，交由原生会话处理">追加到本轮</button>}
              {!openGoal && <button type="button" aria-disabled={sending || !!uncertainChat} disabled={!text.trim() || !!uncertainChat || models.incomplete} onClick={() => send("background")}
                title="新建独立任务，只发送输入框中的内容，结束后向小刺回报">交给后台</button>}
              {state.busy && <span>{state.approvals?.length ? "本轮等你批准，后台可继续工作" : "回车排队"}{state.queued ? " · 等待 " + state.queued + " 条" : ""}</span>}
            </div>}
            {staleReply && <button disabled={sending} className="assistant-exit-reply" onClick={() => setReplyTo("")}>问题已处理，退出回复</button>}
          </div>
        </section>
        <section className="assistant-wall" id="assistant-work" role="tabpanel" aria-labelledby="assistant-work-tab" hidden={tab !== "wall"}>
          {tab === "wall" && recoveryBanner}
          {!state && (loadErr || workOff) ? null : <Wall notes={notes} onPeek={onPeek} onChanged={changed} />}
        </section>
        <section className="assistant-wall" id="assistant-team" role="tabpanel" aria-labelledby="assistant-team-tab" hidden={tab !== "team"}>
          {tab === "team" && recoveryBanner}
          {!state && (loadErr || workOff) ? null : <>
            <p>执行成员负责完成任务，复核成员独立检查结果。展开成员可查看职责。</p>
            {reviewIssue && <p className="notice">{reviewIssue}。团队复核和双方案比选暂不可用。</p>}
            {goalIssue && <p>{goalIssue}，再起草协作任务。</p>}
            <AssistantTeam roles={state?.roles ?? []} notes={notes} peek={onPeek}
              disabled={!!reviewIssue || !!goalIssue || !!text || !!replyTo || sending || !!state?.busy || !!uncertainChat}
              draft={openGoal ? undefined : () => {
                chooseGoal("team");
                setText("请按团队职责分工，独立任务并行，交付后安排独立复核。目标是");
                setTab("chat");
                requestAnimationFrame(() => draft.current?.focus());
              }}/>
          </>}
        </section>
      </div>
    </div>
  );
}
