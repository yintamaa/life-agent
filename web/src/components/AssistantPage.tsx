import { turnProgress } from "../packages/topics/progress";
import { ViewTabs } from "../packages/controls";
import { TopicHistory, type Line, type Topic } from "../packages/topics";
import { sendOnEnter } from "../packages/composer";
import {
  clearSessionDraftIfMatch,
  clearStrandedEvicted,
  getSessionDraft,
  recordStrandedDraft,
  removeStrandedDraft,
  removeStrandedDraftIfMatch,
  setSessionDraft,
  useSessionDraft,
  useStrandedDrafts,
  type StrandedDraft,
} from "../lib/useSessionDraft";
import { ApprovalCard } from "./TaskDetail";
import { RUNTIME_LABEL } from "../lib/task";
import { assistantSubmissions, useAssistantModels } from "./AssistantModels";
import { Contribute } from "./Knowledge";
import { AlertTriangle, Check, ChevronDown, ChevronRight, CircleDashed, ClipboardList, Copy, CornerDownLeft, RefreshCw, ArrowUp, Plus, ShieldAlert, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, isMock, req, subscribe } from "../api";
import { Hedgehog, type HedgehogMood } from "../hedgehog/Hedgehog";
import { activityLine, elapsed, isLiveAgent, noteAgentState, AGENT_STATE } from "../lib/agents";
import { Md } from "../lib/md";
import { relTime } from "../lib/time";
import { useNow } from "../lib/useNow";
import type { AssistantState, GoalMode, Note, Task, TaskEvent } from "../types";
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
    {text && <div>{text}</div>}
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

function topicPreview(main: Task | null | undefined): string {
  const raw = (main?.instruction || main?.title || "").replace(/\s+/g, " ").trim();
  if (!raw) return "当前对话";
  return raw.length > 56 ? raw.slice(0, 56) + "…" : raw;
}

function newTopicBlockReason(state: AssistantState | null, openGoal: boolean, questions: Record<string, string>): string {
  if (!state?.main) return "";
  if (state.busy) return "小刺正在处理当前对话，等本轮结束后可开启新话题";
  if (state.approvals?.length) return "当前对话还有待你批准的操作，请先处理";
  if (Object.keys(questions).length) return "当前对话还有待你回答的问题，请先回复";
  if (openGoal) return "当前对话还有进行中的目标，请先完成或退出目标";
  if (state.queued) return "当前对话还有排队中的消息，请等处理完成";
  return "当前对话有未结束的后台工作，请先查看当前对话";
}

function handoffBlockReason(
  state: AssistantState | null,
  openGoal: boolean,
  questions: Record<string, string>,
  sending: boolean,
  handoffing: boolean,
): string {
  if (handoffing) return "正在交接对话…";
  if (sending) return "正在发送消息，请等完成后再交接";
  if (state?.busy) return "小刺正在处理当前对话，等本轮结束后可交接";
  if (openGoal) return "请先完成或退出当前目标，再交接并继续";
  if (Object.keys(questions).length) return "当前对话还有待回答的问题，请先回复后再交接";
  return "";
}

