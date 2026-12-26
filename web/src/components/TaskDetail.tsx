import { tr } from "@life-agent/language/locale";
import { browserAction, composerKeyDown, composerHints, deliveryState, type Delivery } from "../packages/composer";
import { TurnButton, TurnOptions, TurnStop } from "../packages/composer/TurnStop";
import { reasoningSettings, useSessionCatalog } from "./useSessionCatalog";
import { effortName, EffortPicker } from "../packages/model-picker";
import { useSessionDraft } from "../lib/useSessionDraft";
import { sendFailure, useSubmission } from "../lib/useTaskDraft";
import { ActionDialog, useConfirmation } from "../packages/controls";
import { Contribute, TurnMemory } from "./Knowledge";
import { MemoryContext, memoryReplies } from "../packages/memory";
import { TurnUsage } from "../packages/usage";
import {
  ArrowUpLeft, Ban, Brain, Check, ChevronRight, CircleAlert, Copy, FileText, Reply, SendHorizontal, ShieldAlert,
  ShieldCheck, ShieldX, Terminal, Users, Wrench, X,
} from "lucide-react";
import { TeamPanel } from "./TeamPanel";
import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { api, ApiError, newOpKey } from "../api";
import { clockTime } from "../lib/time";
import { useNow } from "../lib/useNow";
import { Md } from "../lib/md";
import { activityLine, elapsed, taskAgentState } from "../lib/agents";
import { StatusMark } from "./StatusMark";
import { inTurn } from "./AgentRow";
import { canContinue, countdown, extractReply, isLead, isLive, RUNTIME_LABEL, splitFences, STATUS, taskStopKind } from "../lib/task";
import { PLATFORM } from "../platform";
import type { Approval, Conversation, Task, TaskEvent } from "../types";
import { useStatusRead, useTranscript, refreshTranscript, useFollowTail } from "../lib/sessionSync";

/** Preserve literal user text and fences unless it contains a table, image or schedule. */
export function RichText({ text, session, seq }: { text: string; session?: string; seq?: number }) {
  const fallback = splitFences(text).map((s, i) => s.kind === "code"
    ? <pre key={i} className="tl-pre" data-lang={s.lang || undefined}><code>{s.text}</code></pre>
    : <span key={i} className="tl-prose">{s.text}</span>);
  return <Md text={text} session={session} seq={seq} fallback={fallback}/>;
}

const TOOL_ICON: Record<string, typeof Terminal> = { Bash: Terminal, shell: Terminal, exec: Terminal, Read: FileText, Edit: FileText, Write: FileText };

type Item =
  | { kind: "event"; ev: TaskEvent }
  | { kind: "tool"; ev: TaskEvent; result?: TaskEvent };

/** Pair each tool call with the tool_result that follows it. */
export function toItems(events: TaskEvent[]): Item[] {
  const items: Item[] = [];
  for (const [i, ev] of events.entries()) {
    if (ev.type === "session" || ev.type === "usage") continue;
    // Some runtimes finish a turn with the full answer in both events.
    // Prefer the result, which also carries the cost and save action.
    const next = events[i + 1];
    if (ev.type === "text" && ev.payload.text && next?.type === "result" &&
        !next.payload.is_error && ev.payload.text === next.payload.text) continue;
    if (ev.type === "tool") { items.push({ kind: "tool", ev }); continue; }
    if (ev.type === "tool_result") {
      const id = ev.payload.call_id;
      if (id) { // parallel calls: pair by id
        let paired = false;
        for (let i = items.length - 1; i >= 0 && !paired; i--) {
          const it = items[i];
          if (it.kind === "tool" && !it.result && it.ev.payload.call_id === id) { it.result = ev; paired = true; }
        }
        if (paired) continue;
      }
      for (let i = items.length - 1; i >= 0; i--) {
        const it = items[i];
        if (it.kind === "tool" && !it.result) { it.result = ev; break; }
        if (it.kind === "tool") break;
      }
      continue;
    }
    if (ev.type === "approval_decided") continue; // shown on the approval card
    items.push({ kind: "event", ev });
  }
  return items;
}

