import { sendOnEnter, deliveryState, type Delivery } from "../packages/composer";
import { describeFailure, isUncertainFailure, RecoveryBanner, restoreRecoveryFocus } from "../packages/controls";
import { useSessionDraft } from "../lib/useSessionDraft";
import { Contribute } from "./Knowledge";
import {
  ArrowUpLeft, Ban, Brain, Check, ChevronRight, CircleAlert, Copy, CornerDownLeft, FileText, Reply, SendHorizontal, ShieldAlert,
  ShieldCheck, ShieldX, Square, Terminal, Users, Wrench, X,
} from "lucide-react";
import { TeamPanel } from "./TeamPanel";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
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

/** Renders text with ``` fences as <pre>, everything else pre-wrapped. */
export function RichText({ text }: { text: string }) {
  return (
    <>
      {splitFences(text).map((s, i) =>
        s.kind === "code" ? (
          <pre key={i} className="tl-pre" data-lang={s.lang || undefined}><code>{s.text}</code></pre>
        ) : (
          <span key={i} className="tl-prose">{s.text}</span>
        ),
      )}
    </>
  );
}

const TOOL_ICON: Record<string, typeof Terminal> = { Bash: Terminal, shell: Terminal, exec: Terminal, Read: FileText, Edit: FileText, Write: FileText };

type Item =
  | { kind: "event"; ev: TaskEvent }
  | { kind: "tool"; ev: TaskEvent; result?: TaskEvent };