async function readTopic(id: string) {
  const lines: Line[] = [];
  const seen = new Set<number>();
  let after = 0;
  while (true) {
    const batch = await api.taskEvents(id, after);
    for (const e of batch) {
      if (e.seq <= after || seen.has(e.seq)) continue;
      seen.add(e.seq);
      if (!["user", "result", "error"].includes(e.type)) continue;
      const raw = e.payload.text || "";
      const cleaned = (e.type === "result" ? stripActions(raw) : raw).trim();
      if (!cleaned) continue;
      lines.push({
        author: e.type === "user" ? "我" : e.type === "error" ? "错误" : "小刺",
        text: cleaned,
      });
    }
    if (batch.length < 500) return lines;
    const last = batch[batch.length - 1].seq;
    if (last <= after) return lines;
    after = last;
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
  const [dictating, setDictating] = useState(false);
  const [handoffing, setHandoffing] = useState(false);
  const [handoffErr, setHandoffErr] = useState("");
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [handoffTarget, setHandoffTarget] = useState<{ id: string; title: string } | null>(null);
  const [strandedNote, setStrandedNote] = useState("");
  const [strandedExpanded, setStrandedExpanded] = useState(false);

  const hasMain = !!state?.main;
  const topicSupported = state?.can_start_topic !== undefined;
  const canStartTopic = hasMain && !!state?.can_start_topic;
  const inNewView = hasMain && (view === "new" || (view === null && canStartTopic));
  const newTopicBlocked = inNewView && !canStartTopic;
  const fresh = inNewView && canStartTopic;
  const blank = !hasMain || inNewView;
  const draftKey = blank ? "assistant-new" : "assistant-" + state.main!.id;
  const currentReplyKey = state?.main ? "assistant-" + state.main.id + "-reply" : "assistant-none-reply";

  const [text, setText] = useSessionDraft(draftKey);
  const [newDraftText] = useSessionDraft("assistant-new");
  const [currentDraftText] = useSessionDraft(state?.main ? "assistant-" + state.main.id : "assistant-none");
  const [modeDraft, chooseGoal] = useSessionDraft(draftKey + "-goal");
  const goalMode = modeDraft as GoalMode | "";
  const [limitDraft, saveLimit] = useSessionDraft(draftKey + "-limit");
  const limit = Number(limitDraft) || 12;
  const setLimit = (value: number) => saveLimit(String(value));
  const goal = state?.main?.team?.goal;
  const openGoal = goal?.state === "active" || goal?.state === "paused" || goal?.state === "candidate";
  const sending = useSyncExternalStore(submission.subscribe, submission.pending);
  const { accepted, error: sendError } = useSyncExternalStore(submission.subscribe, submission.snapshot);
  const [replyTo, setReplyTo] = useSessionDraft(draftKey + "-reply");
  const [currentReply] = useSessionDraft(currentReplyKey);
  const stranded = useStrandedDrafts();
  const newGoal = !openGoal && !replyTo && !isMock() ? goalMode : "";
  const models = useAssistantModels(state, sending || handoffing, "chat", fresh, inNewView ? "chatNew" : "chatCurrent");
  const [err, setErr] = useState("");
  const [tab, setTab] = useState<"chat" | "wall" | "team">("chat");

  const mainRef = useRef<string>("");
  const mainTitleRef = useRef<string>("");
  const seqRef = useRef(0);
  const draft = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const handoffDialog = useRef<HTMLDialogElement>(null);
  const handoffTrigger = useRef<HTMLButtonElement>(null);
  const handoffCancel = useRef<HTMLButtonElement>(null);
  const handoffingRef = useRef(false);
  const pendingSendKeyRef = useRef<string | null>(null);
  const voiceTargetKey = useRef<string>(draftKey);

  const viewRef = useRef(view);
  viewRef.current = view;
  const hasNewModelRef = useRef(false);
  hasNewModelRef.current = inNewView ? models.hasCustomChoice : false;
  const dictatingRef = useRef(dictating);
  dictatingRef.current = dictating;
  const sendingRef = useRef(sending);
  sendingRef.current = sending;

  useEffect(() => {
    if (resume) {
      follow.current = true;
      setView("current");
    }
  }, [resume]);

  useEffect(() => {
    if (!strandedNote) return;
    const timer = setTimeout(() => setStrandedNote(""), 4500);
    return () => clearTimeout(timer);
  }, [strandedNote]);

  const request = useRef(0);
  const load = useCallback(async () => {
    const seq = ++request.current;
    try {
      const s = await api.assistant();
      if (seq !== request.current) return;
      const prevId = mainRef.current;
      const prevTitle = mainTitleRef.current;
      const nextId = s.main?.id ?? "";

      // Preserve any unsent draft from a retired/replaced main session in the recovery stack.
      if (prevId && nextId && prevId !== nextId) {
        const oldKey = "assistant-" + prevId;
        const oldDraft = getSessionDraft(oldKey);
        if (oldDraft.trim()) {
          recordStrandedDraft(prevId, oldDraft, prevTitle);
          if (!sendingRef.current || pendingSendKeyRef.current !== oldKey) {
            setSessionDraft(oldKey, "");
          }
        }
      }

      const hasNewEditIntent =
        viewRef.current === "new" ||
        !!getSessionDraft("assistant-new").trim() ||
        !!getSessionDraft("assistant-new-goal") ||
        hasNewModelRef.current ||
        dictatingRef.current;

      let effectiveView = viewRef.current;
      if (s.main) {
        if (!s.can_start_topic) {
          if (hasNewEditIntent && effectiveView !== "current") {
            if (effectiveView !== "new") {
              effectiveView = "new";
              setView("new");
            }
          } else if (effectiveView !== "current") {
            effectiveView = "current";
            setView("current");
          }
        } else if (prevId && prevId !== nextId && !hasNewEditIntent) {
          effectiveView = "current";
          setView("current");
        }
      }

      setState(s);
      setDisabled("");
      if (nextId !== mainRef.current) {
        mainRef.current = nextId;
        mainTitleRef.current = topicPreview(s.main);
        seqRef.current = 0;
        follow.current = true;
        setEvents([]);
      } else if (s.main) {
        mainTitleRef.current = topicPreview(s.main);
      }
      if (!nextId) return;
      const stayBlank = !!s.can_start_topic && effectiveView !== "current";
      if (stayBlank) return;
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
    const el = scroller.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [events.length, state?.preview, state?.busy, blank]);

  const questions = state?.main?.team?.questions ?? {};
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

  const staleReply = !!state && !!replyTo && !questions[replyTo];
  const openCount = state?.notes.filter(n => n.state !== "closed").length ?? 0;
  const goalIssue = openCount ? "请先处理未完成的任务" : "";
  const reviewIssue = state?.review_issue || "";
  const blocked = newGoal && (goalIssue || (newGoal !== "focus" && reviewIssue));
  const topicReason = topicSupported && hasMain && !canStartTopic ? newTopicBlockReason(state, openGoal, questions) : "";
  const handoffReason = handoffBlockReason(state, openGoal, questions, sending, handoffing);
  const handoffChanged = !!handoffTarget && state?.main?.id !== handoffTarget.id;

  const send = (mode?: "steer" | "background") => {
    const t = text.trim();
    if (!t || sending || handoffing || blocked || staleReply || newTopicBlocked || models.incomplete || goal?.state === "paused") return;
    setErr("");
    follow.current = true;
    const targetKey = draftKey;
    const targetMainId = !blank && state?.main ? state.main.id : "";
    const submittedText = text;
    pendingSendKeyRef.current = targetKey;
    void submission.run(
      () => models.send(t, mode, replyTo || undefined, newGoal || undefined, newGoal ? limit : undefined),
      () => {
        clearSessionDraftIfMatch(targetKey, submittedText);
        if (targetMainId) removeStrandedDraftIfMatch(targetMainId, submittedText);
        setSessionDraft(targetKey + "-reply", "");
        setSessionDraft(targetKey + "-goal", "");
      },
    ).finally(() => {
      if (pendingSendKeyRef.current === targetKey) pendingSendKeyRef.current = null;
    });
  };

  const openHandoffDialog = () => {
    const el = handoffDialog.current;
    if (!el || el.open || !state?.main) return;
    setHandoffErr("");
    setHandoffTarget({ id: state.main.id, title: topicPreview(state.main) });
    setHandoffOpen(true);
    el.showModal();
    requestAnimationFrame(() => handoffCancel.current?.focus({ preventScroll: true }));
  };

  const closeHandoffDialog = () => {
    if (handoffingRef.current) return;
    handoffDialog.current?.close();
  };

  const confirmHandoff = async () => {
    const expectedMainId = handoffTarget?.id;
    if (handoffingRef.current || sendingRef.current || !expectedMainId) return;
    if (!state?.main || state.main.id !== expectedMainId) {
      setHandoffErr("当前对话已在其他位置切换，请关闭并核对最新对话后再交接。");
      await load();
      return;
    }
    handoffingRef.current = true;
    setHandoffing(true);
    setHandoffErr("");
    try {
      if (!isMock()) {
        const latest = await api.assistant();
        const latestGoal = latest.main?.team?.goal;
        const latestOpenGoal = latestGoal?.state === "active" || latestGoal?.state === "paused" || latestGoal?.state === "candidate";
        const latestQuestions = latest.main?.team?.questions ?? {};
        if (!latest.main || latest.main.id !== expectedMainId) {
          await load();
          setHandoffErr("当前对话已在其他位置变化，已刷新，请核对后再交接。");
          return;
        }
        const liveReason = handoffBlockReason(latest, latestOpenGoal, latestQuestions, sendingRef.current, false);
        if (liveReason) {
          await load();
          setHandoffErr(liveReason);
          return;
        }
      }
      await api.handoff();
      handoffDialog.current?.close();
      follow.current = true;
      setView("current");
      await load();
    } catch (e) {
      setHandoffErr((e as Error).message || "交接失败");
    } finally {
      handoffingRef.current = false;
      setHandoffing(false);
    }
  };

  const restoreStranded = (item: StrandedDraft) => {
    const existing = getSessionDraft(draftKey);
    if (existing.trim()) {
      setSessionDraft(draftKey, existing + "\n\n" + item.text);
      setStrandedNote("已追加到当前输入框末尾");
    } else {
      setSessionDraft(draftKey, item.text);
      setStrandedNote("已恢复旧草稿到当前输入框");
    }
    removeStrandedDraft(item.mainId);
    requestAnimationFrame(() => draft.current?.focus());
  };

  const copyStranded = async (item: StrandedDraft) => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("不可用");
      await navigator.clipboard.writeText(item.text);
      setStrandedNote("已复制旧草稿到剪贴板");
    } catch {
      setStrandedNote("复制失败，请点击「插入输入框」后手动复制");
    }
  };

  const ignoreStranded = (item: StrandedDraft) => {
    removeStrandedDraft(item.mainId);
    setStrandedNote("已忽略该旧草稿");
  };

  const changed = () => { load(); onCountsChanged?.(); };

  const m = mood(state);
  const notes = state?.notes ?? [];
  const needs = notes.filter((n) => column(n) === "needs").length;
  const ready = models.available ?? false;
  const roles = state?.roles ?? [];
  const otherHasDraft = inNewView
    ? !!currentDraftText.trim()
    : !blank && hasMain && topicSupported && !!newDraftText.trim();

  function showCurrent() {
    follow.current = true;
    const wasCurrent = viewRef.current === "current";
    setView("current");
    setTab("chat");
    if (wasCurrent) void load();
    requestAnimationFrame(() => draft.current?.focus());
  }

  function toggleQuestionReply(id: string) {
    if (!state?.main) return;
    const key = "assistant-" + state.main.id + "-reply";
    const cur = getSessionDraft(key);
    setSessionDraft(key, cur === id ? "" : id);
    if (inNewView) {
      follow.current = true;
      setView("current");
    }
    requestAnimationFrame(() => draft.current?.focus());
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
            <div className="topic-toolbar-title">
              <strong>{blank ? "新话题" : "当前对话"}</strong>
              {otherHasDraft && (
                <button
                  type="button"
                  className="topic-draft-pill"
                  disabled={sending || handoffing}
                  onClick={() => {
                    if (inNewView) showCurrent();
                    else {
                      setView("new");
                      requestAnimationFrame(() => draft.current?.focus());
                    }
                  }}
                >
                  {inNewView ? "当前对话有草稿" : "新话题有草稿"}
                </button>
              )}
            </div>
            <div className="topic-toolbar-actions">
              {!blank && topicSupported && (
                <button
                  type="button"
                  disabled={sending || handoffing || !canStartTopic}
                  title={!canStartTopic ? topicReason : "开启干净的新话题（不继承旧对话正文）"}
                  aria-label={!canStartTopic ? `新话题（${topicReason}）` : "新话题"}
                  onClick={() => {
                    setView("new");
                    requestAnimationFrame(() => draft.current?.focus());
                  }}
                >
                  <Plus size={16} aria-hidden />新话题
                </button>
              )}
              {!blank && (
                <button
                  ref={handoffTrigger}
                  type="button"
                  className={`topic-handoff-btn${state.suggest_handoff ? " is-hint" : ""}`}
                  disabled={handoffing}
                  aria-haspopup="dialog"
                  aria-expanded={handoffOpen}
                  title="归档当前对话，带最后回复和未完成任务开启下一代"
                  onClick={openHandoffDialog}
                >
                  <RefreshCw size={15} aria-hidden />
                  <span>{state.suggest_handoff ? "建议交接并继续" : "交接并继续"}</span>
                </button>
              )}
              {topicSupported && <TopicHistory current={state.main.id} resume={showCurrent}
                list={() => req<Topic[]>("/api/assistant/topics")} read={readTopic}/>}
            </div>
          </div>}
          {!blank && goal && (openGoal || !events.some(event => event.payload.goal?.id === goal.id)) && <GoalPanel key={goal.id} goal={goal} notes={notes} busy={!!state?.busy} refresh={changed} error={setErr} peek={onPeek}/>}
          <div className="assistant-scroll" ref={scroller} onScroll={e => {
            const el = e.currentTarget;
            follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
          }}>
            {!state ? null : !blank ? <Timeline key={state.main?.id} events={events} state={state} notes={state.notes} onPeek={onPeek} peek={peek} /> : (
              <div className="assistant-empty">
                <Hedgehog mood={m.mood} size={82} />
                <h2>{hasMain ? "开始新话题" : "有什么交给我？"}</h2>
                <p>
                  {hasMain
                    ? (notes.some(n => n.state !== "closed")
                      ? "发出第一条消息后才会开启新话题并归档旧对话；长期记忆与未完成任务会继续跟进。"
                      : "发出第一条消息后才会开启新话题并归档旧对话；长期记忆会保留。")
                    : "可以直接问我，也可以让我安排和跟进任务。"}
                </p>
                {hasMain && state?.main && (
                  <div className="assistant-prev-topic">
                    <div className="assistant-prev-meta">
                      <span>上次对话 · 更新于 {relTime(state.main.updated_at)}</span>
                      <strong>{topicPreview(state.main)}</strong>
                    </div>
                    <button type="button" className="btn btn-quiet" disabled={sending || handoffing} onClick={showCurrent}>
                      继续上次对话 <ChevronRight size={14} aria-hidden />
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
          <RunningTray notes={notes} onPeek={onPeek} peek={peek} />
          {(!!state?.approvals?.length || !!Object.keys(questions).length) && <div className="assistant-decisions">
            {state?.approvals?.map(a => <ApprovalCard key={a.id} approval={a} onDecided={changed}
              ev={{ type: "approval", seq: 0, at: a.created_at, payload: { id: a.id, tool: a.tool, input: a.input, reason: a.reason, expires_at: a.expires_at } }} />)}
            {Object.entries(questions).map(([id, q]) => <div className="assistant-question" key={id}>
              <span>{q}</span>
              <button type="button" className="btn btn-quiet" disabled={sending || handoffing} aria-pressed={currentReply === id}
                onClick={() => toggleQuestionReply(id)}>
                {currentReply === id ? "取消回复" : "回复问题"}
              </button>
            </div>)}
          </div>}
          {(stranded.items.length > 0 || stranded.evicted > 0 || !!strandedNote) && (
            <div className="topic-stranded" aria-label="旧对话未发草稿">
              {strandedNote && <p className="topic-stranded-status" role="status">{strandedNote}</p>}
              {stranded.evicted > 0 && (
                <div className="topic-stranded-evicted" role="status">
                  <span>旧草稿最多保留 10 条，另有 {stranded.evicted} 条更早草稿已移出。</span>
                  <button type="button" className="btn btn-quiet btn-sm" onClick={clearStrandedEvicted}>知道了</button>
                </div>
              )}
              {stranded.items.length > 0 && (
                <>
                  <div className="topic-stranded-head">
                    <strong>旧对话未发草稿（{stranded.items.length}）</strong>
                    {stranded.items.length > 1 && (
                      <button type="button" className="btn btn-quiet btn-sm" aria-expanded={strandedExpanded}
                        onClick={() => setStrandedExpanded(v => !v)}>
                        {strandedExpanded ? "收起其余" : `展开全部 ${stranded.items.length} 条`}
                      </button>
                    )}
                  </div>
                  <ul className="topic-stranded-list">
                    {(strandedExpanded ? stranded.items : stranded.items.slice(0, 1)).map(item => (
                      <li key={item.mainId} className="topic-stranded-item">
                        <div className="topic-stranded-text">
                          {item.title && <small>来自：{item.title}</small>}
                          <span>{item.text}</span>
                        </div>
                        <div className="topic-stranded-actions">
                          <button type="button" className="btn btn-ghost btn-sm" disabled={sending || handoffing}
                            onClick={() => restoreStranded(item)}>插入输入框</button>
                          <button type="button" className="btn btn-quiet btn-sm" onClick={() => void copyStranded(item)}>
                            <Copy size={13} aria-hidden /> 复制
                          </button>
                          <button type="button" className="btn btn-quiet btn-sm" onClick={() => ignoreStranded(item)}>忽略</button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}
          {newTopicBlocked && (
            <div className="topic-blocked" role="alert">
              <span>{topicReason}。新话题草稿已保留，暂不能在此发送。</span>
              <button type="button" className="btn btn-ghost btn-sm" disabled={sending || handoffing} onClick={showCurrent}>
                查看当前对话
              </button>
            </div>
          )}
          {!isMock() && <div className="goal-tools goal-row">
            {!openGoal && !replyTo && <GoalPicker goalIssue={goalIssue} reviewIssue={reviewIssue} mode={goalMode} choose={chooseGoal} limit={limit} setLimit={setLimit} disabled={sending || handoffing || !!state?.busy}/>}
            {!sending && !handoffing && (
              <VoiceDraft
                onRecordingChange={active => {
                  setDictating(active);
                  if (active) voiceTargetKey.current = draftKey;
                }}
                append={phrase => {
                  const target = voiceTargetKey.current || draftKey;
                  const prev = getSessionDraft(target);
                  setSessionDraft(target, prev ? prev + (prev.endsWith("\n") ? "" : " ") + phrase : phrase);
                  if (target === draftKey) draft.current?.focus();
                }}
                error={setErr}
              />
            )}
          </div>}
          <div className={`composer assistant-composer${!ready ? " is-disabled" : ""}`}>
            <textarea ref={draft} rows={1} value={text} readOnly={sending || handoffing} title="Enter 发送，Shift+Enter 换行" disabled={!ready && !isMock()}
              placeholder={!ready && !isMock() ? `小刺还不能工作：${state?.agent_reason || "没有可用的 Agent"}` : newTopicBlocked ? "草稿已保留，切回当前对话或等本轮结束后可发送…" : replyTo ? "回答选中的问题，其他工作继续执行" : state?.busy ? "回车排到下一轮，独立任务可交给后台" : fresh ? "开始新话题…" : "跟小刺说要办什么…"}
              onChange={e => { if (!sending && !handoffing) { submission.dismiss(); setText(e.target.value); } }}
              onKeyDown={e => sendOnEnter(e, send)} />
            {err && <span className="composer-err">{err}</span>}
            <button className="btn btn-primary" onClick={() => send()} aria-disabled={sending || handoffing} disabled={!sending && (!text.trim() || handoffing || !!blocked || staleReply || newTopicBlocked || models.incomplete || goal?.state === "paused")} aria-label="发送" title={newTopicBlocked ? topicReason : newGoal ? "启动目标" : state?.busy ? "排到下一轮" : "发送"}>
              {state?.busy ? <CornerDownLeft size={14} /> : <ArrowUp size={18} />}
            </button>
            {sending && <span className="assistant-models" role="status">正在发送给小刺…</span>}
            {handoffing && <span className="assistant-models" role="status">正在交接当前对话…</span>}
            {sendError && <span className="assistant-models" role="alert">发送未确认，草稿已保留。请先核对对话再重试。{sendError}</span>}
            {models.picker}
            {!blank && state?.main && !models.switching && !isMock() && !replyTo && !newGoal && goal?.state !== "paused" && <div className="assistant-dispatch">
              {state.ticket && <button type="button" aria-disabled={sending || handoffing} disabled={!text.trim() || handoffing} onClick={() => send("steer")}
                title="使用当前回合的模型，交由原生会话处理">追加到本轮</button>}
              {!openGoal && <button type="button" aria-disabled={sending || handoffing} disabled={!text.trim() || handoffing || models.incomplete} onClick={() => send("background")}
                title="新建独立任务，只发送输入框中的内容，结束后向小刺回报">交给后台</button>}
              {state.busy && <span>{state.approvals?.length ? "本轮等你批准，后台可继续工作" : "回车排队"}{state.queued ? " · 等待 " + state.queued + " 条" : ""}</span>}
            </div>}
            {staleReply && <button disabled={sending || handoffing} className="assistant-exit-reply" onClick={() => setReplyTo("")}>问题已处理，退出回复</button>}
          </div>
          <dialog
            ref={handoffDialog}
            className="topic-handoff-dialog"
            aria-label="交接并继续"
            aria-busy={handoffing}
            onCancel={e => { if (handoffingRef.current) e.preventDefault(); }}
            onMouseDown={e => { if (e.target === handoffDialog.current && !handoffingRef.current) handoffDialog.current.close(); }}
            onClose={() => {
              setHandoffOpen(false);
              setHandoffTarget(null);
              setHandoffErr("");
              requestAnimationFrame(() => handoffTrigger.current?.focus({ preventScroll: true }));
            }}
          >
            <header>
              <strong>交接并继续</strong>
              <button type="button" aria-label="关闭交接确认" disabled={handoffing} onClick={closeHandoffDialog}>
                <X size={18} aria-hidden />
              </button>
            </header>
            <div className="topic-handoff-body">
              <p>归档当前对话，带着最后一条回复和未完成任务开启下一代小刺，并立即汇报进度。当前未发草稿会自动保留在恢复列表中。</p>
              {(handoffTarget?.title || state?.main) && <p className="topic-handoff-target">当前会话：{handoffTarget?.title || topicPreview(state?.main)}</p>}
              {handoffChanged && <p className="topic-handoff-err" role="alert">当前对话已在其他位置切换，请关闭并核对最新对话后再交接。</p>}
              {!handoffChanged && handoffReason && <p className="topic-handoff-warn" role="status">{handoffReason}</p>}
              {handoffErr && <p className="topic-handoff-err" role="alert">{handoffErr}</p>}
            </div>
            <footer>
              <button ref={handoffCancel} type="button" className="btn btn-quiet" disabled={handoffing} onClick={closeHandoffDialog}>取消</button>
              <button type="button" className="btn btn-primary" disabled={handoffChanged || !!handoffReason || handoffing} onClick={() => void confirmHandoff()}>
                {handoffing ? "交接中…" : "确认交接并继续"}
              </button>
            </footer>
          </dialog>
        </section>
        <section className="assistant-wall" id="assistant-work" role="tabpanel" aria-labelledby="assistant-work-tab" hidden={tab !== "wall"}>
          <Wall notes={notes} onPeek={onPeek} onChanged={changed} />
        </section>
        <section className="assistant-wall" id="assistant-team" role="tabpanel" aria-labelledby="assistant-team-tab" hidden={tab !== "team"}>
          <div className="role-board">
            <div className="wall-title">后台分工角色 {state && <span>{roles.length}</span>}
              <a href="#/agents?tab=resident">前往常驻 Agent 配置</a>
            </div>
            <p>这些是小刺在后台自动调度的执行与复核角色，不是直接对话的联系人。需要时由小刺按职责派工，展开可查看说明。</p>
            {!state && !disabled ? (
              <p className="role-empty" role="status">正在读取后台分工角色…</p>
            ) : !state && disabled ? (
              <div className="role-error" role="alert">
                <span>未能读取后台分工角色：{disabled}</span>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => void load()}>重试</button>
              </div>
            ) : roles.length === 0 ? (
              <p className="role-empty">还没有配置后台分工角色。可前往常驻 Agent 页面，将成员设为执行或只读复核角色。</p>
            ) : (
              <>
                {reviewIssue && <p className="notice">{reviewIssue}。团队复核和双方案比选暂不可用。</p>}
                {goalIssue && <p>{goalIssue}，再起草协作任务。</p>}
                {roles.map((role) => {
                  const assigned = notes.filter((note) => note.role_id === role.id && note.state !== "closed");
                  return <div className="role-seat" key={role.id}>
                    <details><summary>{role.name} · {role.kind === "reviewer" ? "只读复核" : "执行角色"}
                      <span>{!role.available ? "暂不可用" : assigned.length ? `${assigned.length} 项进行中` : "待命"}</span>
                    </summary><p>后台预设：{role.agent}{role.brief ? ` · ${role.brief}` : ""}</p></details>
                    {assigned.map((note) => <button key={note.id} type="button" disabled={!note.task_id} onClick={() => onPeek(note.task_id)}>
                      查看任务过程 · {AGENT_STATE[noteAgentState(note)].label} · {note.agent_title.startsWith(role.name + " · ") && `${note.agent_title.slice(role.name.length + 3)} · `}{note.title}
                      {note.review_of && ` → ${notes.find((item) => item.id === note.review_of)?.title ?? note.review_of}`}
                    </button>)}
                  </div>;
                })}
                {!openGoal && <button type="button" className="btn btn-ghost btn-sm" disabled={!!reviewIssue || !!goalIssue || !!text || !!replyTo || sending || handoffing || !!state?.busy}
                  onClick={() => { chooseGoal("team"); setText("请按后台分工角色协作，独立任务并行，交付后安排独立复核。目标是"); setTab("chat"); requestAnimationFrame(() => draft.current?.focus()); }}>起草协作任务</button>}
              </>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
