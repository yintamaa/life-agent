import {
  RecoveryBanner,
  approvalSync,
  describeFailure,
  isUncertainFailure,
  shouldKeepOpKey,
  uncertainSubmits,
  useApprovalSync,
  useRecoveryFocus,
  useUncertainSubmit,
} from "../packages/controls";
import { sendOnEnter, deliveryState, type Delivery } from "../packages/composer";
import { useSessionCatalog } from "./useSessionCatalog";
import { effortName, EffortPicker } from "../packages/model-picker";
import { useSessionDraft } from "../lib/useSessionDraft";
import { Contribute } from "./Knowledge";
import {
  ArrowUpLeft, Ban, Brain, Check, ChevronRight, CircleAlert, Copy, CornerDownLeft, FileText, Reply, SendHorizontal, ShieldAlert,
  ShieldCheck, ShieldX, Square, Terminal, Users, Wrench, X,
} from "lucide-react";
import { TeamPanel } from "./TeamPanel";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, ApiError, newOpKey } from "../api";
import { clockTime } from "../lib/time";
import { useNow } from "../lib/useNow";
import { Md } from "../lib/md";
import { activityLine, elapsed, taskAgentState } from "../lib/agents";
import { StatusMark } from "./StatusMark";
import { inTurn } from "./AgentRow";
import { canContinue, countdown, extractReply, isLead, isLive, RUNTIME_LABEL, splitFences, STATUS } from "../lib/task";
import { PLATFORM } from "../platform";
import type { Approval, Conversation, Task, TaskEvent } from "../types";

/** Preserve literal user text and fences unless it contains a table or schedule. */
export function RichText({ text }: { text: string }) {
  const fallback = splitFences(text).map((s, i) => s.kind === "code"
    ? <pre key={i} className="tl-pre" data-lang={s.lang || undefined}><code>{s.text}</code></pre>
    : <span key={i} className="tl-prose">{s.text}</span>);
  return <Md text={text} fallback={fallback}/>;
}

const TOOL_ICON: Record<string, typeof Terminal> = { Bash: Terminal, shell: Terminal, exec: Terminal, Read: FileText, Edit: FileText, Write: FileText };

type Item =
  | { kind: "event"; ev: TaskEvent }
  | { kind: "tool"; ev: TaskEvent; result?: TaskEvent };

/** Pair each tool call with the tool_result that follows it. */
export function toItems(events: TaskEvent[]): Item[] {
  const items: Item[] = [];
  for (const [i, ev] of events.entries()) {
    if (ev.type === "session") continue;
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
        <span className="tl-tool-name">{tool}</span>
        <span className="tl-tool-input">{ev.payload.input}</span>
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
    const k = STEP_KIND.find(([re]) => re.test(t.ev.payload.tool ?? ""))?.[1] ?? "其他";
    n[k] = (n[k] ?? 0) + 1;
  }
  return Object.entries(n).map(([k, c]) => `${k} ${c}`).join(" · ");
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
        <span>{open || !live ? `${tools.length} 步` : `前面还有 ${hidden} 步`}</span>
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
      {task.turn_at && inTurn(task.status) && <span className="run-bar-time">已运行 {elapsed(task.turn_at, now)}</span>}
    </div>
  );
}

