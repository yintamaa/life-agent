import { tr } from "@life-agent/language/locale";
import { DeskActions } from "../packages/desk";
import { TurnUsage } from "../packages/usage";
import { turnProgress } from "../packages/topics/progress";
import { ViewTabs } from "../packages/controls";
import { stripActions, TopicHistory, type Line, type Topic } from "../packages/topics";
import { DraftText } from "../packages/priority";
import { composerKeyDown, composerHints, sendOnEnter } from "../packages/composer";
import { useAssistantStop } from "./useAssistantStop";
import { TurnButton, TurnOptions } from "../packages/composer/TurnStop";
import { drafts, useHasDraft, useSessionDraft } from "../lib/useSessionDraft";
import { ApprovalCard } from "./TaskDetail";
import { RUNTIME_LABEL } from "../lib/task";
import { assistantSubmissions, useAssistantModels } from "./AssistantModels";
import { Contribute, TurnMemory } from "./Knowledge";
import { MemoryContext, PreferenceLink, memoryReplies } from "../packages/memory";
import { AlertTriangle, Check, ChevronDown, ChevronRight, CircleDashed, ClipboardList, RefreshCw, Plus, ShieldAlert, X } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, req, subscribe } from "../api";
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
import { useStatusRead, useTranscript, refreshTranscript, useFollowTail } from "../lib/sessionSync";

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
  if (!s.main) return { mood: "happy", line: tr("还没开始，跟小刺说说今天要办什么") };
  const questions = s.main.team?.retired ? 0 : Object.keys(s.main.team?.questions ?? {}).length;
  if (s.approvals?.length) return { mood: "waiting", line: tr("{0} 个操作等你批准", s.approvals.length) };
  if (questions) return { mood: "waiting", line: tr("{0} 个问题等你回复", questions) };
  if (s.busy) return { mood: "thinking", line: s.queued ? tr("在想事情，你还有 {0} 条消息排着", s.queued) : tr("在想事情…") };
  if (needs) return { mood: "waiting", line: tr("{0} 项任务等你确认", needs) };
  if (review) return { mood: "thinking", line: tr("{0} 项任务等小刺验收", review) };
  if (running) return { mood: "busy", line: tr("{0} 项任务进行中", running) };
  if (s.main.status === "failed") return { mood: "worried", line: tr("上次对话中断了") };
  if (s.main.team?.goal?.state === "paused") return { mood: "idle", line: tr("目标已暂停") };
  return { mood: "happy", line: "" };
}

const STATE_LABEL: Record<ReturnType<typeof column>, string> = { needs: "待你处理", review: "待验收", running: "进行中", closed: "已完成" };

function noteItem(n: Note): AgentItem {
  const state = noteAgentState(n);
  return {
    id: n.task_id, title: n.title, state, activity: n.activity,
    fallback: state === "needs" ? n.reason || (n.pending_approvals ? tr("{0} 个操作等你批准", n.pending_approvals) : tr("需要你决定"))
      : state === "review" ? tr("做完了，等小刺验收") : n.state === "closed" ? (n.outcome === "accepted" ? tr("已验收") : tr("已取消")) : undefined,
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
      <span className="note-live-what">{activityLine(st, n.activity, st === "review" ? tr("做完了，等小刺验收") : undefined)}</span>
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
        {n.round > 0 && <span className="note-chip">{tr("返工")} {n.round}</span>}
      </div>
      <div className="note-meta">
        {n.agent_title || n.agent}{n.node ? ` · ${n.node}` : ""} · {relTime(n.closed_at || n.updated_at)}
        {n.outcome === "cancelled" && " " + tr("· 已取消")}
      </div>
      <NoteLive n={n} />
      {col === "needs" && (
        <div className="note-reason">
          {n.pending_approvals > 0 && n.state !== "needs_user"
            ? <><ShieldAlert size={13} /> {tr("有 {0} 个操作等你批准", n.pending_approvals)}</>
            : <><AlertTriangle size={13} /> {n.reason || tr("需要你决定")}</>}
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
          <textarea rows={2} autoFocus value={reply} title={tr("Enter 发送，Shift+Enter 换行")}
            onKeyDown={e => sendOnEnter(e, () => { if (!busy && reply.trim()) act("resume", reply); })} placeholder={tr("告诉 Agent 接下来怎么做（留空就是“继续”）")} onChange={(e) => setReply(e.target.value)} />
          <div className="note-actions">
            <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => act("resume", reply)}>{tr("发送并继续")}</button>
            <button className="btn btn-quiet btn-sm" onClick={() => setReply(null)}>{tr("取消回复")}</button>
          </div>
        </div>
      )}
      {err && <div className="note-err">{err}</div>}
      <div className="note-actions">
        {col === "needs" && n.pending_approvals > 0 && n.state !== "needs_user" && (
          <button className="btn btn-primary btn-sm" onClick={() => onPeek(n.task_id)}>{tr("查看审批")}</button>
        )}
        {n.state === "needs_user" && reply === null && (
          <>
            <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setReply("")}>{tr("继续任务")}</button>
            <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => act("accept")}>{tr("验收通过")}</button>
            <button className="btn btn-quiet btn-sm" disabled={busy} onClick={() => act("cancel")}>{tr("取消任务")}</button>
          </>
        )}
        {n.task_id && (
          <button className="btn btn-quiet btn-sm note-open" onClick={() => onPeek(n.task_id)}>{tr("查看过程")} <ChevronRight size={12} /></button>
        )}
      </div>
    </li>
  );
}