export function ToolRow({ ev, result }: { ev: TaskEvent; result?: TaskEvent }) {
  const [open, setOpen] = useState(false);
  const tool = ev.payload.tool ?? "tool";
  const Icon = TOOL_ICON[tool] ?? Wrench;
  const failed = result?.payload.is_error;
  return (
    <div className={`tl-tool${failed ? " is-error" : ""}`}>
      <button className="tl-tool-head" onClick={() => result?.payload.text && setOpen((o) => !o)} aria-expanded={open}>
        <Icon size={13} className="tl-tool-icon" />
        <span className="tl-tool-name">{tool === "cua_repl.js" ? tr("界面操作") : tool}</span>
        <span className="tl-tool-input">{tool === "cua_repl.js" ? browserAction(ev.payload.input, tr("操作浏览器或应用")) : ev.payload.input}</span>
        {result?.payload.text ? <ChevronRight size={13} className={`tl-chev${open ? " is-open" : ""}`} /> : null}
      </button>
      {open && result?.payload.text && <pre className="tl-pre tl-tool-out">{result.payload.text}</pre>}
    </div>
  );
}

type ToolItem = Extract<Item, { kind: "tool" }>;
type Row = { kind: "one"; it: Item } | { kind: "steps"; tools: ToolItem[]; tail: boolean };

/** Fold each run of tool calls into one row of steps. */
export function toRows(items: Item[]): Row[] {
  const rows: Row[] = [];
  for (const it of items) {
    const last = rows[rows.length - 1];
    if (it.kind === "tool") {
      if (last?.kind === "steps") last.tools.push(it);
      else rows.push({ kind: "steps", tools: [it], tail: false });
    } else rows.push({ kind: "one", it });
  }
  const last = rows[rows.length - 1];
  if (last?.kind === "steps") last.tail = true;
  return rows;
}

const STEP_KIND: Array<[RegExp, string]> = [
  [/^(Read|NotebookRead)$/, "读文件"],
  [/^(Edit|MultiEdit|Write|NotebookEdit|edit)$/, "改文件"],
  [/^(Bash|shell|exec)$/, "跑命令"],
  [/^(Grep|Glob|LS)$/, "搜索"],
  [/^(WebSearch|WebFetch|web_search)$/, "查资料"],
];

function stepsSummary(tools: ToolItem[]): string {
  const n: Record<string, number> = {};
  for (const t of tools) {
    const k = STEP_KIND.find(([re]) => re.test(t.ev.payload.tool ?? ""))?.[1] ?? tr("其他");
    n[k] = (n[k] ?? 0) + 1;
  }
  return Object.entries(n).map(([k, c]) => `${tr(k)} ${c}`).join(" · ");
}

/** A run of steps: folded once done; while live, the newest few stay in view. */
export function Steps({ tools, live }: { tools: ToolItem[]; live: boolean }) {
  const SHOW = 3;
  const [open, setOpen] = useState(false);
  if (tools.length <= (live ? SHOW : 2)) {
    return <>{tools.map((t) => <ToolRow key={t.ev.seq} ev={t.ev} result={t.result} />)}</>;
  }
  const shown = open ? tools : live ? tools.slice(-SHOW) : [];
  const hidden = tools.length - shown.length;
  return (
    <div className={`tl-steps${open ? " is-open" : ""}`}>
      <button className="tl-steps-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <ChevronRight size={13} className={`tl-chev${open ? " is-open" : ""}`} />
        <span>{open || !live ? tr("{0} 步", tools.length) : tr("前面还有 {0} 步", hidden)}</span>
        <span className="tl-steps-sum">{stepsSummary(tools)}</span>
      </button>
      {shown.map((t) => <ToolRow key={t.ev.seq} ev={t.ev} result={t.result} />)}
    </div>
  );
}