export function ApprovalCard({ ev, approval, approvalState = "ready", onRetryApprovals, onDecided }: {
  ev: TaskEvent;
  approval?: Approval;
  approvalState?: "loading" | "ready" | "error";
  onRetryApprovals?: () => void;
  onDecided: () => void;
}) {
  const p = ev.payload;
  const sync = useApprovalSync();
  const [note, setNote] = useState("");
  const shared = p.id ? sync.decisions.get(p.id) : undefined;
  const busy = !!p.id && sync.inFlight.has(p.id);
  const terminal = approval && ["allowed", "denied", "expired"].includes(approval.status)
    ? (approval.status as "allowed" | "denied" | "expired")
    : undefined;
  const expires = approval?.expires_at ?? p.expires_at ?? "";
  const canCheckExpiry = !shared && !terminal && approvalState === "ready" && approval?.status === "pending";
  const now = useNow(canCheckExpiry);
  const left = expires ? countdown(expires, now) : null;
  const expired = canCheckExpiry && expires !== "" && left === null;

  const decide = async (allow: boolean) => {
    if (!p.id || busy || shared || terminal || approvalState !== "ready" || approval?.status !== "pending") return;
    if (expires && Date.parse(expires) <= Date.now()) {
      approvalSync.finish(p.id, { status: "expired", note: "审批已过期（自动拒绝）", at: Date.now() });
      setNote("Agent 已不再等待（超时自动拒绝）");
      return;
    }
    if (!approvalSync.start(p.id)) return;
    setNote("");
    try {
      const r = await api.decide(p.id, allow);
      if (r.conflict === "already") {
        const st = r.approval.status === "allowed" || r.approval.status === "denied" || r.approval.status === "expired"
          ? r.approval.status : "uncertain";
        const msg = `已在其他设备处理：${st === "allowed" ? "允许" : st === "denied" ? "拒绝" : st === "expired" ? "已过期" : "结果待核对"}`;
        approvalSync.finish(p.id, { status: st, decidedBy: r.approval.decided_by, note: msg, at: Date.now() });
        setNote(msg);
      } else if (r.conflict === "expired") {
        const msg = "Agent 已不再等待（超时自动拒绝）";
        approvalSync.finish(p.id, { status: "expired", note: msg, at: Date.now() });
        setNote(msg);
      } else if (r.conflict === "uncertain") {
        const msg = "结果待核对：服务端返回状态异常，请先刷新确认执行情况";
        approvalSync.finish(p.id, { status: "uncertain", decidedBy: r.approval.decided_by, note: msg, at: Date.now() });
        setNote(msg);
      } else {
        approvalSync.finish(p.id, { status: allow ? "allowed" : "denied", decidedBy: r.approval.decided_by, at: Date.now() });
      }
      onDecided();
    } catch (e) {
      const uncertain = isUncertainFailure(e) || (e instanceof ApiError && e.status === 410);
      const msg = uncertain ? `结果待核对：${describeFailure(e)}` : `操作失败：${describeFailure(e)}`;
      approvalSync.finish(p.id, uncertain ? { status: "uncertain", note: msg, at: Date.now() } : undefined);
      setNote(msg);
    }
  };

  let shown: "pending" | "allowed" | "denied" | "expired" | "locked" | "uncertain" = "locked";
  let lockReason = "";
  if (shared) {
    shown = shared.status;
  } else if (terminal) {
    shown = terminal;
  } else if (!p.id) {
    shown = "locked";
    lockReason = "缺少审批编号，已禁止直接操作，请刷新核对。";
  } else if (approvalState === "loading") {
    shown = "locked";
    lockReason = "正在核对审批状态…";
  } else if (approvalState === "error") {
    shown = "locked";
    lockReason = "审批状态未能同步，已暂停操作以防误批。";
  } else if (!approval) {
    shown = "locked";
    lockReason = "未在最近 200 条审批记录中找到此项，已禁止直接操作，请先刷新核对。";
  } else if (expired) {
    shown = "expired";
  } else if (approval.status === "pending") {
    shown = "pending";
  } else {
    shown = "locked";
    lockReason = "当前审批状态待核对，请刷新后再试。";
  }

  const decidedBy = shared?.decidedBy ?? approval?.decided_by;
  const shownNote = note || shared?.note || "";
  const heading = shown === "pending" ? "等待审批"
    : shown === "allowed" ? "已允许"
    : shown === "denied" ? "已拒绝"
    : shown === "expired" ? "已过期（自动拒绝）"
    : shown === "uncertain" ? "结果待核对"
    : approvalState === "loading" ? "正在核对审批" : "审批状态待核对";

  return (
    <div className={`tl-approval is-${shown === "locked" || shown === "uncertain" ? "pending" : shown}`}>
      <div className="tl-approval-head">
        {shown === "allowed" ? <ShieldCheck size={15} /> : shown === "denied" ? <ShieldX size={15} /> : <ShieldAlert size={15} />}
        <span className="tl-approval-title">
          {heading}
          <span className="tl-approval-tool"> · {p.tool}</span>
        </span>
        {shown === "pending" && left && <span className="tl-countdown" title="超时后自动拒绝">{left}</span>}
        {decidedBy && (shown === "allowed" || shown === "denied") && <span className="tl-approval-by">{decidedBy}</span>}
      </div>
      <pre className="tl-pre tl-approval-input">{p.input}</pre>
      {p.reason && <div className="tl-approval-reason">{p.reason}</div>}
      {shown === "pending" && (
        <div className="tl-approval-actions">
          <button className="btn btn-allow" disabled={busy} onClick={() => decide(true)}><Check size={14} /> 允许</button>
          <button className="btn btn-ghost" disabled={busy} onClick={() => decide(false)}><X size={14} /> 拒绝</button>
        </div>
      )}
      {(shown === "locked" || shown === "uncertain") && (
        <div className="approval-locked" role={approvalState === "loading" ? "status" : "alert"}>
          <span>{lockReason || shownNote || "结果待核对，请刷新确认"}</span>
          {onRetryApprovals && approvalState !== "loading" && (
            <button type="button" className="recovery-btn" onClick={onRetryApprovals}>重新核对</button>
          )}
        </div>
      )}
      {shownNote && shown !== "locked" && shown !== "uncertain" && <div className="tl-approval-note" role="status">{shownNote}</div>}
    </div>
  );
}

