import { PairingLink } from "../packages/desk";
import { turnProgress } from "../packages/topics/progress";
import { ViewTabs } from "../packages/controls";
import { TopicHistory, type Line, type Topic } from "../packages/topics";
import { sendOnEnter } from "../packages/composer";
import {
  ASSISTANT_MAIN_PREFIX,
  appendDraft,
  clearDraft,
  clearDraftIfVersion,
  dismissEvictedDrafts,
  getDraftSnapshot,
  moveDraftIfEmpty,
  setDraftValue,
  useOtherDrafts,
  useSessionDraft,
} from "../lib/useSessionDraft";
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

function topicSummary(main?: AssistantState["main"]): string {
  if (!main) return "";
  const raw = (main.title || main.instruction || "").trim().split("\n")[0].trim();
  if (!raw) return "上次对话";
  return raw.length > 48 ? raw.slice(0, 48) + "…" : raw;
}

async function readTopic(id: string) {
  const lines: Line[] = [];
  const seen = new Set<number>();
  let after = 0;
  while (true) {
    const batch = await api.taskEvents(id, after);
    for (const e of batch) {
      if (seen.has(e.seq)) continue;
      seen.add(e.seq);
      if (!["user", "result", "error"].includes(e.type)) continue;
      const raw = e.payload.text || "";
      const text = e.type === "result" ? stripActions(raw) : raw;
      if (e.type === "result" && !text) continue;
      lines.push({
        type: e.type,
        author: e.type === "user" ? "我" : e.type === "error" ? "错误" : "小刺",
        text,
      });
    }
    if (batch.length < 500) return lines;
    const nextAfter = batch[batch.length - 1].seq;
    if (nextAfter <= after) throw new Error("历史记录翻页停滞，请重试");
    after = nextAfter;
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
  const currentMainId = state?.main?.id ?? "";
  const canNew = !!currentMainId && state?.can_start_topic === true;
  const fresh = !!currentMainId && (view === "new" || (view === null && canNew));
  const newTopicBlocked = fresh && !canNew;
  const blank = !state?.main || fresh;

  const newDraftKey = "assistant-new";
  const currentDraftKey = currentMainId ? ASSISTANT_MAIN_PREFIX + currentMainId : newDraftKey;
  const draftKey = blank ? newDraftKey : currentDraftKey;
  const metaScope = blank ? "new" : currentMainId;
  const goalKey = `assistant-meta:${metaScope}:goal`;
  const limitKey = `assistant-meta:${metaScope}:limit`;
  const replyKey = currentMainId ? `assistant-meta:${currentMainId}:reply` : "assistant-meta:none:reply";

  const [text, setText] = useSessionDraft(draftKey);
  const [newDraftText] = useSessionDraft(newDraftKey);
  const [currentDraftText] = useSessionDraft(currentDraftKey);
  const [modeDraft, chooseGoal] = useSessionDraft(goalKey);
  const goalMode = modeDraft as GoalMode | "";
  const [limitDraft, saveLimit] = useSessionDraft(limitKey);
  const limit = Number(limitDraft) || 12;
  const setLimit = (value: number) => saveLimit(String(value));
  const [replyTo, setReplyTo] = useSessionDraft(replyKey);
  const activeReplyTo = !blank ? replyTo : "";

  const goal = state?.main?.team?.goal;
  const openGoal = goal?.state === "active" || goal?.state === "paused" || goal?.state === "candidate";
  const sending = useSyncExternalStore(submission.subscribe, submission.pending);
  const { accepted, error: sendError } = useSyncExternalStore(submission.subscribe, submission.snapshot);
  const newGoal = !openGoal && !activeReplyTo && !isMock() ? goalMode : "";
  const models = useAssistantModels(state, sending, fresh ? "chatNew" : "chatCurrent", fresh && canNew);
  const [err, setErr] = useState("");
  const [tab, setTab] = useState<"chat" | "wall" | "team">("chat");
  const [moveConflict, setMoveConflict] = useState(false);
  const [strandedConflict, setStrandedConflict] = useState<string>("");
  const [copyNote, setCopyNote] = useState<{ key: string; message: string; error?: boolean } | null>(null);
  const [handoffing, setHandoffing] = useState(false);
  const [handoffErr, setHandoffErr] = useState("");
  const [handoffTarget, setHandoffTarget] = useState<{ id: string; title: string } | null>(null);

  const mainRef = useRef<string>("");
  const seqRef = useRef(0);
  const viewRef = useRef(view);
  viewRef.current = view;
  const customNewModelRef = useRef(false);
  customNewModelRef.current = fresh && models.hasCustomChoice;
  const draft = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const handoffDialog = useRef<HTMLDialogElement>(null);
  const handoffTrigger = useRef<HTMLButtonElement>(null);
  const follow = useRef(true);

  const { items: strandedDrafts, evicted: evictedDrafts } = useOtherDrafts(
    ASSISTANT_MAIN_PREFIX,
    currentMainId ? currentDraftKey : "",
  );

  const request = useRef(0);
  const load = useCallback(async () => {
    const seq = ++request.current;
    try {
      const s = await api.assistant();
      if (seq !== request.current) return;
      const prevId = mainRef.current;
      const nextId = s.main?.id ?? "";
      const changedMain = !!prevId && prevId !== nextId;
      const wantsNew = viewRef.current === "new" || (viewRef.current === null && s.can_start_topic === true);
      const hasNewEdits = !!getDraftSnapshot(newDraftKey)?.text.trim() || customNewModelRef.current;
      let nextView = viewRef.current;
      if (s.main) {
        if (changedMain) {
          if (!(wantsNew && s.can_start_topic && hasNewEdits)) nextView = "current";
        } else if (!s.can_start_topic && nextView !== "current") {
          if (!hasNewEdits) nextView = "current";
        }
      }
      if (nextView !== viewRef.current) {
        viewRef.current = nextView;
        setView(nextView);
      }
      setState(s); setDisabled("");
      if (nextId !== mainRef.current) { mainRef.current = nextId; seqRef.current = 0; setEvents([]); }
      if (!nextId) return;
      if (s.can_start_topic && nextView !== "current") return;
      if (nextView === "new" && hasNewEdits) return;
      await api.taskEvents(nextId, seqRef.current).then((evs) => {
        if (seq !== request.current || !evs.length || mainRef.current !== nextId) return;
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
    const unsub = subscribe(() => {
      if (!timer) timer = setTimeout(() => { timer = undefined; refresh.current(); }, 150);
    });
    const poll = setInterval(() => refresh.current(), isMock() ? 1500 : 15_000);
    return () => { request.current++; clearTimeout(timer); unsub(); clearInterval(poll); };
  }, [load]);

  useEffect(() => {
    if (!resume) return;
    follow.current = true;
    setView("current");
  }, [resume]);

  useEffect(() => {
    if (!newTopicBlocked) setMoveConflict(false);
  }, [newTopicBlocked]);

  useEffect(() => {
    const el = scroller.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [events.length, state?.preview, state?.busy, blank]);

  const questions = state?.main?.team?.questions ?? {};
  const hasQuestions = Object.keys(questions).length > 0;
  useEffect(() => {
    if (!state?.busy || state.ticket || state.runtime === "agy" || state.main?.pending_approvals) return;
    const timer = setTimeout(() => refresh.current(), 2000);
    return () => clearTimeout(timer);
  }, [state]);
  useEffect(() => {
    if (!accepted) return;
    follow.current = true;
    setView("current");
    submission.dismiss();
    void load();
  }, [accepted, load]);

  const staleReply = !!state && !!activeReplyTo && !questions[activeReplyTo];
  const openCount = state?.notes.filter(n => n.state !== "closed").length ?? 0;
  const goalIssue = openCount ? "请先处理未完成的任务" : "";
  const reviewIssue = state?.review_issue || "";
  const blocked = !!newGoal && (!!goalIssue || (newGoal !== "focus" && !!reviewIssue));

  const newTopicBlockReason = !state?.main ? "" : state.busy || state.queued
    ? "小刺正在处理当前对话，本轮结束后可开新话题"
    : state.approvals?.length ? "当前对话有待批准操作，请先处理"
    : hasQuestions ? "当前对话有待回答的问题，请先回复"
    : openGoal ? "当前有进行中的目标，结束后可开新话题"
    : "当前对话尚有未完结事项，请先查看当前对话";

  const handoffBlockReason = sending ? "正在发送消息，请稍候"
    : state?.busy ? "小刺正在思考，等本轮结束后再交接"
    : openGoal ? "请先完成或结束当前目标，再交接"
    : hasQuestions ? "还有待回答的问题，请先回复再交接"
    : "";

  const send = (mode?: "steer" | "background") => {
    const t = text.trim();
    if (!t || sending || handoffing || newTopicBlocked || blocked || staleReply || models.incomplete || goal?.state === "paused") return;
    setErr("");
    follow.current = true;
    const sentKey = draftKey;
    const snap = getDraftSnapshot(sentKey);
    const sentReplyKey = activeReplyTo ? replyKey : "";
    const sentGoalKey = newGoal ? goalKey : "";
    void submission.run(
      () => models.send(t, mode, activeReplyTo || undefined, newGoal || undefined, newGoal ? limit : undefined),
      () => {
        if (snap) clearDraftIfVersion(sentKey, snap.version);
        if (sentReplyKey) clearDraft(sentReplyKey);
        if (sentGoalKey) clearDraft(sentGoalKey);
      },
    );
  };

  const openMoreDialog = () => {
    if (!state?.main) return;
    setHandoffErr("");
    setHandoffTarget({ id: state.main.id, title: topicSummary(state.main) });
    handoffDialog.current?.showModal();
  };

  const confirmHandoff = () => {
    if (handoffing || sending || !handoffTarget || !state?.main) return;
    if (state.main.id !== handoffTarget.id || handoffBlockReason) return;
    setHandoffing(true);
    setHandoffErr("");
    api.handoff()
      .then(() => {
        handoffDialog.current?.close();
        follow.current = true;
        setView("current");
        void load();
      })
      .catch((e) => setHandoffErr((e as Error).message))
      .finally(() => setHandoffing(false));
  };

  const changed = () => { load(); onCountsChanged?.(); };

  const m = mood(state);
  const notes = state?.notes ?? [];
  const needs = notes.filter((n) => column(n) === "needs").length;
  const ready = models.available ?? false;

  function showCurrent(focusComposer = true) {
    follow.current = true;
    setView("current");
    setTab("chat");
    setMoveConflict(false);
    if (focusComposer) requestAnimationFrame(() => draft.current?.focus());
  }

  function carryNewDraftToCurrent() {
    if (moveDraftIfEmpty(newDraftKey, currentDraftKey)) {
      showCurrent(true);
      return;
    }
    setMoveConflict(true);
  }

  function appendNewDraftToCurrent() {
    appendDraft(newDraftKey, currentDraftKey);
    showCurrent(true);
  }

  function applyStranded(key: string) {
    if (moveDraftIfEmpty(key, draftKey)) {
      setStrandedConflict("");
      requestAnimationFrame(() => draft.current?.focus());
      return;
    }
    setStrandedConflict(key);
  }

  function copyStranded(key: string, value: string) {
    if (!navigator.clipboard?.writeText) {
      setCopyNote({ key, message: "浏览器不支持自动复制，请手动展开选中复制", error: true });
      return;
    }
    navigator.clipboard.writeText(value)
      .then(() => setCopyNote({ key, message: "已复制到剪贴板" }))
      .catch(() => setCopyNote({ key, message: "复制失败，请手动展开选中复制", error: true }));
  }

  const roles = state?.roles ?? [];
  const teamDraftFresh = fresh && canNew;
  const teamDraftTargetKey = teamDraftFresh ? newDraftKey : currentDraftKey;
  const teamDraftGoalKey = teamDraftFresh ? "assistant-meta:new:goal" : `assistant-meta:${currentMainId}:goal`;
  const teamTargetHasDraft = !!getDraftSnapshot(teamDraftTargetKey)?.text.trim();
  const teamDraftDisabledReason = reviewIssue ? `${reviewIssue}，团队复核暂不可用`
    : goalIssue ? `${goalIssue}，再起草协作任务`
    : hasQuestions ? "当前对话有待回答的问题，请先回复"
    : state?.busy || state?.queued ? "小刺正在处理消息，本轮结束后可起草"
    : teamTargetHasDraft ? "对话输入框中已有未发送草稿，请先发送或清空后再起草"
    : models.incomplete ? "请先补全小刺模型设置"
    : "";

  const handoffTargetChanged = !!handoffTarget && state?.main?.id !== handoffTarget.id;
  const handoffConfirmDisabled = handoffing || sending || !handoffTarget || handoffTargetChanged || !!handoffBlockReason;
  const hasNewDraft = !!newDraftText.trim();
  const hasCurrentDraft = !!currentMainId && !!currentDraftText.trim();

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
            {blank ? (
              <button type="button" disabled={sending} onClick={() => showCurrent(true)}>
                继续当前{hasCurrentDraft && <span className="topic-draft-tag">草稿</span>}
              </button>
            ) : state.can_start_topic !== undefined && (
              <button type="button" disabled={sending || handoffing || !canNew}
                title={!canNew ? newTopicBlockReason : "开启空白新话题（发出第一条消息后归档当前对话）"}
                onClick={() => { setView("new"); requestAnimationFrame(() => draft.current?.focus()); }}>
                <Plus size={16}/>新话题{hasNewDraft && <span className="topic-draft-tag">草稿</span>}
              </button>
            )}
            {state.can_start_topic !== undefined && <TopicHistory current={state.main.id} resume={() => showCurrent(true)}
              list={() => req<Topic[]>("/api/assistant/topics")} read={readTopic}
              renderLine={line => line.type === "error" ? <p>{line.text}</p> :
                <Md text={line.text} fallback={line.type === "user" ? <p>{line.text}</p> : undefined}/>}/>}
            {!blank && (
              <button ref={handoffTrigger} type="button" aria-haspopup="dialog"
                className={state.suggest_handoff ? "is-hint" : undefined}
                aria-label={state.suggest_handoff ? "建议交接 · 对话更多操作" : "对话更多操作"}
                title={state.suggest_handoff ? "当前对话轮次较多，建议交接并继续" : "交接并继续等更多操作"}
                disabled={handoffing}
                onClick={openMoreDialog}>
                {state.suggest_handoff ? <><RefreshCw size={15}/>建议交接</> : <><Ellipsis size={16}/>更多</>}
              </button>
            )}
          </div>}

          {!blank && state?.main && state.can_start_topic === false && (
            <div className="topic-subhint">{newTopicBlockReason}</div>
          )}

          {strandedDrafts.length > 0 && (
            <div className="stranded-bar" role="region" aria-label="旧对话未发送草稿">
              <div className="stranded-head">
                <strong>发现 {strandedDrafts.length} 条旧对话未发送草稿</strong>
                <span>仅保存在当前标签页内存</span>
              </div>
              <ul className="stranded-list">
                {strandedDrafts.map(item => (
                  <li key={item.key} className="stranded-item">
                    <div className="stranded-preview" title={item.text}>{item.text.split("\n")[0]}</div>
                    <div className="stranded-actions">
                      <button type="button" className="btn btn-quiet btn-sm" onClick={() => applyStranded(item.key)}>填入输入框</button>
                      <button type="button" className="btn btn-quiet btn-sm" onClick={() => copyStranded(item.key, item.text)}>复制</button>
                      <button type="button" className="btn btn-quiet btn-sm" onClick={() => { clearDraft(item.key); if (strandedConflict === item.key) setStrandedConflict(""); }}>清除</button>
                    </div>
                    {strandedConflict === item.key && (
                      <div className="stranded-conflict" role="status">
                        <span>当前输入框已有草稿，直接填入会覆盖。</span>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => { appendDraft(item.key, draftKey); setStrandedConflict(""); requestAnimationFrame(() => draft.current?.focus()); }}>追加到末尾</button>
                        <button type="button" className="btn btn-quiet btn-sm" onClick={() => setStrandedConflict("")}>取消</button>
                      </div>
                    )}
                    {copyNote?.key === item.key && (
                      <div className="stranded-note" role={copyNote.error ? "alert" : "status"}>
                        <span>{copyNote.message}</span>
                        {copyNote.error && <pre className="stranded-raw">{item.text}</pre>}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {evictedDrafts > 0 && (
            <div className="topic-notice" role="status">
              <span>旧对话草稿超过 10 条上限，已自动清理较早的 {evictedDrafts} 条。</span>
              <button type="button" className="btn btn-quiet btn-sm" onClick={dismissEvictedDrafts}>知道了</button>
            </div>
          )}

          {!blank && goal && (openGoal || !events.some(event => event.payload.goal?.id === goal.id)) && <GoalPanel key={goal.id} goal={goal} notes={notes} busy={!!state?.busy} refresh={changed} error={setErr} peek={onPeek}/>}
          <div className="assistant-scroll" ref={scroller} onScroll={e => {
            const el = e.currentTarget;
            follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
          }}>
            {!state ? null : !blank ? <Timeline key={state.main?.id} events={events} state={state} notes={state.notes} onPeek={onPeek} peek={peek} /> : (
              <div className="assistant-empty">
                <Hedgehog mood={m.mood} size={82} />
                <h2>{fresh ? "开始新话题" : "有什么交给我？"}</h2>
                <p>{fresh
                  ? "发出第一条消息后才会开启新对话，并将上次对话归档为只读；长期记忆与未完成任务会继续保留。"
                  : notes.some(n => n.state !== "closed") ? "我会继续跟进未完成的任务。" : "可以直接问我，也可以让我安排和跟进任务。"}</p>
                {fresh && state.main && (
                  <div className="assistant-last-topic">
                    <div className="assistant-last-meta">
                      <span>上次对话 · {relTime(state.main.updated_at)}</span>
                      <strong>{topicSummary(state.main)}</strong>
                    </div>
                    <button type="button" className="btn btn-ghost" disabled={sending} onClick={() => showCurrent(true)}>
                      继续上次对话 <ChevronRight size={14}/>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
          <RunningTray notes={notes} onPeek={onPeek} peek={peek} />
          {(!!state?.approvals?.length || hasQuestions) && <div className="assistant-decisions">
            {state?.approvals?.map(a => <ApprovalCard key={a.id} approval={a} onDecided={changed}
              ev={{ type: "approval", seq: 0, at: a.created_at, payload: { id: a.id, tool: a.tool, input: a.input, reason: a.reason, expires_at: a.expires_at } }} />)}
            {Object.entries(questions).map(([id, q]) => <div className="assistant-question" key={id}>
              <span>{q}</span>
              <button type="button" className="btn btn-quiet" disabled={sending} aria-pressed={activeReplyTo === id}
                onClick={() => {
                  const next = replyTo === id ? "" : id;
                  setDraftValue(replyKey, next);
                  if (next) showCurrent(true);
                }}>
                {activeReplyTo === id ? "取消回复" : "回复问题"}
              </button>
            </div>)}
          </div>}

          {newTopicBlocked && (
            <div className="topic-notice is-warn" role="alert">
              <div className="topic-notice-text">
                <strong>暂时无法开启新话题</strong>
                <span>{newTopicBlockReason}。你的草稿已保留在此，不会被静默切走或误发。</span>
              </div>
              <div className="topic-notice-actions">
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => showCurrent(true)}>查看当前对话</button>
                {hasNewDraft && (
                  <button type="button" className="btn btn-quiet btn-sm" onClick={carryNewDraftToCurrent}>带草稿切回当前</button>
                )}
              </div>
              {moveConflict && (
                <div className="topic-notice-conflict">
                  <span>当前对话输入框里已有草稿，是否追加到末尾？</span>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={appendNewDraftToCurrent}>追加到末尾</button>
                  <button type="button" className="btn btn-quiet btn-sm" onClick={() => showCurrent(true)}>不合并，只看当前对话</button>
                </div>
              )}
            </div>
          )}

          {!blank && activeReplyTo && questions[activeReplyTo] && (
            <div className="topic-notice" role="status">
              <div className="topic-notice-text">
                <strong>正在回复问题：{questions[activeReplyTo]}</strong>
                {text.trim() && <span>发送时将把当前输入框草稿作为该问题的回答发出，请核对后再发送。</span>}
              </div>
              <button type="button" className="btn btn-quiet btn-sm" disabled={sending} onClick={() => setReplyTo("")}>取消回复</button>
            </div>
          )}

          {!isMock() && <div className="goal-tools goal-row">
            {!openGoal && !activeReplyTo && <GoalPicker goalIssue={goalIssue} reviewIssue={reviewIssue} mode={goalMode} choose={chooseGoal} limit={limit} setLimit={setLimit} disabled={sending || handoffing || !!state?.busy || newTopicBlocked}/>}
            {!sending && !handoffing && <VoiceDraft scope={`${draftKey}:${sending ? 1 : 0}`} append={phrase => { setText(text + phrase); draft.current?.focus(); }} error={setErr}/>}
          </div>}
          <div className={`composer assistant-composer${!ready ? " is-disabled" : ""}`}>
            <textarea ref={draft} rows={1} value={text} readOnly={sending || handoffing} title="Enter 发送，Shift+Enter 换行" disabled={!ready && !isMock()}
              placeholder={!ready && !isMock() ? `小刺还不能工作：${state?.agent_reason || "没有可用的 Agent"}` : newTopicBlocked ? "暂时不能开启新话题，可保留草稿或切回当前对话…" : activeReplyTo ? "回答选中的问题，其他工作继续执行" : state?.busy ? "回车排到下一轮，独立任务可交给后台" : fresh ? "开始新话题…" : "跟小刺说要办什么…"}
              onChange={e => { if (!sending && !handoffing) { submission.dismiss(); setText(e.target.value); } }}
              onKeyDown={e => sendOnEnter(e, send)} />
            {err && <span className="composer-err">{err}</span>}
            <button className="btn btn-primary" onClick={() => send()} aria-disabled={sending || handoffing} disabled={!sending && (handoffing || newTopicBlocked || !text.trim() || blocked || staleReply || models.incomplete || goal?.state === "paused")} aria-label="发送" title={newTopicBlocked ? newTopicBlockReason : newGoal ? "启动目标" : state?.busy ? "排到下一轮" : "发送"}>
              {state?.busy && !fresh ? <CornerDownLeft size={14} /> : <ArrowUp size={18} />}
            </button>
            {sending && <span className="assistant-models" role="status">正在发送给小刺…</span>}
            {sendError && <span className="assistant-models" role="alert">发送未确认，草稿已保留。请先核对对话再重试。{sendError}</span>}
            {models.picker}
            {!blank && state?.main && !models.switching && !isMock() && !activeReplyTo && !newGoal && goal?.state !== "paused" && <div className="assistant-dispatch">
              {state.ticket && <button type="button" aria-disabled={sending || handoffing} disabled={!text.trim() || handoffing} onClick={() => send("steer")}
                title="使用当前回合的模型，交由原生会话处理">追加到本轮</button>}
              {!openGoal && <button type="button" aria-disabled={sending || handoffing} disabled={!text.trim() || models.incomplete || handoffing} onClick={() => send("background")}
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
            <div className="wall-title">后台分工角色 <span>{roles.length}</span>
              {(!!roles.length || !!disabled) && <a href="#/agents?tab=resident">前往常驻 Agent 配置</a>}
            </div>
            <p>小刺在后台按分工角色派发和复核任务，角色不是聊天联系人。展开角色可查看职责与对应 Agent。</p>
            {disabled ? (
              <p className="notice" role="alert">未能读取后台分工角色：{disabled}</p>
            ) : !roles.length ? (
              <div className="role-empty">
                <p>还没有配置后台分工角色。当前小刺会按默认方式处理或直接派活，不需要联系人即可对话。</p>
                <a className="btn btn-ghost btn-sm" href="#/agents?tab=resident">前往常驻 Agent 配置</a>
              </div>
            ) : <>
              {reviewIssue && <p className="notice">{reviewIssue}。团队复核和双方案比选暂不可用。</p>}
              {!openGoal && teamDraftDisabledReason && <p className="role-constraint">{teamDraftDisabledReason}。</p>}
              {roles.map((role) => {
                const assigned = notes.filter((note) => note.role_id === role.id && note.state !== "closed");
                return <div className="role-seat" key={role.id}>
                  <details><summary>{role.name} · {role.kind === "reviewer" ? "只读复核" : "执行"}
                    <span>{!role.available ? "不可用" : assigned.length ? `${assigned.length} 项` : "待命"}</span>
                  </summary><p>{role.agent} · {role.brief}</p></details>
                  {assigned.map((note) => <button key={note.id} disabled={!note.task_id} onClick={() => onPeek(note.task_id)}>
                    {AGENT_STATE[noteAgentState(note)].label} · {note.agent_title.startsWith(role.name + " · ") && `${note.agent_title.slice(role.name.length + 3)} · `}{note.title}
                    {note.review_of && ` → ${notes.find((item) => item.id === note.review_of)?.title ?? note.review_of}`}
                  </button>)}
                </div>;
              })}
              {!openGoal && <button type="button" className="btn btn-ghost btn-sm"
                disabled={!!teamDraftDisabledReason || sending || handoffing}
                title={teamDraftDisabledReason || undefined}
                onClick={() => {
                  if (teamDraftDisabledReason || sending || handoffing) return;
                  setDraftValue(teamDraftGoalKey, "team");
                  setDraftValue(teamDraftTargetKey, "请按团队职责分工，独立任务并行，交付后安排独立复核。目标是");
                  if (!teamDraftFresh) setView("current");
                  follow.current = true;
                  setTab("chat");
                  requestAnimationFrame(() => draft.current?.focus());
                }}>起草协作任务</button>}
            </>}
          </div>
        </section>
      </div>

      <dialog ref={handoffDialog} className="topic-more-dialog" aria-label="对话更多操作"
        onCancel={e => { if (handoffing) e.preventDefault(); }}
        onMouseDown={e => { if (!handoffing && e.target === e.currentTarget) handoffDialog.current?.close(); }}
        onClose={() => {
          setHandoffTarget(null);
          setHandoffErr("");
          handoffTrigger.current?.focus();
        }}>
        <header>
          <strong>对话更多操作</strong>
          <button type="button" aria-label="关闭" disabled={handoffing} onClick={() => handoffDialog.current?.close()}><X size={18}/></button>
        </header>
        <div className="topic-more-body">
          <h3><RefreshCw size={15}/> 交接并继续</h3>
          <p>归档当前对话，带着最后回复和未完成任务开启新一轮小刺并立即汇报进度；不同于「新话题」的空白上下文。</p>
          {handoffTarget && <div className="topic-more-target">目标对话：<strong>{handoffTarget.title}</strong></div>}
          {handoffTargetChanged && (
            <div className="topic-more-alert" role="alert">当前对话已变化，请关闭窗口核对后再决定是否交接。</div>
          )}
          {!handoffTargetChanged && handoffBlockReason && (
            <div className="topic-more-alert" role="status">{handoffBlockReason}。</div>
          )}
          {handoffErr && <div className="topic-more-alert" role="alert">{handoffErr}</div>}
        </div>
        <footer>
          <button type="button" className="btn btn-quiet" disabled={handoffing} onClick={() => handoffDialog.current?.close()}>取消</button>
          <button type="button" className="btn btn-primary" disabled={handoffConfirmDisabled} onClick={confirmHandoff}>
            {handoffing ? "交接中…" : "确认交接并继续"}
          </button>
        </footer>
      </dialog>
    </div>
  );
}