/** Current step and elapsed time above the composer while a turn runs. */
function RunningBar({ task }: { task: Task }) {
  const now = useNow(true);
  const st = taskAgentState(task.status, task.pending_approvals);
  return (
    <div className={`run-bar is-${st}`} role="status">
      <StatusMark state={st} />
      <span className="run-bar-what">{activityLine(st, task.activity)}</span>
      {task.turn_at && inTurn(task.status) && <span className="run-bar-time">{tr("已运行")} {elapsed(task.turn_at, now)}</span>}
    </div>
  );
}

export function ApprovalCard({ ev, approval, onDecided }: { ev: TaskEvent; approval?: Approval; onDecided: () => void }) {
  const p = ev.payload;
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [local, setLocal] = useState<Approval | null>(null);
  const a = local ?? approval;
  const status = a?.status ?? "pending";
  const expires = a?.expires_at ?? p.expires_at ?? "";
  const pending = status === "pending";
  const now = useNow(pending);
  const left = expires ? countdown(expires, now) : null;
  const expired = pending && expires !== "" && left === null;

  const decide = async (allow: boolean) => {
    if (!p.id || busy) return;
    setBusy(true); setNote("");
    try {
      const r = await api.decide(p.id, allow);
      setLocal(r.approval);
      if (r.conflict === "already") setNote(tr("已在其他设备处理：{0}", tr(r.approval.status === "allowed" ? "允许" : r.approval.status === "denied" ? "拒绝" : "已过期")));
      if (r.conflict === "expired") setNote(tr("Agent 已不再等待（超时自动拒绝）"));
      onDecided();
    } catch (e) {
      setNote(tr("操作失败：{0}", (e as Error).message));
    } finally {
      setBusy(false);
    }
  };

  const shown = expired ? "expired" : status;
  return (
    <div className={`tl-approval is-${shown}`}>
      <div className="tl-approval-head">
        {shown === "allowed" ? <ShieldCheck size={15} /> : shown === "denied" ? <ShieldX size={15} /> : <ShieldAlert size={15} />}
        <span className="tl-approval-title">
          {shown === "pending" ? tr("等待审批") : shown === "allowed" ? tr("已允许") : shown === "denied" ? tr("已拒绝") : tr("已过期（自动拒绝）")}
          <span className="tl-approval-tool"> · {p.tool}</span>
        </span>
        {shown === "pending" && left && <span className="tl-countdown" title={tr("超时后自动拒绝")}>{left}</span>}
        {a?.decided_by && shown !== "pending" && <span className="tl-approval-by">{a.decided_by}</span>}
      </div>
      <pre className="tl-pre tl-approval-input">{p.input}</pre>
      {p.reason && <div className="tl-approval-reason">{p.reason}</div>}
      {shown === "pending" && (
        <div className="tl-approval-actions">
          <button className="btn btn-allow" disabled={busy || !a} onClick={() => decide(true)}><Check size={14} /> {tr("允许")}</button>
          <button className="btn btn-ghost" disabled={busy || !a} onClick={() => decide(false)}><X size={14} /> {tr("拒绝")}</button>
        </div>
      )}
      {note && <div className="tl-approval-note">{note}</div>}
    </div>
  );
}

function StateDivider({ ev }: { ev: TaskEvent }) {
  const s = ev.payload.text;
  const label = s === "running" ? tr("开始运行") : s === "idle" ? tr("本轮结束") : s === "failed" ? tr("运行失败") : s === "cancelled" ? tr("已取消") : s;
  const detail = s === "running" ? ev.payload.input : s === "failed" ? ev.payload.input : "";
  return (
    <div className={`tl-state is-${s}`}>
      <span className="tl-state-line" />
      <span className="tl-state-label">{label}{detail ? <span className="tl-state-detail"> · {detail}</span> : null} · {clockTime(ev.at)}</span>
      <span className="tl-state-line" />
    </div>
  );
}