function StateDivider({ ev }: { ev: TaskEvent }) {
  const s = ev.payload.text;
  const label = s === "running" ? "开始运行" : s === "idle" ? "本轮结束" : s === "failed" ? "运行失败" : s === "cancelled" ? "已取消" : s;
  const detail = s === "running" ? ev.payload.input : s === "failed" ? ev.payload.input : "";
  return (
    <div className={`tl-state is-${s}`}>
      <span className="tl-state-line" />
      <span className="tl-state-label">{label}{detail ? <span className="tl-state-detail"> · {detail}</span> : null} · {clockTime(ev.at)}</span>
      <span className="tl-state-line" />
    </div>
  );
}

export function EventView({ ev }: { ev: TaskEvent }) {
  const p = ev.payload;
  switch (ev.type) {
    case "user":
      return <div className="tl-user"><div className="bubble"><RichText text={p.text ?? ""} />{p.effort !== undefined && <small className="chat-queued">思考 · {effortName(p.effort)}</small>}</div></div>;
    case "text":
      return <div className="tl-text"><Md text={p.text ?? ""} /></div>;
    case "thinking":
      return (
        <details className="tl-thinking">
          <summary><Brain size={13} /> 思考</summary>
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
          <span className="tl-state-label"><Users size={12} /> 第 {p.round} 轮：派出 {p.subtasks?.length ?? 0} 个子任务 · {clockTime(ev.at)}</span>
          <span className="tl-state-line" />
        </div>
      );
    case "team_results":
      return (
        <details className="tl-thinking tl-team-results">
          <summary><Users size={13} /> 第 {p.round} 轮结果已交给主 Agent 汇总</summary>
          <div className="tl-thinking-body"><Md text={p.text ?? ""}/></div>
        </details>
      );
    case "result":
      return (
        <div className={`tl-result${p.is_error ? " is-error" : ""}`}>
          <div className="tl-result-head">{p.is_error ? "失败" : "结果"}{p.cost_usd ? <span className="tl-cost">${p.cost_usd.toFixed(2)}</span> : null}</div>
          <Md text={p.text ?? ""} />
          {!p.is_error && p.text && <Contribute text={p.text} source={"任务结果 · " + ev.at} />}
        </div>
      );
  }
  return null;
}