/** Pair each tool call with the tool_result that follows it. */
export function toItems(events: TaskEvent[]): Item[] {
  const items: Item[] = [];
  for (const ev of events) {
    if (ev.type === "session") continue;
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

export function ApprovalCard({ ev, approval, approvalState = "ready", onRecheck, onDecided }: {
  ev: TaskEvent;
  approval?: Approval;
  approvalState?: "loading" | "ready" | "error";
  onRecheck?: () => void;
  onDecided: () => void;
}) {
  const p = ev.payload;
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [noteIsError, setNoteIsError] = useState(false);
  const [local, setLocal] = useState<Approval | null>(null);
  const a = local ?? approval;
  const terminal = !!a && a.status !== "pending";
  const unverifiedReason = terminal ? ""
    : !p.id ? "缺少审批编号，无法确认审批状态"
    : approvalState === "loading" ? "正在核对审批状态…"
    : approvalState === "error" ? "审批状态未同步，无法确认是否仍需处理"
    : !a ? "未在最近 200 条审批记录中找到该项，无法确认是否仍待处理"
    : "";
  const status = a?.status ?? "pending";
  const expires = a?.expires_at ?? p.expires_at ?? "";
  const pending = !unverifiedReason && status === "pending";
  const now = useNow(pending);
  const left = expires ? countdown(expires, now) : null;
  const expired = pending && expires !== "" && left === null;

  const decide = async (allow: boolean) => {
    if (!p.id || busy || unverifiedReason) return;
    setBusy(true); setNote(""); setNoteIsError(false);
    try {
      const r = await api.decide(p.id, allow);
      setLocal(r.approval);
      if (r.conflict === "already") setNote(`已在其他设备处理：${r.approval.status === "allowed" ? "允许" : r.approval.status === "denied" ? "拒绝" : "已过期"}（请以最新任务状态为准）`);
      if (r.conflict === "expired") setNote("Agent 已不再等待（超时或通知未送达，请刷新核对最终状态）");
      onDecided();
    } catch (e) {
      setNoteIsError(true);
      setNote(isUncertainFailure(e)
        ? `提交结果未确认，请先重新核对审批状态再决定，避免重复操作（${describeFailure(e)}）`
        : `操作失败：${describeFailure(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const shown = unverifiedReason ? "unverified" : expired ? "expired" : status;
  return (
    <div className={`tl-approval is-${shown}`}>
      <div className="tl-approval-head">
        {shown === "allowed" ? <ShieldCheck size={15} /> : shown === "denied" ? <ShieldX size={15} /> : <ShieldAlert size={15} />}
        <span className="tl-approval-title">
          {shown === "pending" ? "等待审批" : shown === "allowed" ? "已允许" : shown === "denied" ? "已拒绝" : shown === "unverified" ? "待核对审批状态" : "已过期（自动拒绝）"}
          <span className="tl-approval-tool"> · {p.tool}</span>
        </span>
        {shown === "pending" && left && <span className="tl-countdown" title="超时后自动拒绝">{left}</span>}
        {a?.decided_by && shown !== "pending" && shown !== "unverified" && <span className="tl-approval-by">{a.decided_by}</span>}
      </div>
      <pre className="tl-pre tl-approval-input">{p.input}</pre>
      {p.reason && <div className="tl-approval-reason">{p.reason}</div>}
      {shown === "pending" && (
        <div className="tl-approval-actions">
          <button className="btn btn-allow" disabled={busy} onClick={() => decide(true)}><Check size={14} /> 允许</button>
          <button className="btn btn-ghost" disabled={busy} onClick={() => decide(false)}><X size={14} /> 拒绝</button>
        </div>
      )}
      {shown === "unverified" && (
        <div className="tl-approval-unverified">
          <span role={approvalState === "loading" ? "status" : "alert"} className="tl-approval-note">{unverifiedReason}</span>
          {approvalState !== "loading" && onRecheck && (
            <button type="button" className="recovery-retry" onClick={onRecheck}>重新核对</button>
          )}
        </div>
      )}
      {terminal && approvalState === "error" && (
        <div className="tl-approval-note" role="status">上次已确认结果（审批列表刷新失败）</div>
      )}
      {note && <div className={`tl-approval-note${noteIsError ? " is-error" : ""}`} role={noteIsError ? "alert" : "status"}>{note}</div>}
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
      return <div className="tl-user"><div className="bubble"><RichText text={p.text ?? ""} /></div></div>;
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
          <div className="tl-thinking-body"><RichText text={p.text ?? ""} /></div>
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
  const [state, setState] = useState<"idle" | "sending" | "sent" | "unsupported">("idle");
  const [loadErr, setLoadErr] = useState("");
  const [checking, setChecking] = useState(false);
  const [copied, setCopied] = useState(false);
  const [err, setErr] = useState("");
  const key = useRef<{ key: string; text: string } | null>(null);
  const targetSeq = useRef(0);
  useEffect(() => { setText(reply); setState("idle"); setErr(""); setCopied(false); key.current = null; }, [task.id, reply]);

  const loadTarget = useCallback((manual = false) => {
    const seq = ++targetSeq.current;
    if (manual) setChecking(true);
    setLoadErr("");
    api.conversation(task.conversation_id).then((c) => {
      if (seq !== targetSeq.current) return;
      setTarget(c);
      setLoadErr("");
      setState(cur => cur === "unsupported" ? "idle" : cur);
    }).catch((e) => {
      if (seq !== targetSeq.current) return;
      if (e instanceof ApiError && (e.status === 404 || e.status === 501)) {
        setState("unsupported");
        setLoadErr("");
      } else {
        setLoadErr(describeFailure(e, "未能读取原会话信息"));
      }
    }).finally(() => {
      if (seq === targetSeq.current && manual) setChecking(false);
    });
  }, [task.conversation_id]);

  useEffect(() => {
    setTarget(undefined);
    loadTarget(false);
    return () => { targetSeq.current++; };
  }, [loadTarget]);

  const copyDraft = () => {
    navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }).catch(() => setErr("复制失败，请手动选中上方草稿复制"));
  };

  const send = async () => {
    if (!target?.can_send || target.id !== task.conversation_id) return;
    const t = text.trim();
    if (!t || state === "sending" || state === "sent") return;
    if (target.source.startsWith("extension:") && !confirm(`确认以本人身份发送至「${target.title}」？\n\n${t}`)) return;
    if (!key.current || key.current.text !== t) key.current = { key: newOpKey(), text: t };
    setState("sending"); setErr("");
    try {
      await api.send(task.conversation_id, t, key.current.key);
      setState("sent");
    } catch (e) {
      if (e instanceof ApiError && e.status === 501) { setState("unsupported"); return; }
      const uncertain = isUncertainFailure(e);
      if (e instanceof ApiError && !uncertain && e.status !== 409) key.current = null;
      setErr(e instanceof ApiError && e.status === 409
        ? "这条回复还在发送中，请稍候核对"
        : uncertain
          ? `发送结果未确认，草稿已保留。请先到原会话核对是否已发出，避免重复发送（${describeFailure(e)}）`
          : `发送失败：${describeFailure(e)}`);
      setState("idle");
    }
  };

  return (
    <div className="reply-card">
      <div className="reply-card-head"><Reply size={14} /> {target ? `发回 ${PLATFORM[target.platform]?.label ?? target.source} · ${target.title}` : "回复草稿"} <span className="muted">· 确认后发送</span></div>
      <textarea value={text} onChange={(e) => { setText(e.target.value); setCopied(false); }} disabled={state === "sent"} rows={3} />
      {loadErr && state !== "sent" && (
        <RecoveryBanner compact title="未能检查原会话发送权限" detail={loadErr} busy={checking}
          onRetry={() => { if (!checking) loadTarget(true); }}
          secondary={<button type="button" className="btn btn-ghost" onClick={copyDraft}><Copy size={13} /> {copied ? "已复制" : "复制"}</button>} />
      )}
      <div className="reply-card-actions">
        {state === "sent" ? (
          <span className="reply-sent"><Check size={14} /> 已发送</span>
        ) : state === "unsupported" || (target && !target.can_send) ? (
          <>
            <span className="muted">该渠道暂不支持发送，请复制后在客户端回复</span>
            <button className="btn btn-ghost" onClick={copyDraft}><Copy size={13} /> {copied ? "已复制" : "复制"}</button>
          </>
        ) : !loadErr ? (
          <>
            {err && <span role="alert" className="composer-err">{err}</span>}
            <button className="btn btn-primary" disabled={!target?.can_send || !text.trim() || state === "sending"} onClick={send}>
              <SendHorizontal size={14} /> {state === "sending" ? "发送中…" : "发送"}
            </button>
          </>
        ) : null}
      </div>
    </div>
  );
}

export function TaskDetail({ displayTitle, taskId, version, onChanged, onOpen, onParent = onOpen, agentTitles = {} }: {
  displayTitle?: string;
  taskId: string; version: number; onChanged: () => void; onOpen: (id: string) => void; onParent?: (id: string) => void; agentTitles?: Record<string, string>;
}) {
  const [task, setTask] = useState<Task | null>(null);
  const [events, setEvents] = useState<TaskEvent[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [approvalsState, setApprovalsState] = useState<"loading" | "ready" | "error">("loading");
  const [err, setErr] = useState("");
  const [eventsErr, setEventsErr] = useState("");
  const [approvalsErr, setApprovalsErr] = useState("");
  const [retrying, setRetrying] = useState(false);
  const [input, setInput] = useSessionDraft("task:" + taskId);
  const [busy, setBusy] = useState(false);
  const [deferred, defer] = useState<Delivery>();
  const [actionErr, setActionErr] = useState("");
  const [uncertainInput, setUncertainInput] = useState(false);
  const [copied, setCopied] = useState(false);
  const lastSeq = useRef(0);
  const current = useRef(taskId);
  const loadSeq = useRef(0);
  const scroller = useRef<HTMLDivElement>(null);
  const retryBtn = useRef<HTMLButtonElement>(null);
  const safeFocus = useRef<HTMLElement>(null);
  const stick = useRef(true);

  // Reset on task switch.
  useEffect(() => {
    current.current = taskId;
    loadSeq.current++;
    lastSeq.current = 0;
    defer(undefined); setTask(null); setEvents([]); setApprovals([]);
    setApprovalsState("loading"); setErr(""); setEventsErr(""); setApprovalsErr("");
    setActionErr(""); setUncertainInput(false); setRetrying(false);
    stick.current = true;
  }, [taskId]);

  const loadAll = useCallback((manual = false) => {
    const id = taskId;
    const seq = ++loadSeq.current;
    if (manual) setRetrying(true);
    let taskOk = false;
    let eventsOk = false;
    let approvalsOk = false;
    const pTask = api.task(id).then((t) => {
      if (current.current !== id || seq !== loadSeq.current) return;
      taskOk = true;
      setTask(t);
      setErr("");
    }).catch((e) => {
      if (current.current !== id || seq !== loadSeq.current) return;
      setErr(describeFailure(e, "未能读取任务信息"));
    });
    const pEvents = api.taskEvents(id, lastSeq.current).then((evs) => {
      if (current.current !== id || seq !== loadSeq.current) return;
      eventsOk = true;
      setEventsErr("");
      if (evs.length === 0) return;
      const fresh = evs.filter((e) => e.seq > lastSeq.current);
      if (!fresh.length) return;
      lastSeq.current = fresh[fresh.length - 1].seq;
      setEvents((prev) => [...prev, ...fresh]);
    }).catch((e) => {
      if (current.current !== id || seq !== loadSeq.current) return;
      setEventsErr(describeFailure(e, "未能读取执行记录"));
    });
    const pApprovals = api.approvals(false, id).then((a) => {
      if (current.current !== id || seq !== loadSeq.current) return;
      approvalsOk = true;
      setApprovals(a);
      setApprovalsState("ready");
      setApprovalsErr("");
    }).catch((e) => {
      if (current.current !== id || seq !== loadSeq.current) return;
      setApprovalsState("error");
      setApprovalsErr(describeFailure(e, "未能核对审批状态"));
    });
    void Promise.allSettled([pTask, pEvents, pApprovals]).then(() => {
      if (current.current !== id || seq !== loadSeq.current) return;
      if (manual) {
        setRetrying(false);
        if (taskOk && eventsOk && approvalsOk) {
          restoreRecoveryFocus(retryBtn.current, safeFocus.current);
        }
      }
    });
  }, [taskId]);

  // Load task + incremental events (seq > lastSeq) on open and on every SSE tick.
  useEffect(() => {
    loadAll(false);
  }, [loadAll, version]);

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [events]);

  const rows = useMemo(() => toRows(toItems(events)), [events]);
  const byId = useMemo(() => Object.fromEntries(approvals.map((a) => [a.id, a])), [approvals]);
  const reply = task?.conversation_id ? extractReply(task.result) : null;
  const retryLoad = () => { if (!retrying) loadAll(true); };

  const act = async (fn: () => Promise<unknown>, isInput = false) => {
    setBusy(true); setActionErr(""); setUncertainInput(false);
    try { await fn(); onChanged(); }
    catch (e) {
      if (isInput && isUncertainFailure(e)) {
        setUncertainInput(true);
        setActionErr(`发送结果未确认，草稿已保留。请核对任务状态与运行记录后再决定是否重试，避免重复提交（${describeFailure(e)}）`);
      } else {
        setActionErr(describeFailure(e));
      }
    } finally { setBusy(false); }
  };
  const submit = () => {
    const t = input.trim();
    if (!t || busy || !task || task.id !== taskId) return;
    if (task.status === "running" || task.status === "queued") {
      if (!deferred) defer({ text: input, target: taskId, until: Date.now() + 300000 });
      return;
    }
    if (!canContinue(task.status)) {
      setActionErr("请先处理当前审批，草稿已保留。");
      return;
    }
    void act(async () => { await api.taskInput(task.id, t); setInput(""); stick.current = true; }, true);
  };

  useEffect(() => {
    if (!deferred || !task || task.id !== taskId) return;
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
  }, [deferred, taskId, task?.status, busy, input]);

  if (err && !task) {
    return <section className="task-detail task-detail-error" aria-label="任务加载失败" ref={safeFocus} tabIndex={-1}>
      <RecoveryBanner title="未能加载任务详情" detail={input.trim() ? `${err} · 已写草稿已保留` : err}
        busy={retrying} retryRef={retryBtn} onRetry={retryLoad} />
    </section>;
  }
  if (!task) return <div className="thread-empty" role="status">加载中…</div>;
  const st = STATUS[task.status];
  const missingThread = (task.runtime === "t3" || task.runtime === "traecli") &&
    !task.session_id && canContinue(task.status);
  const failedParts = [err && "任务状态", eventsErr && "执行记录", approvalsErr && "审批状态"].filter(Boolean) as string[];
  const detailErr = err || eventsErr || approvalsErr;

  return (
    <section className="task-detail" aria-label={task.title} ref={safeFocus} tabIndex={-1}>
      <header className="thread-head task-head">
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

      <div className="thread-body task-body" ref={scroller}
        onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
        {rows.length === 0 && (
          <div className="thread-empty">{eventsErr ? "未能加载执行记录，请点击下方重试。" : "等待 Agent 输出…"}</div>
        )}
        {rows.map((r) => r.kind === "steps" ? (
          <Steps key={r.tools[0].ev.seq} tools={r.tools} live={r.tail && isLive(task.status)} />
        ) : (
          <Fragment key={r.it.ev.seq}>
            {r.it.kind === "tool" ? <ToolRow ev={r.it.ev} result={r.it.result} />
              : r.it.ev.type === "approval" ? <ApprovalCard ev={r.it.ev} approval={r.it.ev.payload.id ? byId[r.it.ev.payload.id] : undefined}
                approvalState={approvalsState} onRecheck={retryLoad} onDecided={onChanged} />
              : <EventView ev={r.it.ev} />}
          </Fragment>
        ))}
        {task.error && task.status === "failed" && !events.some((e) => e.type === "state" && e.payload.text === "failed") && (
          <div className="tl-error"><CircleAlert size={13} /> {task.error}</div>
        )}
        {reply && !isLive(task.status) && <ReplyCard key={task.id + ":" + task.conversation_id} task={task} reply={reply} />}
      </div>

      {failedParts.length > 0 && (
        <div className="detail-recovery">
          <RecoveryBanner compact title={`未能刷新${failedParts.join("、")}`} detail={detailErr}
            stale={rows.length > 0 || !eventsErr} busy={retrying} retryRef={retryBtn} onRetry={retryLoad} />
        </div>
      )}
      {isLive(task.status) && <RunningBar task={task} />}
      {task.id.startsWith("delivery-") ? <div className="composer">交付步骤只供查阅。需要修改时请在 Meego 交付页退回。</div> : <div className="composer task-composer">
        {missingThread && <div role="status">
          没有收到原会话编号，无法追问。请先在 {RUNTIME_LABEL[task.runtime]} 核对执行情况，避免重复提交。
          <a className="btn btn-ghost" href={"#/new?tool=" + task.runtime}>新建 {RUNTIME_LABEL[task.runtime]} 会话</a>
        </div>}
        {(!missingThread || input) && <textarea rows={2} aria-label="继续会话" readOnly={missingThread} enterKeyHint="send" value={input} disabled={task.status === "done" || busy}
          placeholder={task.status === "done" ? "任务已关闭" : task.status === "waiting_approval" ? "等待审批中，可以先写草稿" :
            isLive(task.status) ? "继续输入，按 Enter 排到本轮结束后发送" : isLead(task) ? "和主 Agent 讨论或调整计划…" : "继续追问或补充要求…"}
          onChange={e => { defer(undefined); setActionErr(""); setUncertainInput(false); setInput(e.target.value); }}
          onKeyDown={e => {
            if (e.key === "Escape" && deferred) { e.preventDefault(); defer(undefined); }
            else if (!missingThread) sendOnEnter(e, submit);
          }} />}
        {actionErr && <div className="composer-feedback">
          <span role="alert" className="composer-err">{actionErr}</span>
          {uncertainInput && <span className="composer-feedback-actions">
            <button type="button" className="btn btn-ghost btn-sm" onClick={retryLoad}>刷新状态</button>
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => { setActionErr(""); setUncertainInput(false); }}>知道了</button>
          </span>}
        </div>}
        {!missingThread && <div className="composer-toolbar">
          {deferred ? <div role="status" className="delivery-wait">本页等待本轮结束，离开即取消<button onClick={() => defer(undefined)}>取消发送</button></div> :
            <><span className="key-guide">Enter 发送 · Shift+Enter 换行</span>
            <button className="btn btn-primary" disabled={!input.trim() || busy || task.status === "done" || task.status === "waiting_approval"} onClick={submit}>
              {isLive(task.status) ? "排到下一轮" : "发送"}<CornerDownLeft size={15} />
            </button></>}
        </div>}
      </div>}
    </section>
  );
}