export function EventView({ ev, learned, session }: { ev: TaskEvent; learned?: boolean; session?: string }) {
  const p = ev.payload;
  switch (ev.type) {
    case "memory_context":
      return <MemoryContext items={p.included} href="#/memory"/>;
    case "user":
      return <div className="tl-user"><div className="bubble"><RichText text={p.text ?? ""} />{p.mode === "steer" ? <small className="chat-queued">{tr("已追加到本轮")}</small> : p.effort !== undefined && <small className="chat-queued">{tr("思考 ·")} {effortName(p.effort)}</small>}<TurnMemory payload={p}/></div></div>;
    case "text":
      return <div className="tl-text"><Md text={p.text ?? ""} session={p.is_error ? undefined : session} seq={ev.seq} /></div>;
    case "thinking":
      return (
        <details className="tl-thinking">
          <summary><Brain size={13} /> {tr("思考")}</summary>
          <div className="tl-thinking-body">{p.text}</div>
        </details>
      );
    case "state":
      return <StateDivider ev={ev} />;
    case "log":
      return <div className="tl-log">{p.text}</div>;
    case "error":
      return <div className="tl-error"><CircleAlert size={13} /> {p.text}</div>;
    case "team_round":
      return (
        <div className="tl-state is-team">
          <span className="tl-state-line" />
          <span className="tl-state-label"><Users size={12} /> {tr("第 {0} 轮：派出 {1} 个子任务 ·", p.round, p.subtasks?.length ?? 0)} {clockTime(ev.at)}</span>
          <span className="tl-state-line" />
        </div>
      );
    case "team_results":
      return (
        <details className="tl-thinking tl-team-results">
          <summary><Users size={13} /> {tr("第 {0} 轮结果已交给主 Agent 汇总", p.round)}</summary>
          <div className="tl-thinking-body"><Md text={p.text ?? ""}/></div>
        </details>
      );
    case "result":
      return (
        <div className={`tl-result${p.is_error ? " is-error" : ""}`}>
          <div className="tl-result-head">{p.is_error ? tr("失败") : tr("结果")}<TurnUsage {...p}/></div>
          <Md text={p.text ?? ""} session={p.is_error ? undefined : session} seq={ev.seq} />
          {!learned && !p.is_error && p.text && <Contribute text={p.text} source={"任务结果 · " + ev.at} />}
        </div>
      );
  }
  return null;
}

