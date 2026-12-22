import { sendOnEnter, deliveryState, type Delivery } from "../packages/composer";
import { createDeliveryStore } from "../packages/composer/deliveryStore";
import { Contribute } from "./Knowledge";
import {
  ArrowUpLeft, Ban, Brain, Check, ChevronRight, CircleAlert, Copy, CornerDownLeft, FileText, Reply, SendHorizontal, ShieldAlert,
  ShieldCheck, ShieldX, Square, Terminal, Users, Wrench, X,
} from "lucide-react";
import { TeamPanel } from "./TeamPanel";
import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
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
      if (r.conflict === "already") setNote(`已在其他设备处理：${r.approval.status === "allowed" ? "允许" : r.approval.status === "denied" ? "拒绝" : "已过期"}`);
      if (r.conflict === "expired") setNote("Agent 已不再等待（超时自动拒绝）");
      onDecided();
    } catch (e) {
      setNote(`操作失败：${(e as Error).message}`);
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
          {shown === "pending" ? "等待审批" : shown === "allowed" ? "已允许" : shown === "denied" ? "已拒绝" : "已过期（自动拒绝）"}
          <span className="tl-approval-tool"> · {p.tool}</span>
        </span>
        {shown === "pending" && left && <span className="tl-countdown" title="超时后自动拒绝">{left}</span>}
        {a?.decided_by && shown !== "pending" && <span className="tl-approval-by">{a.decided_by}</span>}
      </div>
      <pre className="tl-pre tl-approval-input">{p.input}</pre>
      {p.reason && <div className="tl-approval-reason">{p.reason}</div>}
      {shown === "pending" && (
        <div className="tl-approval-actions">
          <button className="btn btn-allow" disabled={busy} onClick={() => decide(true)}><Check size={14} /> 允许</button>
          <button className="btn btn-ghost" disabled={busy} onClick={() => decide(false)}><X size={14} /> 拒绝</button>
        </div>
      )}
      {note && <div className="tl-approval-note">{note}</div>}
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

const replyDeliveries = createDeliveryStore();
const taskDeliveries = createDeliveryStore();

function ReplyCard({ task, reply, roundKey }: { task: Task; reply: string; roundKey: string }) {
  const store = replyDeliveries(JSON.stringify([task.id, task.conversation_id, roundKey]), reply);
  const draft = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const [target, setTarget] = useState<Conversation>();
  const [unsupported, setUnsupported] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  const editor = useRef<HTMLTextAreaElement>(null);
  const receiptAction = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let active = true;
    setUnsupported(false);
    api.conversation(task.conversation_id).then((c) => {
      if (active) setTarget(c);
    }).catch(() => { if (active) setUnsupported(true); });
    return () => { active = false; };
  }, [task.conversation_id]);

  useEffect(() => {
    if (!copyStatus) return;
    const t = setTimeout(() => setCopyStatus(""), 2000);
    return () => clearTimeout(t);
  }, [copyStatus]);

  const sending = !!draft.pending;
  const unknown = draft.unknown;
  const canRetry = !!unknown && !draft.conflict && unknown.revision === draft.revision &&
    unknown.target === task.conversation_id && !!target?.can_send;

  const send = async (retryUnknown = false) => {
    if (!target?.can_send || target.id !== task.conversation_id || sending || draft.sent) return;
    if (unknown && !retryUnknown) {
      receiptAction.current?.focus({ preventScroll: true });
      return;
    }
    const payload = (retryUnknown && unknown ? unknown.text : draft.text).trim();
    if (!payload) return;
    if (target.source.startsWith("extension:") && !confirm(`确认以本人身份发送至「${target.title}」？\n\n${payload}`)) return;
    const ticket = store.begin({ target: task.conversation_id, newKey: newOpKey, retryUnknown });
    if (!ticket) return;
    try {
      await api.send(task.conversation_id, ticket.text, ticket.key!);
      store.finish(ticket, "ok", { markSent: true });
    } catch (e) {
      if (e instanceof ApiError && e.status === 501) {
        setUnsupported(true);
        store.finish(ticket, "rejected", { error: "" });
        return;
      }
      if (e instanceof ApiError && e.status === 409) {
        store.finish(ticket, "conflict", { error: "这条回复可能仍在发送中，请先核对原会话后再决定。" });
        return;
      }
      if (e instanceof ApiError && e.status < 500) {
        store.finish(ticket, "rejected", { error: `发送失败：${e.message}` });
        return;
      }
      const msg = e instanceof ApiError && e.status === 504 ? `${e.message}。` : "";
      store.finish(ticket, "unknown", {
        error: `${msg}未确认送达原会话，请先查看原会话，未收到可按原编号重试。`,
      });
    }
  };

  const copyDraft = () => {
    if (!navigator.clipboard) { setCopyStatus("复制失败"); return; }
    navigator.clipboard.writeText(draft.text)
      .then(() => setCopyStatus("已复制"))
      .catch(() => setCopyStatus("复制失败"));
  };

  return (
    <div className="reply-card" aria-busy={sending || undefined}>
      <div className="reply-card-head"><Reply size={14} /> {target ? `发回 ${PLATFORM[target.platform]?.label ?? target.source} · ${target.title}` : "回复草稿"} <span className="muted">· 确认后发送</span></div>
      <textarea ref={editor} aria-label={target ? `发回 ${target.title} 的回复草稿` : "回复草稿"} value={draft.text}
        onChange={(e) => store.edit(e.target.value)} readOnly={sending || draft.sent} rows={3} />
      {unknown && (
        <div role="alert" className="delivery-receipt">
          <span className="delivery-receipt-msg">
            <CircleAlert size={14} aria-hidden />
            <span>{draft.error || (draft.conflict ? "这条回复可能仍在发送中，请先核对原会话。" : canRetry ? "未确认送达原会话，请先查看原会话，未收到可按原编号重试。" : "上一条送达情况未知，已保留当前草稿。请先核对原会话。")}</span>
          </span>
          <div className="delivery-receipt-actions">
            {canRetry && (
              <button ref={receiptAction} type="button" className="btn btn-primary btn-sm" onClick={() => void send(true)}>
                原号重试
              </button>
            )}
            <button ref={canRetry ? undefined : receiptAction} type="button" className="btn btn-quiet btn-sm" onClick={() => {
              store.acknowledge();
              requestAnimationFrame(() => editor.current?.focus({ preventScroll: true }));
            }}>已核对</button>
          </div>
        </div>
      )}
      <div className="reply-card-actions">
        {draft.sent ? (
          <>
            <span className="reply-sent" role="status"><Check size={14} /> 已发送</span>
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => {
              store.reopen();
              requestAnimationFrame(() => editor.current?.focus({ preventScroll: true }));
            }}>另写补发</button>
          </>
        ) : unsupported || (target && !target.can_send) ? (
          <>
            <span className="muted">该渠道暂不支持发送，请复制后在客户端回复</span>
            {copyStatus && <span role="status" className="muted">{copyStatus}</span>}
            <button type="button" className="btn btn-ghost" onClick={copyDraft}><Copy size={13} /> 复制</button>
          </>
        ) : (
          <>
            {!unknown && draft.error && <span role="alert" className="composer-err">{draft.error}</span>}
            {sending && <span role="status" className="muted">正在发回原会话…</span>}
            <button type="button" className="btn btn-primary"
              disabled={!sending && !unknown && (!target?.can_send || !draft.text.trim())}
              aria-disabled={sending || !!unknown || undefined}
              onClick={() => void send(false)}>
              <SendHorizontal size={14} /> {sending ? "发送中…" : "发送"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export function TaskDetail({ displayTitle, taskId, version, onChanged, onOpen, onParent = onOpen, agentTitles = {} }: {
  displayTitle?: string;
  taskId: string; version: number; onChanged: () => void; onOpen: (id: string) => void; onParent?: (id: string) => void; agentTitles?: Record<string, string>;
}) {
  const store = taskDeliveries(taskId);
  const draft = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const input = draft.text;
  const sending = !!draft.pending;
  const unknown = draft.unknown;
  const [task, setTask] = useState<Task | null>(null);
  const [events, setEvents] = useState<TaskEvent[]>([]);
  const [eventsLoaded, setEventsLoaded] = useState(false);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [err, setErr] = useState("");
  const [taskBusy, setTaskBusy] = useState(false);
  const [deferred, defer] = useState<Delivery>();
  const [actionErr, setActionErr] = useState("");
  const [info, setInfo] = useState("");
  const [copied, setCopied] = useState(false);
  const lastSeq = useRef(0);
  const current = useRef(taskId);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const editor = useRef<HTMLTextAreaElement>(null);
  const cancelWaitBtn = useRef<HTMLButtonElement>(null);
  const ackBtn = useRef<HTMLButtonElement>(null);

  // Reset on task switch.
  useEffect(() => {
    current.current = taskId;
    lastSeq.current = 0;
    defer(undefined); setTask(null); setEvents([]); setEventsLoaded(false); setApprovals([]); setErr(""); setActionErr(""); setInfo("");
    stick.current = true;
  }, [taskId]);

  // Load task + incremental events (seq > lastSeq) on open and on every SSE tick.
  useEffect(() => {
    let live = true;
    const id = taskId;
    api.task(id).then((t) => live && current.current === id && setTask(t)).catch((e) => live && setErr(String(e.message ?? e)));
    api.taskEvents(id, lastSeq.current).then((evs) => {
      if (!live || current.current !== id || evs.length === 0) return;
      const fresh = evs.filter((e) => e.seq > lastSeq.current);
      if (!fresh.length) return;
      lastSeq.current = fresh[fresh.length - 1].seq;
      setEvents((prev) => [...prev, ...fresh]);
    }).catch(() => {}).finally(() => {
      if (live && current.current === id) setEventsLoaded(true);
    });
    api.approvals(false, id).then((a) => live && current.current === id && setApprovals(a)).catch(() => {});
    return () => { live = false; };
  }, [taskId, version]);

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [events]);

  const rows = useMemo(() => toRows(toItems(events)), [events]);
  const byId = useMemo(() => Object.fromEntries(approvals.map((a) => [a.id, a])), [approvals]);
  const reply = task?.conversation_id ? extractReply(task.result) : null;
  const resultSeq = useMemo(() => {
    for (let i = events.length - 1; i >= 0; i--) {
      if (events[i].type === "result" && !events[i].payload.is_error) return events[i].seq;
    }
    return 0;
  }, [events]);
  const replyRound = resultSeq ? `seq:${resultSeq}` : task ? `updated:${task.updated_at}` : "";

  const act = async (fn: () => Promise<unknown>) => {
    setTaskBusy(true); setActionErr("");
    try { await fn(); onChanged(); } catch (e) { setActionErr((e as Error).message); } finally { setTaskBusy(false); }
  };
  const sendFollowUp = async () => {
    if (!task || task.id !== taskId) return;
    const id = task.id;
    const ticket = store.begin({ target: id });
    if (!ticket) return;
    setActionErr("");
    setInfo("");
    try {
      await api.taskInput(id, ticket.text);
      store.finish(ticket, "ok");
      if (current.current === id) {
        stick.current = true;
        onChanged();
      }
    } catch (e) {
      const status = e instanceof ApiError ? e.status : undefined;
      // Backend appends the user event before RunTurn and returns 409 on RunTurn errors too.
      // Only 400/404 are definite rejections; 409, 5xx, and network drops require verification.
      const definiteReject = status === 400 || status === 404;
      const msg = e instanceof Error && e.message ? e.message : "发送未确认";
      store.finish(ticket, definiteReject ? "rejected" : "unknown", {
        error: definiteReject ? msg : status === 409
          ? `请求未确认（${msg}）。即使上方已记录文本，也请先核对任务状态再决定是否重发。`
          : `未确认送达（${msg}）。请先核对任务状态与运行记录，避免重复执行。`,
      });
      if (current.current === id) onChanged();
    }
  };
  const submit = (fromButton = false) => {
    if (!task || task.id !== taskId || sending) return;
    if (unknown) {
      ackBtn.current?.focus({ preventScroll: true });
      return;
    }
    const t = input.trim();
    if (!t) return;
    if (task.status === "running" || task.status === "queued") {
      if (!deferred) {
        defer({ text: input, target: taskId, until: Date.now() + 300000 });
        setInfo("");
        if (fromButton) requestAnimationFrame(() => cancelWaitBtn.current?.focus({ preventScroll: true }));
      }
      return;
    }
    if (!canContinue(task.status)) {
      setActionErr("请先处理当前审批，草稿已保留。");
      return;
    }
    void sendFollowUp();
  };
  const cancelDeferred = (restoreFocus = false, message = "已取消等待，草稿已保留") => {
    defer(undefined);
    setInfo(message);
    if (restoreFocus) requestAnimationFrame(() => editor.current?.focus({ preventScroll: true }));
  };

  useEffect(() => {
    if (!deferred || !task || task.id !== taskId) return;
    const state = deliveryState(deferred, taskId, input, !sending && !unknown && task.status === "idle");
    if (state === "cancel" || !["running", "queued", "idle"].includes(task.status) || !!unknown) {
      defer(undefined);
      setActionErr("等待结束，未发送。请核对会话和草稿。");
    } else if (state === "send") {
      defer(undefined);
      void sendFollowUp();
    } else {
      const timer = setTimeout(() => {
        defer(undefined); setActionErr("等待超时，未发送。草稿已保留。");
      }, deferred.until - Date.now());
      return () => clearTimeout(timer);
    }
  }, [deferred, taskId, task?.status, sending, unknown, input]);

  if (err && !task) return <div className="thread-empty error">加载失败：{err}</div>;
  if (!task) return <div className="thread-empty">加载中…</div>;
  const st = STATUS[task.status];

  return (
    <section className="task-detail" aria-label={task.title}>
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
            <button className="btn btn-ghost" disabled={taskBusy} onClick={() => act(() => api.taskCancel(task.id))}><Square size={13} /> 取消</button>
          )}
          {canContinue(task.status) && (
            <button className="btn btn-ghost" disabled={taskBusy} onClick={() => act(() => api.taskClose(task.id))}><Ban size={13} /> 关闭任务</button>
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
        {rows.length === 0 && <div className="thread-empty">等待 Agent 输出…</div>}
        {rows.map((r) => r.kind === "steps" ? (
          <Steps key={r.tools[0].ev.seq} tools={r.tools} live={r.tail && isLive(task.status)} />
        ) : (
          <Fragment key={r.it.ev.seq}>
            {r.it.kind === "tool" ? <ToolRow ev={r.it.ev} result={r.it.result} />
              : r.it.ev.type === "approval" ? <ApprovalCard ev={r.it.ev} approval={r.it.ev.payload.id ? byId[r.it.ev.payload.id] : undefined} onDecided={onChanged} />
              : <EventView ev={r.it.ev} />}
          </Fragment>
        ))}
        {task.error && task.status === "failed" && !events.some((e) => e.type === "state" && e.payload.text === "failed") && (
          <div className="tl-error"><CircleAlert size={13} /> {task.error}</div>
        )}
        {reply && eventsLoaded && !isLive(task.status) && <ReplyCard key={task.id + ":" + task.conversation_id + ":" + replyRound} task={task} reply={reply} roundKey={replyRound} />}
      </div>

      {isLive(task.status) && <RunningBar task={task} />}
      {task.id.startsWith("delivery-") ? <div className="composer">交付步骤只供查阅。需要修改时请在 Meego 交付页退回。</div> : <div className="composer task-composer" aria-busy={sending || undefined}>
        <textarea ref={editor} rows={2} aria-label="继续会话" enterKeyHint={unknown ? "done" : "send"} value={input} disabled={task.status === "done"} readOnly={sending}
          placeholder={task.status === "done" ? "任务已关闭" : task.status === "waiting_approval" ? "等待审批中，可以先写草稿" :
            isLive(task.status) ? "继续输入，按 Enter 排到本轮结束后发送" : isLead(task) ? "和主 Agent 讨论或调整计划…" : "继续追问或补充要求…"}
          onChange={e => { if (sending) return; if (deferred) defer(undefined); setActionErr(""); setInfo(""); store.edit(e.target.value); }}
          onKeyDown={e => {
            if (e.key === "Escape" && deferred) { e.preventDefault(); cancelDeferred(false); }
            else sendOnEnter(e, () => submit(false));
          }} />
        {unknown ? (
          <div role="alert" className="delivery-receipt">
            <span className="delivery-receipt-msg">
              <CircleAlert size={14} aria-hidden />
              <span>{draft.error || "未确认送达，请先核对任务状态与运行记录，避免重复执行。"}</span>
            </span>
            <div className="delivery-receipt-actions">
              <button ref={ackBtn} type="button" className="btn btn-quiet btn-sm" onClick={() => {
                store.acknowledge();
                setActionErr("");
                setInfo("已核对，可修改或重新发送");
                requestAnimationFrame(() => editor.current?.focus({ preventScroll: true }));
              }}>已核对，继续编辑</button>
            </div>
          </div>
        ) : (draft.error || actionErr) && <span role="alert" className="composer-err">{draft.error || actionErr}</span>}
        {sending && <div role="status" className="composer-hint">正在发送给任务…</div>}
        {!sending && info && <div role="status" className="composer-hint">{info}</div>}
        <div className="composer-toolbar">
          {deferred ? <div role="status" className="delivery-wait">本页等待本轮结束，离开即取消<button ref={cancelWaitBtn} type="button" onClick={() => cancelDeferred(true)}>取消发送</button></div> :
            <><span className="key-guide">{unknown ? "请先核对上方回执" : "Enter 发送"} · Shift+Enter 换行</span>
            <button type="button" className="btn btn-primary"
              disabled={!sending && !unknown && (!input.trim() || task.status === "done" || task.status === "waiting_approval")}
              aria-disabled={sending || !!unknown || undefined}
              onClick={() => submit(true)}>
              {sending ? "发送中…" : isLive(task.status) ? "排到下一轮" : "发送"}<CornerDownLeft size={15} />
            </button></>}
        </div>
      </div>}
    </section>
  );
}