function ReplyCard({ task, reply }: { task: Task; reply: string }) {
  const [text, setText] = useState(reply);
  const [target, setTarget] = useState<Conversation>();
  const [state, setState] = useState<"checking" | "check_error" | "idle" | "sending" | "sent" | "unsupported">("checking");
  const [checkErr, setCheckErr] = useState("");
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const key = useRef<{ key: string; text: string } | null>(null);
  useEffect(() => {
    setText(reply);
    setTarget(undefined);
    setState("checking");
    setCheckErr("");
    setErr("");
    key.current = null;
    setAttempt(a => a + 1);
  }, [task.id, task.conversation_id, reply]);

  useEffect(() => {
    let active = true;
    setState("checking");
    api.conversation(task.conversation_id).then((c) => {
      if (!active) return;
      setTarget(c);
      setCheckErr("");
      setState(c.can_send ? "idle" : "unsupported");
    }).catch((e) => {
      if (!active) return;
      if (e instanceof ApiError && (e.status === 404 || e.status === 501)) {
        setCheckErr("");
        setState("unsupported");
      } else {
        setCheckErr(describeFailure(e));
        setState("check_error");
      }
    });
    return () => { active = false; };
  }, [task.conversation_id, attempt]);

  const send = async () => {
    if (!target?.can_send || target.id !== task.conversation_id) return;
    const t = text.trim();
    if (!t || state !== "idle") return;
    if (target.source.startsWith("extension:") && !confirm(`确认以本人身份发送至「${target.title}」？\n\n${t}`)) return;
    if (!key.current || key.current.text !== t) key.current = { key: newOpKey(), text: t };
    setState("sending");
    // Keep any existing error banner mounted until the request finishes to prevent layout shift.
    try {
      await api.send(task.conversation_id, t, key.current.key);
      setErr("");
      setState("sent");
    } catch (e) {
      if (e instanceof ApiError && e.status === 501) { setErr(""); setState("unsupported"); return; }
      if (!shouldKeepOpKey(e)) key.current = null;
      const msg = e instanceof ApiError && e.status === 409
        ? "这条回复还在发送中，请稍候核对原会话"
        : isUncertainFailure(e)
        ? `发送结果未确认（${describeFailure(e)}）。草稿与原请求号已保留，请先在原会话核对是否已送达`
        : `发送失败：${describeFailure(e)}`;
      setErr(msg);
      setState("idle");
    }
  };

  const copyDraft = () => {
    navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); }).catch(() => {});
  };

  return (
    <div className="reply-card">
      <div className="reply-card-head"><Reply size={14} /> {target ? `发回 ${PLATFORM[target.platform]?.label ?? target.source} · ${target.title}` : "回复草稿"} <span className="muted">· 确认后发送</span></div>
      <textarea value={text} onChange={(e) => setText(e.target.value)} disabled={state === "sent" || state === "sending"} rows={3} />
      {(state === "check_error" || (state === "checking" && !!checkErr)) && (
        <RecoveryBanner
          className="reply-card-status"
          compact
          title="未能检查该会话的发送权限"
          detail={checkErr}
          retrying={state === "checking"}
          retryLabel="重试检查"
          onRetry={() => setAttempt(a => a + 1)}
        />
      )}
      {state === "unsupported" && (
        <div className="reply-card-status muted" role="status">该渠道暂不支持直接发送，请复制后在客户端回复</div>
      )}
      {err && state !== "unsupported" && state !== "sent" && (
        <div className="reply-card-status" role={state === "sending" ? "status" : "alert"}>
          <span className="composer-err">{state === "sending" ? "正在重新发送…" : err}</span>
        </div>
      )}
      <div className="reply-card-actions">
        {state === "sent" ? (
          <span className="reply-sent"><Check size={14} /> 已发送</span>
        ) : (
          <>
            <button type="button" className="btn btn-ghost" onClick={copyDraft}><Copy size={13} /> {copied ? "已复制" : "复制"}</button>
            {state !== "unsupported" && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={state !== "idle" || !target?.can_send || !text.trim()}
                onClick={send}
              >
                <SendHorizontal size={14} /> {state === "checking" ? "检查权限中…" : state === "sending" ? "发送中…" : "发送"}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function TaskDetail({ displayTitle, hubBanner, taskId, version, onChanged, onOpen, onParent = onOpen, agentTitles = {} }: {
  displayTitle?: string;
  hubBanner?: ReactNode;
  taskId: string; version: number; onChanged: () => void; onOpen: (id: string) => void; onParent?: (id: string) => void; agentTitles?: Record<string, string>;
}) {
  const [task, setTask] = useState<Task | null>(null);
  const [events, setEvents] = useState<TaskEvent[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const knownApprovals = useRef(new Map<string, Approval>());
  const [taskErr, setTaskErr] = useState("");
  const [eventsState, setEventsState] = useState<"loading" | "ready" | "error">("loading");
  const [eventsErr, setEventsErr] = useState("");
  const [approvalsState, setApprovalsState] = useState<"loading" | "ready" | "error">("loading");
  const [approvalsErr, setApprovalsErr] = useState("");
  const [retrying, setRetrying] = useState(false);
  const [input, setInput, inputRev] = useSessionDraft("task:" + taskId);
  const [pendingEffort, setPendingEffort] = useSessionDraft("task-effort:" + taskId);
  const uncertain = useUncertainSubmit("task:" + taskId);
  const adjustable = task?.id === taskId && task.team?.role !== "main" && !task.id.startsWith("delivery-") && task.status !== "done";
  const { catalog, retry, enabled } = useSessionCatalog(adjustable ? task.node : undefined, task?.workspace, task?.runtime);
  const savedEffort = task?.team?.selection?.effort ?? task?.effort ?? "";
  const effort = pendingEffort ? pendingEffort.slice(1) : savedEffort;
  const posting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [deferred, defer] = useState<Delivery>();
  const [actionErr, setActionErr] = useState("");
  const [copied, setCopied] = useState(false);
  const lastSeq = useRef(0);
  const current = useRef(taskId);
  const scroller = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLSpanElement>(null);
  const stick = useRef(true);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // Per-resource coalesced in-flight tracking prevents 5s polling from starving 6s reads.
  const taskReqSeq = useRef(0);
  const eventsReqSeq = useRef(0);
  const approvalsReqSeq = useRef(0);
  const inFlight = useRef<{ task?: Promise<boolean>; events?: Promise<boolean>; approvals?: Promise<boolean> }>({});

  const loadTask = useCallback((id: string, force = false): Promise<boolean> => {
    if (!force && inFlight.current.task) return inFlight.current.task;
    const seq = ++taskReqSeq.current;
    const p = api.task(id).then((t) => {
      if (!mounted.current || current.current !== id || seq !== taskReqSeq.current) return false;
      setTask(t);
      setTaskErr("");
      return true;
    }).catch((e) => {
      if (!mounted.current || current.current !== id || seq !== taskReqSeq.current) return false;
      setTaskErr(describeFailure(e));
      return false;
    }).finally(() => { if (inFlight.current.task === p) delete inFlight.current.task; });
    inFlight.current.task = p;
    return p;
  }, []);

  const loadEvents = useCallback((id: string, force = false): Promise<boolean> => {
    if (!force && inFlight.current.events) return inFlight.current.events;
    const seq = ++eventsReqSeq.current;
    const p = (async () => {
      try {
        // Catch up to the latest page (backend caps each page at 500 events).
        for (let page = 0; page < 20; page++) {
          const evs = await api.taskEvents(id, lastSeq.current);
          if (!mounted.current || current.current !== id || seq !== eventsReqSeq.current) return false;
          if (evs.length) {
            const fresh = evs.filter((e) => e.seq > lastSeq.current);
            if (fresh.length) {
              lastSeq.current = fresh[fresh.length - 1].seq;
              setEvents((prev) => [...prev, ...fresh]);
            }
          }
          if (evs.length < 500) break;
        }
        if (!mounted.current || current.current !== id || seq !== eventsReqSeq.current) return false;
        setEventsState("ready");
        setEventsErr("");
        return true;
      } catch (e) {
        if (!mounted.current || current.current !== id || seq !== eventsReqSeq.current) return false;
        setEventsState("error");
        setEventsErr(describeFailure(e));
        return false;
      }
    })().finally(() => { if (inFlight.current.events === p) delete inFlight.current.events; });
    inFlight.current.events = p;
    return p;
  }, []);

  const loadApprovals = useCallback((id: string, force = false): Promise<boolean> => {
    if (!force && inFlight.current.approvals) return inFlight.current.approvals;
    const seq = ++approvalsReqSeq.current;
    const p = api.approvals(false, id).then((list) => {
      if (!mounted.current || current.current !== id || seq !== approvalsReqSeq.current) return false;
      for (const item of list) {
        if (["allowed", "denied", "expired"].includes(item.status)) knownApprovals.current.set(item.id, item);
      }
      setApprovals(list);
      setApprovalsState("ready");
      setApprovalsErr("");
      return true;
    }).catch((e) => {
      if (!mounted.current || current.current !== id || seq !== approvalsReqSeq.current) return false;
      setApprovalsState("error");
      setApprovalsErr(describeFailure(e));
      return false;
    }).finally(() => { if (inFlight.current.approvals === p) delete inFlight.current.approvals; });
    inFlight.current.approvals = p;
    return p;
  }, []);

  const retryAll = useCallback(() => {
    if (retrying) return;
    const id = current.current;
    setRetrying(true);
    let settled = false;
    const release = () => {
      if (settled || !mounted.current) return;
      settled = true;
      setRetrying(false);
    };
    const guard = setTimeout(release, 15_000);
    void Promise.allSettled([loadTask(id, true), loadEvents(id, true), loadApprovals(id, true)]).finally(() => {
      clearTimeout(guard);
      release();
    });
  }, [retrying, loadTask, loadEvents, loadApprovals]);

  // Reset on task switch.
  useEffect(() => {
    current.current = taskId;
    lastSeq.current = 0;
    taskReqSeq.current++;
    eventsReqSeq.current++;
    approvalsReqSeq.current++;
    inFlight.current = {};
    knownApprovals.current = new Map();
    defer(undefined);
    setTask(null);
    setEvents([]);
    setApprovals([]);
    setTaskErr("");
    setEventsState("loading");
    setEventsErr("");
    setApprovalsState("loading");
    setApprovalsErr("");
    setActionErr("");
    setRetrying(false);
    stick.current = true;
  }, [taskId]);

  // Load task + incremental events (seq > lastSeq) on open and on every SSE/poll tick.
  useEffect(() => {
    void loadTask(taskId);
    void loadEvents(taskId);
    void loadApprovals(taskId);
  }, [taskId, version, loadTask, loadEvents, loadApprovals]);

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [events]);

  const rows = useMemo(() => toRows(toItems(events)), [events]);
  const byId = useMemo(() => {
    const map: Record<string, Approval> = {};
    knownApprovals.current.forEach((v, k) => { map[k] = v; });
    for (const a of approvals) map[a.id] = a;
    return map;
  }, [approvals]);
  const reply = task?.conversation_id ? extractReply(task.result) : null;

  const readErrorLines = [
    taskErr ? `任务状态：${taskErr}` : "",
    eventsErr ? `过程记录：${eventsErr}` : "",
    approvalsErr ? `审批状态：${approvalsErr}` : "",
  ].filter(Boolean);
  const recoveryRef = useRecoveryFocus(readErrorLines.length > 0, () => [titleRef.current]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true); setActionErr("");
    try { await fn(); onChanged(); } catch (e) { setActionErr(describeFailure(e)); } finally { setBusy(false); }
  };
  const submit = () => {
    const t = input.trim();
    if (!t || busy || posting.current || !task || task.id !== taskId || !!uncertain) return;
    if (task.status === "running" || task.status === "queued") {
      if (!deferred) defer({ text: input, target: taskId, until: Date.now() + 300000 });
      return;
    }
    if (!canContinue(task.status)) {
      setActionErr("请先处理当前审批，草稿已保留。");
      return;
    }
    const targetId = task.id;
    const submittedRev = inputRev;
    posting.current = true;
    setBusy(true);
    setActionErr("");
    void api.taskInput(targetId, t, adjustable && pendingEffort ? effort : undefined)
      .then(() => {
        uncertainSubmits.clear("task:" + targetId);
        setInput("", submittedRev);
        setPendingEffort("");
        if (current.current === targetId) stick.current = true;
        onChanged();
      })
      .catch((e) => {
        defer(undefined);
        if (isUncertainFailure(e)) {
          uncertainSubmits.set("task:" + targetId, { text: t, message: describeFailure(e), at: Date.now() });
        } else {
          setActionErr(describeFailure(e));
        }
      })
      .finally(() => {
        posting.current = false;
        setBusy(false);
      });
  };

  useEffect(() => {
    if (!deferred) return;
    if (uncertain) { defer(undefined); return; }
    if (!task || task.id !== taskId) return;
    const state = deliveryState(deferred, taskId, input, !busy && task.status === "idle");
    if (state === "cancel" || !["running", "queued", "idle"].includes(task.status)) {
      defer(undefined);
      setActionErr("等待结束，未发送。请核对会话和草稿。");
    } else if (state === "send") {
      defer(undefined);
      submit();
    } else {
      const timer = setTimeout(() => {
        defer(undefined); setActionErr("等待超时，未发送。草稿已保留。");
      }, deferred.until - Date.now());
      return () => clearTimeout(timer);
    }
  }, [deferred, uncertain, taskId, task?.status, busy, input]);

  if (taskErr && !task) {
    return (
      <section className="task-detail" aria-label="任务详情">
        <div className="detail-fallback">
          {hubBanner}
          <RecoveryBanner
            bannerRef={recoveryRef}
            title="未能读取任务详情"
            detail={taskErr}
            retrying={retrying}
            onRetry={retryAll}
          />
        </div>
      </section>
    );
  }
  if (!task) return <div className="thread-empty">加载中…</div>;
  const st = STATUS[task.status] ?? { label: task.status || "未知", tone: "off" };
  const missingThread = (task.runtime === "t3" || task.runtime === "traecli") &&
    !task.session_id && canContinue(task.status);

  return (
    <section className="task-detail" aria-label={task.title}>
      <header className="thread-head task-head">
        <div className="thread-title">
          <span className="thread-name" ref={titleRef}>{displayTitle ?? task.title}</span>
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
          {isLive(task.status) && (
            <button className="btn btn-ghost" disabled={busy} onClick={() => act(() => api.taskCancel(task.id))}><Square size={13} /> {task.runtime === "t3" ? "停止等待" : "取消"}</button>
          )}
          {canContinue(task.status) && (
            <button className="btn btn-ghost" disabled={busy} onClick={() => act(() => api.taskClose(task.id))}><Ban size={13} /> 关闭任务</button>
          )}
        </div>
      </header>
      {task.parent_id && task.team?.role !== "note" && (
        <button className="task-parent" onClick={() => onParent(task.parent_id!)}>
          <ArrowUpLeft size={12} /> 团队任务的第 {task.team?.round ?? 1} 轮子任务 · 返回主 Agent
        </button>
      )}
      {isLead(task) && <TeamPanel task={task} version={version} onOpen={onOpen} onChanged={onChanged} agentTitles={agentTitles} />}
      {task.workdir && (
        <button className="task-workdir" title="复制工作目录路径" onClick={() => {
          navigator.clipboard?.writeText(task.workdir).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); }).catch(() => {});
        }}>
          <Copy size={12} /> <span>{task.workdir}</span> {copied && <span className="task-copied">已复制</span>}
        </button>
      )}

      {(hubBanner || readErrorLines.length > 0) && (
        <div className="detail-recovery-slot">
          {hubBanner}
          {readErrorLines.length > 0 && (
            <RecoveryBanner
              bannerRef={recoveryRef}
              compact
              title={approvalsErr ? "审批或任务记录未能刷新，已暂停审批操作" : readErrorLines.length > 1 ? `有 ${readErrorLines.length} 项记录未能刷新` : "任务记录未能刷新"}
              detail={readErrorLines.length === 1 ? readErrorLines[0] : "已保留已加载内容"}
              details={readErrorLines}
              retrying={retrying}
              onRetry={retryAll}
            />
          )}
        </div>
      )}

      <div className="thread-body task-body" ref={scroller}
        onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
        {rows.length === 0 && (
          <div className="thread-empty">{eventsState === "error" ? "未能加载过程记录，请点上方重试" : "等待 Agent 输出…"}</div>
        )}
        {rows.map((r) => r.kind === "steps" ? (
          <Steps key={r.tools[0].ev.seq} tools={r.tools} live={r.tail && isLive(task.status)} />
        ) : (
          <Fragment key={r.it.ev.seq}>
            {r.it.kind === "tool" ? <ToolRow ev={r.it.ev} result={r.it.result} />
              : r.it.ev.type === "approval" ? <ApprovalCard ev={r.it.ev} approval={r.it.ev.payload.id ? byId[r.it.ev.payload.id] : undefined} approvalState={approvalsState} onRetryApprovals={retryAll} onDecided={onChanged} />
              : <EventView ev={r.it.ev} />}
          </Fragment>
        ))}
        {task.error && task.status === "failed" && !events.some((e) => e.type === "state" && e.payload.text === "failed") && (
          <div className="tl-error"><CircleAlert size={13} /> {task.error}</div>
        )}
        {reply && !isLive(task.status) && <ReplyCard key={task.id + ":" + task.conversation_id} task={task} reply={reply} />}
      </div>

      {isLive(task.status) && <RunningBar task={task} />}
      {task.id.startsWith("delivery-") ? <div className="composer">交付步骤只供查阅。需要修改时请在 Meego 交付页退回。</div> : <div className="composer task-composer">
        {missingThread && <div role="status">
          没有收到原会话编号，无法追问。请先在 {RUNTIME_LABEL[task.runtime]} 核对执行情况，避免重复提交。
          <a className="btn btn-ghost" href={"#/new?tool=" + task.runtime}>新建 {RUNTIME_LABEL[task.runtime]} 会话</a>
        </div>}
        {uncertain && (
          <RecoveryBanner
            compact
            title="发送结果未确认，草稿已保留"
            detail={`${uncertain.message}。后端续聊暂不支持自动去重，请先刷新核对记录`}
            retryLabel="刷新核对"
            retrying={retrying}
            onRetry={retryAll}
            secondary={{ label: "确认未收到，允许重发", onClick: () => { uncertainSubmits.clear("task:" + taskId); setActionErr(""); } }}
          />
        )}
        {(!missingThread || input) && <textarea rows={2} aria-label="继续会话" readOnly={missingThread} enterKeyHint="send" value={input} disabled={task.status === "done" || busy}
          placeholder={task.status === "done" ? "任务已关闭" : task.status === "waiting_approval" ? "等待审批中，可以先写草稿" :
            isLive(task.status) ? "继续输入，按 Enter 排到本轮结束后发送" : isLead(task) ? "和主 Agent 讨论或调整计划…" : "继续追问或补充要求…"}
          onChange={e => { defer(undefined); setActionErr(""); setInput(e.target.value); }}
          onKeyDown={e => {
            if (e.key === "Escape" && deferred) { e.preventDefault(); defer(undefined); }
            else if (!missingThread) sendOnEnter(e, submit);
          }} />}
        {actionErr && !uncertain && <span role="alert" className="composer-err">{actionErr}</span>}
        {!missingThread && <div className="composer-toolbar">
          {deferred ? <div role="status" className="delivery-wait">本页等待本轮结束，离开即取消<button onClick={() => defer(undefined)}>取消发送</button></div> :
            <>{enabled && <EffortPicker catalog={catalog} model={task.team?.selection?.model || task.model} value={effort}
              disabled={busy} retry={retry} onChange={level => { setActionErr(""); setPendingEffort(level === savedEffort ? "" : ":" + level); }}/>}
            <span className="key-guide">Enter 发送 · Shift+Enter 换行</span>
            <button className="btn btn-primary" disabled={!input.trim() || busy || !!uncertain || task.status === "done" || task.status === "waiting_approval"} onClick={submit}>
              {isLive(task.status) ? "排到下一轮" : "发送"}<CornerDownLeft size={15} />
            </button></>}
        </div>}
      </div>}
    </section>
  );
}