function ReplyCard({ task, reply }: { task: Task; reply: string }) {
  const [text, setText] = useState(reply);
  const [target, setTarget] = useState<Conversation>();
  const [state, setState] = useState<"idle" | "sending" | "sent" | "unsupported">("idle");
  const [err, setErr] = useState("");
  const key = useRef<{ key: string; text: string } | null>(null);
  useEffect(() => { setText(reply); setState("idle"); setErr(""); key.current = null; }, [task.id, reply]);

  useEffect(() => {
    let active = true;
    api.conversation(task.conversation_id).then((c) => {
      if (active) setTarget(c);
    }).catch(() => { if (active) setState("unsupported"); });
    return () => { active = false; };
  }, [task.conversation_id]);
  const send = async () => {
    if (!target?.can_send || target.id !== task.conversation_id) return;
    const t = text.trim();
    if (!t || state === "sending" || state === "sent") return;
    if (target.source.startsWith("extension:") && !confirm(tr("确认以本人身份发送至「{0}」？\n\n{1}", target.title, t))) return;
    if (!key.current || key.current.text !== t) key.current = { key: newOpKey(), text: t };
    setState("sending"); setErr("");
    try {
      await api.send(task.conversation_id, t, key.current.key);
      setState("sent");
    } catch (e) {
      if (e instanceof ApiError && e.status === 501) { setState("unsupported"); return; }
      if (e instanceof ApiError && ![409, 504].includes(e.status)) key.current = null;
      setErr(e instanceof ApiError && e.status === 409 ? tr("这条回复还在发送中") : e instanceof ApiError && e.status === 504 ? e.message : tr("发送失败：{0}", (e as Error).message));
      setState("idle");
    }
  };

  return (
    <div className="reply-card">
      <div className="reply-card-head"><Reply size={14} /> {target ? tr("发回 {0} · {1}", PLATFORM[target.platform]?.label ?? target.source, target.title) : tr("回复草稿")} <span className="muted">{tr("· 确认后发送")}</span></div>
      <textarea value={text} onChange={(e) => setText(e.target.value)} disabled={state === "sent"} rows={3} />
      <div className="reply-card-actions">
        {state === "sent" ? (
          <span className="reply-sent"><Check size={14} /> {tr("已发送")}</span>
        ) : state === "unsupported" || (target && !target.can_send) ? (
          <>
            <span className="muted">{tr("该渠道暂不支持发送，请复制后在客户端回复")}</span>
            <button className="btn btn-ghost" onClick={() => navigator.clipboard?.writeText(text)}><Copy size={13} /> {tr("复制")}</button>
          </>
        ) : (
          <>
            {err && <span className="composer-err">{err}</span>}
            <button className="btn btn-primary" disabled={!target?.can_send || !text.trim() || state === "sending"} onClick={send}>
              <SendHorizontal size={14} /> {state === "sending" ? tr("发送中…") : tr("发送")}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export function TaskDetail({ summary, displayTitle, taskId, version, onChanged, onOpen, onParent = onOpen, agentTitles = {} }: {
  summary?: Task;
  displayTitle?: string;
  taskId: string; version: number; onChanged: () => void; onOpen: (id: string) => void; onParent?: (id: string) => void; agentTitles?: Record<string, string>;
}) {
  const [detail, setTask] = useState<Task>();
  // A list row can paint cached history immediately, but it has no controls.
  const task = detail ?? summary;
  const { events, loaded, error: syncError } = useTranscript(taskId, task && isLive(task.status));
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [err, setErr] = useState("");
  const [input, setInput] = useSessionDraft("task:" + taskId);
  const [pendingEffort, setPendingEffort] = useSessionDraft("task-effort:" + taskId);
  const adjustable = task?.id === taskId && task.team?.role !== "main" && !task.id.startsWith("delivery-") && task.status !== "done";
  const { catalog, retry, enabled } = useSessionCatalog(adjustable ? task.node : undefined, task?.workspace, task?.runtime);
  const savedEffort = task?.team?.selection?.effort ?? task?.effort ?? "";
  const effort = pendingEffort ? pendingEffort.slice(1) : savedEffort;
  const submission = useSubmission("task:" + taskId);
  const busy = submission.busy || !detail;
  const confirmClose = useConfirmation();
  const [deferred, defer] = useState<Delivery>();
  const pending = task?.controls?.pending;
  const canQueue = task?.status === "running" || task?.status === "queued";
  const ticket = canQueue ? task.controls?.ticket : undefined;
  const [revision, refresh] = useState(0);
  const [actionErr, setActionErr] = useState("");
  const feedbackId = useId();
  const [copied, setCopied] = useState(false);

  // AgentPanel keys this component by taskId. Background reads outlive the
  // panel, while controls and approvals are always fetched for this mount.
  const load = useStatusRead(async signal => {
    await Promise.all([
      api.task(taskId, signal).then(t => {
        if (!signal.aborted) { setTask(t); setErr(""); }
      }).catch(e => { if (!signal.aborted) setErr(String(e.message ?? e)); }),
      api.approvals(false, taskId, signal).then(a => {
        if (!signal.aborted) setApprovals(a);
      }).catch(() => {}),
    ]);
  });
  useEffect(() => { void load(); }, [load, version, revision]);

  const { scroller, follow: stick } = useFollowTail([events, !!task]);

  const rows = useMemo(() => toRows(toItems(events)), [events]);
  const handled = useMemo(() => memoryReplies(events), [events]);
  const byId = useMemo(() => Object.fromEntries(approvals.map((a) => [a.id, a])), [approvals]);
  const reply = task?.conversation_id ? extractReply(task.result) : null;

  const act = (fn: () => Promise<unknown>, send = false) => {
    setActionErr("");
    return submission.run(async () => {
      try { await fn(); }
      catch (reason) { throw send ? sendFailure(reason) : reason; }
    }, onChanged).finally(() => {
      void refreshTranscript(taskId);
      refresh(value => value + 1);
    });
  };
  const submit = (steer = false) => {
    const t = input.trim();
    if (!detail || !t || submission.pending() || !task || task.id !== taskId || (steer && !ticket)) return;
    if (canQueue) {
      if (task.controls?.queue) {
        if (!steer && pending) {
          setActionErr(tr("已有待发消息，请先撤回或等待发送。"));
          return;
        }
        void act(async () => {
          await api.taskAction(taskId, steer ? { mode: "steer", text: t, ticket } :
            { mode: "queue", text: t, turn_at: task.turn_at, effort: adjustable && pendingEffort ? effort : undefined });
          setInput("");
          if (!steer) setPendingEffort("");
          stick.current = true;
        }, true);
        return;
      }
      if (!deferred) defer({ text: input, target: taskId, until: Date.now() + 300000 });
      return;
    }
    if (!canContinue(task.status)) {
      setActionErr(tr("请先处理当前审批，草稿已保留。"));
      return;
    }
    void act(async () => {
      await api.taskInput(task.id, t, adjustable && pendingEffort ? effort : undefined);
      setInput(""); setPendingEffort("");
      stick.current = true;
    }, true);
  };

  useEffect(() => {
    if (!deferred || !task || task.id !== taskId) return;
    const state = deliveryState(deferred, taskId, input, !busy && task.status === "idle");
    if (state === "cancel" || !["running", "queued", "idle"].includes(task.status)) {
      defer(undefined);
      setActionErr(tr("等待结束，未发送。请核对会话和草稿。"));
    } else if (state === "send") {
      defer(undefined);
      submit();
    } else {
      const timer = setTimeout(() => {
        defer(undefined); setActionErr(tr("等待超时，未发送。草稿已保留。"));
      }, deferred.until - Date.now());
      return () => clearTimeout(timer);
    }
  }, [deferred, taskId, task?.status, busy, input]);

  if (err && !task) return <div className="thread-empty error">{tr("加载失败：")}{err}</div>;
  if (!task || task.id !== taskId) return <div className="thread-empty">{tr("加载中…")}</div>;
  const st = STATUS[task.status];
  const missingThread = (task.runtime === "t3" || task.runtime === "traecli") &&
    !task.session_id && canContinue(task.status);
  const live = isLive(task.status);
  const { idleKeys, liveKeys, queueKeys, noSteer } = composerHints(tr);
  const keys = ticket ? liveKeys : canQueue ? queueKeys : live ? tr("Shift+Enter 换行") : idleKeys;
  const delivery = task.id.startsWith("delivery-");
  const composerError = actionErr || submission.error;
  // Android WebView needs the live region before the failed request returns.
  // Inserting the region with the error can leave it out of the accessibility tree.
  const feedback = <div id={feedbackId} role="alert" aria-atomic="true" className="composer-err">{composerError}</div>;
  const stop = () => {
    if (busy || !live) return;
    // A local wait must never send the draft when cancellation settles.
    defer(undefined);
    void act(() => api.taskCancel(task.id));
  };
  const stopAction = live ? { kind: taskStopKind(task), onStop: stop, disabled: busy, shortcut: !deferred && !delivery } : undefined;

  return (
    <section className="task-detail" aria-label={task.title}>
      <header className="thread-head task-head task-conversation">
        <div className="thread-title">
          <span className="thread-name">{displayTitle ?? task.title}</span>
          <span className="thread-meta task-meta">
            <span className={`task-pill tone-${st.tone}`}>{st.label}</span>
            {task.agent && <span className="task-agent">{agentTitles[task.agent] ?? task.agent}</span>}
            <span className="task-chip">{task.node}</span>
            <span className="task-chip">{task.workspace}</span>
            <span className="task-chip">{RUNTIME_LABEL[task.runtime] ?? task.runtime}</span>
            {task.cost_usd > 0 && <span className="task-cost">${task.cost_usd.toFixed(2)}</span>}
          </span>
        </div>
        <div className="thread-actions">
          {canContinue(task.status) && (
            <button className="btn btn-quiet task-close" aria-label={tr("关闭任务")} title={tr("关闭任务")} disabled={busy} onClick={confirmClose.show}><Ban size={16} /><span>{tr("关闭任务")}</span></button>
          )}
        </div>
      </header>
      {confirmClose.open && <ActionDialog className="draft-confirm" title={tr("关闭任务")} busy={busy} onDismiss={confirmClose.close}>
        <h3>{tr("关闭「{0}」？", displayTitle ?? task.title)}</h3>
        <p>{tr("关闭后无法继续追问。")}{input && tr("本机还有未发送的草稿。")}</p>
        <footer>
          <button data-initial-focus className="btn btn-quiet" disabled={busy} onClick={confirmClose.close}>{tr("取消")}</button>
          <button className="btn btn-danger" disabled={busy || !canContinue(task.status)}
            onClick={() => { confirmClose.close(); void act(() => api.taskClose(task.id)); }}>{tr("关闭任务")}</button>
        </footer>
      </ActionDialog>}
      {task.parent_id && task.team?.role !== "note" && (
        <button className="task-parent" onClick={() => onParent(task.parent_id!)}>
          <ArrowUpLeft size={12} /> {tr("团队任务的第 {0} 轮子任务 · 返回主 Agent", task.team?.round ?? 1)}
        </button>
      )}
      {detail && isLead(task) && <TeamPanel task={task} version={version} onOpen={onOpen} onChanged={onChanged} agentTitles={agentTitles} />}
      {task.workdir && (
        <button className="task-workdir" title={tr("复制工作目录路径")} onClick={() => {
          navigator.clipboard?.writeText(task.workdir).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); }).catch(() => {});
        }}>
          <Copy size={12} /> <span>{task.workdir}</span> {copied && <span className="task-copied">{tr("已复制")}</span>}
        </button>
      )}

      <div className="thread-body task-body" ref={scroller}>
        {(!!syncError || !!err) && <div className="tl-error" role="status">{tr("进度更新中断，正在自动重试。")}</div>}
        {!syncError && !loaded && <div className="thread-empty">{tr("加载中…")}</div>}
        {!syncError && loaded && rows.length === 0 && !task.error && <div className="thread-empty">{live ? tr("等待 Agent 输出…") : tr("暂无会话记录")}</div>}
        {rows.map((r) => r.kind === "steps" ? (
          <Steps key={r.tools[0].ev.seq} tools={r.tools} live={r.tail && isLive(task.status)} />
        ) : (
          <Fragment key={r.it.ev.seq}>
            {r.it.kind === "tool" ? <ToolRow ev={r.it.ev} result={r.it.result} />
              : r.it.ev.type === "approval" ? <ApprovalCard ev={r.it.ev} approval={r.it.ev.payload.id ? byId[r.it.ev.payload.id] : undefined} onDecided={onChanged} />
              : <EventView ev={r.it.ev} session={task.id} learned={handled.has(r.it.ev.seq)} />}
          </Fragment>
        ))}
        {task.error && task.status === "failed" && !events.some((e) => e.type === "state" && e.payload.text === "failed") && (
          <div className="tl-error"><CircleAlert size={13} /> {task.error}</div>
        )}
        {detail && reply && !isLive(task.status) && <ReplyCard key={task.id + ":" + task.conversation_id} task={task} reply={reply} />}
      </div>

      {isLive(task.status) && <RunningBar task={task} />}
      {delivery ? <div className="composer turn-footer">
        <span>{tr("交付步骤只供查阅。需要修改时请在飞书项目交付页退回。")}</span>
        {feedback}
        {stopAction && <TurnStop {...stopAction} describedBy={composerError ? feedbackId : undefined}/>}
      </div> : <div className="composer task-composer">
        {pending && <div className="delivery-wait" role="status">
          <span className="pending-text">{pending.error || tr("已排到下一轮，可离开此页")} · {pending.text}</span>
          <button disabled={busy} onClick={() => act(async () => {
            await api.taskAction(taskId, { mode: "withdraw", ticket: pending.id });
            setInput(input ? input + "\n" + pending.text : pending.text);
            if (!input) {
              setPendingEffort(pending.effort === undefined ? "" : ":" + pending.effort);
            }
          })}>{pending.error ? tr("取回草稿") : tr("撤回编辑")}</button>
        </div>}
        {missingThread && <div role="status">
          {tr("没有收到原会话编号，无法追问。请先在")} {RUNTIME_LABEL[task.runtime]} {tr("核对执行情况，避免重复提交。")}
          <a className="btn btn-ghost" href={"#/new?tool=" + task.runtime}>{tr("新建")} {RUNTIME_LABEL[task.runtime]} {tr("会话")}</a>
        </div>}
        {(!missingThread || input) && <textarea rows={2} aria-label={tr("继续会话")} title={keys} readOnly={missingThread || busy} enterKeyHint="send" value={input} disabled={task.status === "done"}
          aria-describedby={composerError ? feedbackId : undefined}
          placeholder={task.status === "done" ? tr("任务已关闭") : task.status === "waiting_approval" ? tr("等待审批中，可以先写草稿") :
            ticket ? tr("补充本轮要求，或排到下一轮…") :
            live ? tr("当前无法插话，可以排到下一轮") : isLead(task) ? tr("和主 Agent 讨论或调整计划…") : tr("继续追问或补充要求…")}
          onChange={e => { defer(undefined); submission.dismiss(); setActionErr(""); setInput(e.target.value); }}
          onKeyDown={event => !missingThread && composerKeyDown(event, {
            submit: () => {
              if (canQueue && !ticket) setActionErr(pending ? tr("已有待发消息，请先撤回或等待发送。") : noSteer);
              else submit(!!ticket);
            },
            queue: canQueue ? () => submit() : undefined,
            stop: deferred ? () => defer(undefined) : live ? stop : undefined,
          })} />}
        {feedback}
        {!missingThread && <div className="composer-toolbar">
          {deferred ? <div role="status" className="delivery-wait">{tr("此任务仅支持留在页面等待，离开将取消待发")}<button onClick={() => defer(undefined)}>{tr("取消发送")}</button></div> :
            <>{enabled && <EffortPicker settingsHref={reasoningSettings} catalog={catalog} model={task.team?.selection?.model || task.model} value={effort}
              disabled={busy} retry={retry} onChange={level => { submission.dismiss(); setActionErr(""); setPendingEffort(level === savedEffort ? "" : ":" + level); }}/>}
            <span className="key-guide">{keys}</span></>}
          <div className="composer-send">
            {!deferred && canQueue && !!input.trim() && <TurnOptions disabled={busy} queueDisabled={!!pending}
              onQueue={() => submit()} onSteer={ticket ? () => submit(true) : undefined}/>}
            <TurnButton stop={stopAction} describedBy={composerError ? feedbackId : undefined}
              disabled={busy || !input.trim() || task.status === "done" || !!deferred}
              onSend={() => submit()}/>
          </div>
        </div>}
      </div>}
    </section>
  );
}