function Wall({ notes, onPeek, onChanged }: { notes: Note[]; onPeek: (id: string) => void; onChanged: () => void }) {
  const [showClosed, setShowClosed] = useState(false);
  const groups = (["needs", "review", "running", "closed"] as const).map((k) => ({ k, list: notes.filter((n) => column(n) === k) }));
  if (!notes.length) return <div className="wall-empty">{tr("小刺分派的任务会显示在这里。")}</div>;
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
                {showClosed ? <ChevronDown size={13} /> : <ChevronRight size={13} />} {tr(STATE_LABEL[k])} <span>{list.length}</span>
              </button>
            ) : (
              <h3 className="wall-title">{tr(STATE_LABEL[k])} <span>{list.length}</span></h3>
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
  const line = waiting ? tr("等你批准操作") : queued ? tr("正在排队") : tr(label);
  const duration = queued ? "" : elapsed(state.main?.turn_at, now);
  return <div className="chat-bubble reply-progress">
    {text && <Md text={text}/>}
    <small role="status">{line}{count > 0 && " " + tr("· 已调用工具 {0} 次", count)}{duration && <span aria-hidden="true"> · {duration}</span>}</small>
  </div>;
}

function Timeline({ events, state, notes, onPeek, peek }: { events: TaskEvent[]; state: AssistantState; notes: Note[]; onPeek: (id: string) => void; peek: string | null }) {
  const byId = new Map(notes.map((n) => [n.id, n]));
  const [open, setOpen] = useState<Record<number, boolean>>({});
  const handled = memoryReplies(events);
  const items = events.filter((e) => ["user", "result", "assistant_actions", "supervision", "error", "memory_context"].includes(e.type));
  return (
    <div className="chat">
      {items.map((e) => {
        const p = e.payload;
        switch (e.type) {
          case "memory_context": return <MemoryContext key={e.seq} items={p.included} href="#/memory"/>;
          case "user":
            return (
              <div key={e.seq} className="chat-row is-user">
                <div className="chat-bubble">
                  {p.mode === "priority" ? <DraftText text={p.text ?? ""}/> : <Md text={p.text ?? ""} fallback={p.text ?? ""}/>}
                  {(p.runtime || p.model || p.effort) && <span className="chat-queued">{[p.runtime && RUNTIME_LABEL[p.runtime], p.model, p.effort].filter(Boolean).join(" · ")}</span>}
                  {p.queued && <span className="chat-queued">{tr("已排队")}</span>}
                  {p.mode && <span className="chat-queued">{p.mode === "steer" ? tr("已追加") : p.mode === "priority" ? tr("来自今日重点") : tr("后台执行")}</span>}
                  <TurnMemory payload={p}/>
                </div>
              </div>
            );
          case "result": {
            const text = stripActions(p.text ?? "");
            if (!text) return null;
            return (
              <div key={e.seq} className="chat-row is-xiaoci">
                <Hedgehog mood="idle" size={32} animate={false} className="chat-avatar" />
                <div className="chat-bubble is-md"><Md text={text} session={p.is_error ? undefined : state.main?.id} seq={e.seq} />{!handled.has(e.seq) && <Contribute text={text} source={"小刺回复 · " + e.at} />}<TurnUsage {...p}/><span className="chat-time">{relTime(e.at)}</span></div>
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
                {p.goal && <AssistantProgress learned={!!p.memory?.id} goal={p.goal} notes={notes} peek={onPeek}/>}
                <TurnMemory payload={p}/>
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
                  {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />} {tr("进度更新 ·")} {lines.length} {tr("项任务 ·")} {relTime(e.at)}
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
  const head = [working && tr("{0} 项进行中", working), needs && tr("{0} 项待你处理", needs), review && tr("{0} 项待验收", review)].filter(Boolean).join(" · ");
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
      lines.push({ seq: e.seq, type: e.type === "user" && e.payload.mode === "priority" ? "priority" : e.type, author: e.type === "user" ? tr("我") : e.type === "error" ? tr("错误") : tr("小刺"),
        text: e.type === "result" ? stripActions(text) : text });
    }
    if (batch.length < 500) return lines;
    after = batch[batch.length - 1].seq;
  }
}

export function AssistantPage({ onCountsChanged, onPeek, peek, resume, initialQuestion, initialTopic }: {
  initialTopic?: string | null;
  resume?: boolean;
  initialQuestion?: string | null;
  onCountsChanged?: () => void;
  /** open an agent's live session in the side panel */
  onPeek: (id: string) => void;
  peek: string | null;
}) {
  const [state, setState] = useState<AssistantState | null>(null);
  const [disabled, setDisabled] = useState("");
  const [view, setView] = useState<"current" | "new" | null>(resume ? "current" : null);
  const fresh = !!state?.can_start_topic && view !== "current";
  const blank = !state?.main || fresh;
  const topic = blank ? "" : state.main?.id ?? "";
  const { events, error: syncError, loaded } = useTranscript(topic, state?.busy);
  const draftKey = blank ? "assistant-new" : "assistant-" + state.main?.id;
  const previousDraft = useHasDraft("assistant-" + state?.main?.id);
  const nextDraft = useHasDraft("assistant-new");
  const [text, setText] = useSessionDraft(draftKey);
  const [modeDraft, chooseGoal] = useSessionDraft(draftKey + "-goal", true);
  const goalMode = modeDraft as GoalMode | "";
  const [limitDraft, saveLimit] = useSessionDraft(draftKey + "-limit", true);
  const limit = Number(limitDraft) || 12;
  const setLimit = (value: number) => saveLimit(String(value));
  const goal = state?.main?.team?.goal;
  const openGoal = goal?.state === "active" || goal?.state === "paused" || goal?.state === "candidate";
  const sending = useSyncExternalStore(submission.subscribe, submission.pending);
  const { accepted, error: sendError } = useSyncExternalStore(submission.subscribe, submission.snapshot);
  const [replyTo, setReplyTo] = useSessionDraft(draftKey + "-reply", true);
  const newGoal = !openGoal && !replyTo ? goalMode : "";
  const models = useAssistantModels(state, sending, "chat", fresh, () => void load());
  const [err, setErr] = useState("");
  const [tab, setTab] = useState<"chat" | "wall" | "team">("chat");
  const mainRef = useRef<string>("");
  const draft = useRef<HTMLTextAreaElement>(null);

  const load = useStatusRead(async signal => {
    try {
      const s = await api.assistant(signal);
      if (signal.aborted) return;
      if (!mainRef.current && initialTopic && s.main?.id !== initialTopic) {
        setErr(tr("原话题已归档，当前显示的是最新对话。"));
      }
      if (s.main && (!s.can_start_topic || (mainRef.current && mainRef.current !== s.main.id))) setView("current");
      else if (s.main && !mainRef.current && drafts.read("assistant-" + s.main.id).text && !drafts.read("assistant-new").text) {
        setView(view => view ?? "current");
      }
      setState(s); setDisabled("");
      mainRef.current = s.main?.id ?? "";
    } catch (e) {
      if (!signal.aborted) setDisabled((e as Error).message);
    }
  });

  useEffect(() => {
    load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = subscribe(() => {
      if (!timer) timer = setTimeout(() => { timer = undefined; load(); }, 150);
    });
    const poll = setInterval(() => load(), 15_000);
    return () => { clearTimeout(timer); unsub(); clearInterval(poll); };
  }, [load]);

  const { scroller, follow } = useFollowTail([events.length, state?.preview, state?.busy, blank], 60);

  const questions = state?.main?.team?.questions ?? {};
  const openedQuestion = useRef("");
  useEffect(() => {
    if (!state || !initialQuestion || openedQuestion.current === initialQuestion) return;
    openedQuestion.current = initialQuestion;
    if (!Object.prototype.hasOwnProperty.call(questions, initialQuestion)) setErr(tr("这条问题已处理，请查看最新对话。"));
    else if (replyTo !== initialQuestion && (text || goalMode || replyTo)) setErr(tr("已保留原草稿。请先处理草稿，再选择要回复的问题。"));
    else if (!replyTo) setReplyTo(initialQuestion);
  }, [state, initialQuestion, questions, text, goalMode, replyTo, setReplyTo]);
  useEffect(() => {
    if (!state?.busy || state.ticket || state.runtime === "agy" || state.main?.pending_approvals) return;
    const timer = setTimeout(() => load(), 2000);
    return () => clearTimeout(timer);
  }, [state, load]);
  useEffect(() => {
    if (!accepted) return;
    setView("current");
    submission.dismiss();
    if (topic) void refreshTranscript(topic);
    void load();
  }, [accepted, load, topic]);
  const staleReply = !!state && !!replyTo && !questions[replyTo];
  const openCount = state?.notes.filter(n => n.state !== "closed").length ?? 0;
  const goalIssue = openCount ? tr("请先处理未完成的任务") : "";
  const reviewIssue = state?.review_issue || "";
  const blocked = newGoal && (goalIssue || (newGoal !== "focus" && reviewIssue));
  const live = !blank && state?.busy && !models.switching && !replyTo && !newGoal && goal?.state !== "paused";
  const steer = live && !!state?.ticket;
  const { idleKeys, liveKeys, queueKeys, noSteer } = composerHints(tr);
  const keys = steer ? liveKeys : live ? queueKeys : idleKeys;
  const changed = () => { load(); onCountsChanged?.(); };
  const { stopAction, stopping } = useAssistantStop(live && peek !== state?.main?.id ? state?.main : null, sending, changed, setErr);
  const ready = !!models.available;
  const canSend = ready && text.trim() && !blocked && !staleReply && !models.incomplete && goal?.state !== "paused" && !stopping;
  const send = (mode?: "steer" | "background") => {
    if (!canSend || sending) return;
    setErr("");
    follow.current = true;
    void submission.run(
      () => models.send(text.trim(), mode, replyTo || undefined, newGoal || undefined, newGoal ? limit : undefined),
      () => { setText(""); setReplyTo(""); chooseGoal(""); },
    );
  };
  const handoff = () => {
    if (!confirm(tr("交接当前对话？小刺会归档原对话，带着最后的回复和未完成任务开启新会话，并立即汇报进度。"))) return;
    api.handoff().then(() => load()).catch((e) => setErr((e as Error).message));
  };

  const m = mood(state);
  const notes = state?.notes ?? [];
  const needs = notes.filter((n) => column(n) === "needs").length;
  function showCurrent() {
    setView("current");
    setTab("chat");
    requestAnimationFrame(() => draft.current?.focus());
  }

  return (
    <div className="page assistant">
      <header className="page-head assistant-head">
        <div className="page-title-row">
          <Hedgehog mood={m.mood} size={64} label={m.line || tr("小刺")} className="assistant-hh" />
          <div className="assistant-title">
            <h1>{tr("小刺")}</h1>
            {(disabled || m.line) && <div className={`assistant-line${state && !state.main && !disabled ? " introduction" : ""}`} title={disabled || m.line}>{disabled || m.line}</div>}
          </div>
          <span className="page-title-actions">
            <Contribute />
            {tab === "chat" && !blank && state?.main && (
              <button className={`btn ${state.suggest_handoff ? "btn-ghost is-hint" : "btn-quiet"}`} onClick={handoff} disabled={sending || state.busy || openGoal}
                aria-label={tr("交接对话")} title={tr("保留上次回复和未完成任务，转到新会话继续")}>
                <RefreshCw size={13} /> <span className="btn-label">{state.suggest_handoff ? tr("建议交接") : tr("交接对话")}</span>
              </button>
            )}
          </span>
          <DeskActions/>
        </div>
        <ViewTabs<"chat" | "wall" | "team"> className="tabs assistant-tabs" label={tr("小刺")} value={tab} onChange={setTab}
          items={[
            { key: "chat", panel: "assistant-chat", label: tr("对话") },
            { key: "wall", panel: "assistant-work", label: <>{tr("任务进度")}
              {openCount > 0 && <span className="tab-count">{openCount}</span>}
              {needs > 0 && <span className="tab-dot" aria-label={tr("{0} 项待你处理", needs)} />}
            </> },
            { key: "team", panel: "assistant-team", label: tr("团队分工") },
          ]}/>
      </header>

      <div className="assistant-body">
        <section className="assistant-chat" id="assistant-chat" role="tabpanel" aria-labelledby="assistant-chat-tab" hidden={tab !== "chat"}>
          {state?.main && <div className="topic-toolbar">
            <strong>{blank ? tr("新话题") : tr("当前对话")}</strong>
            <PreferenceLink count={state.personal_preferences} href="#/memory?tab=preferences"/>
            {!blank && state.can_start_topic && <button disabled={sending} onClick={() => {
              setView("new"); draft.current?.focus();
            }}><Plus size={16}/>{nextDraft ? tr("新话题草稿") : tr("新话题")}</button>}
            {state.can_start_topic !== undefined && <TopicHistory current={state.main.id} resume={showCurrent}
              list={() => req<Topic[]>("/api/assistant/topics")} read={readTopic}
              renderLine={(line, id) => line.type === "error" ? <p>{line.text}</p> :
                line.type === "priority" ? <DraftText text={line.text}/> :
                <Md text={line.text} session={line.type === "result" ? id : undefined} seq={line.seq} fallback={line.type === "user" ? <p>{line.text}</p> : undefined}/>}/>}
          </div>}
          {!blank && goal && (openGoal || !events.some(event => event.payload.goal?.id === goal.id)) && <AssistantProgress key={goal.id} goal={goal} notes={notes} busy={!!state?.busy} refresh={changed} peek={onPeek}/>}
          <div className="assistant-scroll" ref={scroller} role="region" aria-label={tr("小刺对话")} tabIndex={0}
            aria-busy={!!topic && !loaded && !syncError}>
            {!!syncError && <div className="tl-error" role="status">{tr("进度更新中断，正在自动重试。")}</div>}
            {!state ? null : !blank ? <Timeline key={state.main?.id} events={events} state={state} notes={state.notes} onPeek={onPeek} peek={peek} /> : (
              <div className="assistant-empty">
                <Hedgehog mood={m.mood} size={82} />
                <h2>{tr("有什么交给我？")}</h2>
                <p>{notes.some(n => n.state !== "closed") ? tr("我会继续跟进未完成的任务。") : tr("可以直接问我，也可以让我安排和跟进任务。")}</p>
                {fresh && <button className="btn btn-quiet" disabled={sending} onClick={showCurrent}>{tr("继续上次对话")}{previousDraft && " " + tr("· 有草稿")} <ChevronRight size={14}/></button>}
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
                {replyTo === id ? tr("取消回复") : tr("回复问题")}
              </button>
            </div>)}
          </div>}
          <div className="goal-tools goal-row">
            {!openGoal && !replyTo && <GoalPicker goalIssue={goalIssue} reviewIssue={reviewIssue} mode={goalMode} choose={chooseGoal} limit={limit} setLimit={setLimit} disabled={sending || !!state?.busy}/>}
            {!sending && <VoiceDraft append={phrase => { setText(text + phrase); draft.current?.focus(); }} error={setErr}/>}
          </div>
          <div className="composer assistant-composer">
            <textarea ref={draft} aria-label={tr("给小刺的消息")} rows={1} value={text} readOnly={sending || !state} title={keys}
              placeholder={!state ? tr("正在连接小刺…") : !ready ? tr("可以先写草稿…") : replyTo ? tr("回答选中的问题，其他工作继续执行") : steer ? tr("补充本轮要求…") : live ? tr("当前无法插话，可以排队") : fresh ? tr("开始新话题…") : tr("跟小刺说要办什么…")}
              onChange={e => { if (!sending) { setErr(""); submission.dismiss(); setText(e.target.value); } }}
              onKeyDown={event => composerKeyDown(event, {
                submit: () => live && !steer ? setErr(noSteer) : send(steer ? "steer" : undefined),
                queue: live ? () => send() : undefined,
                stop: stopAction?.onStop,
              })} />
            <div className="composer-send">
              {live && !!text.trim() && <TurnOptions disabled={sending || !canSend}
                onQueue={() => send()} onSteer={steer ? () => send("steer") : undefined}/>}
              {(!live || stopAction) && <TurnButton stop={stopAction} pending={sending} disabled={!sending && !canSend}
                title={newGoal ? tr("启动目标") : undefined} onSend={() => send()}/>}
            </div>
            {err && <span className="composer-err" role="alert">{err}</span>}
            {sending && <span className="assistant-models" role="status">{tr("正在发送给小刺…")}</span>}
            {sendError && <span className="assistant-models" role="alert">{tr("发送未确认，草稿已保留。请先核对对话再重试。")}{sendError}</span>}
            {models.picker}
            {!blank && state?.main && !models.switching && !replyTo && !newGoal && goal?.state !== "paused" && <div className="assistant-dispatch">
              {!openGoal && <button type="button" aria-disabled={sending} disabled={!canSend} onClick={() => send("background")}
                title={tr("新建独立任务，只发送输入框中的内容，结束后向小刺回报")}>{tr("交给后台")}</button>}
              {state.busy && <span>{state.approvals?.length ? tr("本轮等你批准，后台可继续工作") : <span className="key-guide">{keys}</span>}{state.queued ? " " + tr("· 等待 {0} 条", state.queued) : ""}</span>}
            </div>}
            {staleReply && <button disabled={sending} className="assistant-exit-reply" onClick={() => setReplyTo("")}>{tr("问题已处理，退出回复")}</button>}
          </div>
        </section>
        <section className="assistant-wall" id="assistant-work" role="tabpanel" aria-labelledby="assistant-work-tab" hidden={tab !== "wall"}>
          <Wall notes={notes} onPeek={onPeek} onChanged={changed} />
        </section>
        <section className="assistant-wall" id="assistant-team" role="tabpanel" aria-labelledby="assistant-team-tab" hidden={tab !== "team"}>
          <p>{tr("执行成员负责完成任务，复核成员独立检查结果。展开成员可查看职责。")}</p>
          {reviewIssue && <p className="notice">{reviewIssue}{tr("。团队复核和双方案比选暂不可用。")}</p>}
          {goalIssue && <p>{goalIssue}{tr("，再起草协作任务。")}</p>}
          <AssistantTeam roles={state?.roles ?? []} notes={notes} peek={onPeek}
            disabled={!!reviewIssue || !!goalIssue || !!text || !!replyTo || sending || !!state?.busy}
            draft={openGoal ? undefined : () => {
              chooseGoal("team");
              setText("请按团队职责分工，独立任务并行，交付后安排独立复核。目标是");
              setTab("chat");
              requestAnimationFrame(() => draft.current?.focus());
            }}/>
        </section>
      </div>
    </div>
  );
}
