import { turnProgress } from "../packages/topics/progress";
import { ViewTabs } from "../packages/controls";
import { ApprovalDecision, InlineConfirm, describeApproval, summarizeCriteria } from "../packages/decisions";
import { TopicHistory, type Line, type Topic } from "../packages/topics";
import { sendOnEnter } from "../packages/composer";
import { useSessionDraft } from "../lib/useSessionDraft";
import { ApprovalCard } from "./TaskDetail";
import { countdown, RUNTIME_LABEL } from "../lib/task";
import { assistantSubmissions, useAssistantModels } from "./AssistantModels";
import { Contribute } from "./Knowledge";
import { AlertTriangle, Check, ChevronDown, ChevronRight, CircleDashed, ClipboardList, CornerDownLeft, RefreshCw, ArrowUp, Plus, ShieldAlert, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { api, isMock, req, subscribe } from "../api";
import { Hedgehog, type HedgehogMood } from "../hedgehog/Hedgehog";
import { activityLine, elapsed, isLiveAgent, noteAgentState, AGENT_STATE } from "../lib/agents";
import { Md } from "../lib/md";
import { relTime } from "../lib/time";
import { useNow } from "../lib/useNow";
import type { Approval, AssistantState, GoalMode, Note, Task, TaskEvent } from "../types";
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

interface ApprovalFeed {
  byTask: Record<string, Approval[]>;
  state: Record<string, "loading" | "ok" | "error">;
  error: Record<string, string>;
}

function LiveApprovalItem({
  approval, scope, pendingCount, onPeek, onChanged,
}: {
  approval: Approval;
  scope?: string;
  pendingCount: number;
  onPeek: (id: string) => void;
  onChanged: () => void;
}) {
  const now = useNow(approval.status === "pending");
  const remaining = approval.expires_at ? countdown(approval.expires_at, now) : null;
  const expired = approval.status === "pending" && !!approval.expires_at && remaining === null;
  return (
    <ApprovalDecision
      approval={approval}
      scope={scope}
      pendingCount={pendingCount}
      remaining={remaining}
      expired={expired}
      requireConfirmForComplex
      inspectLabel="查看完整过程"
      onInspect={approval.task_id ? () => onPeek(approval.task_id) : undefined}
      onDecide={async (id, allow) => {
        const res = await api.decide(id, allow);
        onChanged();
        return res;
      }}
    />
  );
}

function NoteCriteria({ n, checkOf }: { n: Note; checkOf: (c: string, i: number) => { criterion: string; met: boolean; evidence?: string } | undefined }) {
  if (!n.done_when.length) return null;
  const summary = summarizeCriteria(n.done_when, n.checks);
  return (
    <details className="note-criteria">
      <summary>
        <ChevronRight size={12} className="note-criteria-chev" aria-hidden />
        <span>验收标准</span>
        <span className="note-criteria-sum">{summary.label}</span>
      </summary>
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
    </details>
  );
}

function NoteCard({
  n, expanded, onToggle, onCollapse, onPeek, onChanged, approvals, approvalState, approvalError, onRetryApprovals, workspace,
}: {
  n: Note;
  expanded: boolean;
  onToggle: () => void;
  onCollapse: () => void;
  onPeek: (id: string) => void;
  onChanged: () => void;
  approvals: Approval[];
  approvalState: "loading" | "ok" | "error";
  approvalError?: string;
  onRetryApprovals: (taskId: string) => void;
  workspace?: string;
}) {
  const col = column(n);
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useSessionDraft(`note-resume:${n.id}:${n.task_id || "none"}`);
  const [confirmKind, setConfirmKind] = useState<"accept" | "cancel" | null>(null);
  const [err, setErr] = useState("");
  const triggerRef = useRef<HTMLButtonElement>(null);
  const acceptBtnRef = useRef<HTMLButtonElement>(null);
  const cancelBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!expanded) {
      setConfirmKind(null);
      setErr("");
    }
  }, [expanded]);

  const act = (action: "accept" | "cancel" | "resume", text?: string) => {
    setBusy(true); setErr("");
    api.noteAction(n.id, action, text)
      .then(() => {
        if (action === "resume") setReply("");
        setConfirmKind(null);
        onChanged();
      })
      .catch((e) => setErr((e as Error).message))
      .finally(() => setBusy(false));
  };

  // Same wording first; otherwise the i-th verdict belongs to the i-th criterion.
  const checkOf = (c: string, i: number) =>
    n.checks.find((x) => x.criterion === c) ?? (n.checks.length === n.done_when.length ? n.checks[i] : undefined);
  const criteria = summarizeCriteria(n.done_when, n.checks);
  const hasApproval = n.pending_approvals > 0 && n.state !== "needs_user";
  const scope = [n.node, workspace].filter(Boolean).join(" / ");
  const collapseAndRestore = () => {
    setConfirmKind(null);
    onCollapse();
    triggerRef.current?.focus({ preventScroll: true });
  };

  if (col === "needs") {
    const firstApproval = approvals[0];
    const approvalCount = Math.max(n.pending_approvals, approvals.length);
    const reasonPreview = hasApproval
      ? approvalState === "error"
        ? "审批状态读取失败，展开可重试或查看过程"
        : approvalState === "loading" && !firstApproval
          ? "正在读取待审批内容…"
          : firstApproval
            ? `${describeApproval({ tool: firstApproval.tool, input: firstApproval.input, scope, pendingCount: approvalCount }).summary}${approvalCount > 1 ? `（共 ${approvalCount} 项）` : ""}`
            : `有 ${n.pending_approvals} 个操作等你批准，未查到明细，请展开重试或查看过程`
      : n.reason || "需要你决定";

    const acceptConsequence = [
      n.task_status === "failed" ? "关联任务当前处于失败状态" : "",
      criteria.total > 0 && criteria.met < criteria.total ? `仍有 ${criteria.total - criteria.met}/${criteria.total} 项完成标准未通过核验（${criteria.label}）` : "",
      "确认后将直接关闭此便签并结束关联任务，记为已验收。",
    ].filter(Boolean).join("；");

    return (
      <li
        className={`note note-needs${expanded ? " is-expanded" : ""}`}
        data-note-id={n.id}
        onKeyDown={event => {
          if (
            expanded &&
            event.key === "Escape" &&
            !event.defaultPrevented &&
            !event.nativeEvent.isComposing &&
            !document.querySelector('.agent-panel, dialog[open], [data-decision-confirm="true"]')
          ) {
            event.preventDefault();
            event.stopPropagation();
            collapseAndRestore();
          }
        }}
      >
        <button
          ref={triggerRef}
          type="button"
          className="note-trigger"
          aria-expanded={expanded}
          onClick={onToggle}
        >
          <span className="note-trigger-mark"><StatusMark state="needs" /></span>
          <span className="note-trigger-main">
            <span className="note-head">
              <span className="note-wait-badge">{hasApproval ? "待审批" : "待你确认"}</span>
              <span className="note-title">{n.title}</span>
              {n.round > 0 && <span className="note-chip">返工 {n.round}</span>}
              {!hasApproval && reply.trim() && <span className="note-chip is-draft">有草稿</span>}
              <span className="note-time">{relTime(n.closed_at || n.updated_at)}</span>
            </span>
            <span className="note-meta">
              {n.agent_title || n.agent}{n.node ? ` · ${n.node}` : ""}
              {n.done_when.length > 0 && ` · ${criteria.label}`}
              {n.task_status === "failed" && " · 任务已失败"}
            </span>
            <span className="note-summary-reason">
              {hasApproval ? <ShieldAlert size={13} aria-hidden /> : <AlertTriangle size={13} aria-hidden />}
              <span>{reasonPreview}</span>
            </span>
          </span>
          <span className="note-trigger-cue">
            <span>{expanded ? "收起" : "查看并处理"}</span>
            {expanded ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
          </span>
        </button>

        {expanded && (
          <div className="note-panel">
            {hasApproval ? (
              <div className="note-panel-stack">
                {approvalState === "ok" && approvals.length > 0 ? (
                  <>
                    {approvals.length < n.pending_approvals && (
                      <div className="dec-error" role="alert">
                        后台显示 {n.pending_approvals} 项待审批，当前仅查到 {approvals.length} 项；请先重试或查看完整过程。
                        <button type="button" className="btn btn-quiet btn-sm" onClick={() => onRetryApprovals(n.task_id)}>重试</button>
                      </div>
                    )}
                    {approvals.map(item => (
                      <LiveApprovalItem
                        key={item.id}
                        approval={item}
                        scope={scope}
                        pendingCount={approvalCount}
                        onPeek={onPeek}
                        onChanged={onChanged}
                      />
                    ))}
                  </>
                ) : (
                  <ApprovalDecision
                    loadState={approvalState === "ok" ? "missing" : approvalState}
                    loadError={approvalError}
                    scope={scope}
                    pendingCount={n.pending_approvals}
                    inspectLabel="查看完整过程"
                    onInspect={n.task_id ? () => onPeek(n.task_id) : undefined}
                    onRetryLoad={n.task_id ? () => onRetryApprovals(n.task_id) : undefined}
                  />
                )}
                <NoteCriteria n={n} checkOf={checkOf} />
                <div className="note-panel-foot">
                  <button type="button" className="btn btn-quiet btn-sm" onClick={collapseAndRestore}>收起</button>
                </div>
              </div>
            ) : (
              <div className="note-panel-stack">
                <div className="note-reason-box">
                  <AlertTriangle size={14} aria-hidden />
                  <div>
                    <div className="note-reason-text">{n.reason || "需要你决定下一步如何处理。"}</div>
                    {n.task_status === "failed" && (
                      <div className="note-reason-sub">关联任务执行失败，当前已暂停等待你的恢复指示。</div>
                    )}
                  </div>
                </div>
                <NoteCriteria n={n} checkOf={checkOf} />
                <div className="note-reply">
                  <label className="note-reply-label" htmlFor={`note-reply-${n.id}`}>恢复说明</label>
                  <textarea
                    id={`note-reply-${n.id}`}
                    rows={2}
                    value={reply}
                    disabled={busy}
                    title="Enter 发送，Shift+Enter 换行"
                    placeholder="告诉 Agent 接下来怎么做（留空将直接通知继续）"
                    onKeyDown={e => sendOnEnter(e, () => { if (!busy) act("resume", reply); })}
                    onChange={e => setReply(e.target.value)}
                  />
                  <div className="note-reply-hint">发送后将恢复当前任务并按你的说明继续执行；收起或切换其他任务会自动保留此草稿。</div>
                  <div className="note-actions">
                    <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => act("resume", reply)}>
                      {busy ? "发送中…" : "发送并继续"}
                    </button>
                    <button type="button" className="btn btn-quiet btn-sm" disabled={busy} onClick={collapseAndRestore}>收起</button>
                    {reply.trim() && (
                      <button type="button" className="btn btn-quiet btn-sm" disabled={busy} onClick={() => setReply("")}>清空草稿</button>
                    )}
                  </div>
                </div>

                {confirmKind === "accept" && (
                  <InlineConfirm
                    title={`确认验收通过「${n.title}」？`}
                    consequence={acceptConsequence}
                    confirmLabel="确认验收通过"
                    cancelLabel="取消返回"
                    tone="warn"
                    busy={busy}
                    error={err}
                    onConfirm={() => act("accept")}
                    onCancel={() => {
                      setConfirmKind(null);
                      setErr("");
                      requestAnimationFrame(() => acceptBtnRef.current?.focus({ preventScroll: true }));
                    }}
                  />
                )}
                {confirmKind === "cancel" && (
                  <InlineConfirm
                    title={`确认取消任务「${n.title}」？`}
                    consequence="确认后将停止跟进该便签、关闭关联任务并归档为已取消，无法直接撤销。"
                    confirmLabel="确认取消任务"
                    cancelLabel="取消返回"
                    tone="danger"
                    busy={busy}
                    error={err}
                    onConfirm={() => act("cancel")}
                    onCancel={() => {
                      setConfirmKind(null);
                      setErr("");
                      requestAnimationFrame(() => cancelBtnRef.current?.focus({ preventScroll: true }));
                    }}
                  />
                )}

                {err && !confirmKind && <div className="note-err" role="alert">{err}</div>}

                <div className="note-secondary-actions">
                  <button
                    ref={acceptBtnRef}
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={busy}
                    aria-expanded={confirmKind === "accept"}
                    onClick={() => { setErr(""); setConfirmKind(confirmKind === "accept" ? null : "accept"); }}
                  >
                    验收通过…
                  </button>
                  <button
                    ref={cancelBtnRef}
                    type="button"
                    className="btn btn-quiet btn-sm"
                    disabled={busy}
                    aria-expanded={confirmKind === "cancel"}
                    onClick={() => { setErr(""); setConfirmKind(confirmKind === "cancel" ? null : "cancel"); }}
                  >
                    取消任务…
                  </button>
                  {n.task_id && (
                    <button type="button" className="btn btn-quiet btn-sm note-open" onClick={() => onPeek(n.task_id)}>
                      查看完整过程 <ChevronRight size={12} aria-hidden />
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </li>
    );
  }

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
      <NoteCriteria n={n} checkOf={checkOf} />
      <div className="note-actions">
        {n.task_id && (
          <button type="button" className="btn btn-quiet btn-sm note-open" onClick={() => onPeek(n.task_id)}>查看过程 <ChevronRight size={12} /></button>
        )}
      </div>
    </li>
  );
}

function Wall({
  notes, onPeek, onChanged, focusNoteId, approvalFeed, onRetryApprovals, workspaceByTask,
}: {
  notes: Note[];
  onPeek: (id: string) => void;
  onChanged: () => void;
  focusNoteId?: string;
  approvalFeed: ApprovalFeed;
  onRetryApprovals: (taskId: string) => void;
  workspaceByTask: Record<string, string>;
}) {
  const [showClosed, setShowClosed] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(focusNoteId ?? null);
  useEffect(() => {
    if (!focusNoteId) return;
    setExpandedId(focusNoteId);
    const frame = requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`[data-note-id="${CSS.escape(focusNoteId)}"] button.note-trigger`);
      el?.scrollIntoView({ block: "nearest" });
      el?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusNoteId]);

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
              {shown.map((n) => (
                <NoteCard
                  key={n.id}
                  n={n}
                  expanded={expandedId === n.id}
                  onToggle={() => setExpandedId(cur => cur === n.id ? null : n.id)}
                  onCollapse={() => setExpandedId(cur => cur === n.id ? null : cur)}
                  onPeek={onPeek}
                  onChanged={onChanged}
                  approvals={n.task_id ? (approvalFeed.byTask[n.task_id] ?? []) : []}
                  approvalState={n.task_id ? (approvalFeed.state[n.task_id] ?? "loading") : "ok"}
                  approvalError={n.task_id ? approvalFeed.error[n.task_id] : undefined}
                  onRetryApprovals={onRetryApprovals}
                  workspace={n.task_id ? workspaceByTask[n.task_id] : undefined}
                />
              ))}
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

async function readTopic(id: string) {
  const lines: Line[] = [];
  let after = 0;
  while (true) {
    const batch = await api.taskEvents(id, after);
    for (const e of batch) {
      if (!["user", "result", "error"].includes(e.type)) continue;
      const text = e.payload.text || "";
      lines.push({ author: e.type === "user" ? "我" : e.type === "error" ? "错误" : "小刺",
        text: e.type === "result" ? stripActions(text) : text });
    }
    if (batch.length < 500) return lines;
    after = batch[batch.length - 1].seq;
  }
}

export function AssistantPage({ onCountsChanged, onPeek, peek, resume, initialTab, focusNoteId, tasks = [] }: {
  resume?: boolean;
  initialTab?: "chat" | "wall" | "team";
  focusNoteId?: string;
  tasks?: Task[];
  onCountsChanged?: () => void;
  /** open an agent's live session in the side panel */
  onPeek: (id: string) => void;
  peek: string | null;
}) {
  const [state, setState] = useState<AssistantState | null>(null);
  const [events, setEvents] = useState<TaskEvent[]>([]);
  const [disabled, setDisabled] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [approvalFeed, setApprovalFeed] = useState<ApprovalFeed>({ byTask: {}, state: {}, error: {} });
  const approvalSeq = useRef(0);
  const [view, setView] = useState<"current" | "new" | null>(resume ? "current" : null);
  const fresh = !!state?.can_start_topic && view !== "current";
  const blank = !state?.main || fresh;
  const draftKey = blank ? "assistant-new" : "assistant-" + state.main?.id;
  const [text, setText] = useSessionDraft(draftKey);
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
  const newGoal = !openGoal && !replyTo && !isMock() ? goalMode : "";
  const models = useAssistantModels(state, sending, "chat", fresh);
  const [err, setErr] = useState("");
  const [tab, setTab] = useState<"chat" | "wall" | "team">(initialTab || (focusNoteId ? "wall" : "chat"));
  const mainRef = useRef<string>("");
  const seqRef = useRef(0);
  const draft = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (initialTab) setTab(initialTab);
    else if (focusNoteId) setTab("wall");
  }, [initialTab, focusNoteId]);

  const workspaceByTask = useMemo(
    () => Object.fromEntries(tasks.map(t => [t.id, t.workspace])),
    [tasks],
  );

  const loadApprovalsForNotes = useCallback(async (noteList: Note[], onlyTaskId?: string) => {
    const targets = noteList.filter(n => n.pending_approvals > 0 && n.task_id && (!onlyTaskId || n.task_id === onlyTaskId));
    if (!targets.length) return;
    const seq = ++approvalSeq.current;
    if (onlyTaskId) {
      setApprovalFeed(prev => ({
        ...prev,
        state: { ...prev.state, [onlyTaskId]: "loading" },
        error: { ...prev.error, [onlyTaskId]: "" },
      }));
    }
    try {
      const grouped: Record<string, Approval[]> = {};
      if (onlyTaskId) {
        const list = await api.approvals(true, onlyTaskId);
        if (seq !== approvalSeq.current) return;
        grouped[onlyTaskId] = list.filter(a => a.status === "pending");
      } else {
        const global = await api.approvals(true);
        if (seq !== approvalSeq.current) return;
        for (const item of global) {
          if (item.status !== "pending") continue;
          (grouped[item.task_id] ??= []).push(item);
        }
        // Global list caps at 200 items: fetch per task whenever count doesn't match.
        const missingTasks = targets.filter(n => (grouped[n.task_id]?.length ?? 0) < n.pending_approvals);
        if (missingTasks.length) {
          const perTask = await Promise.allSettled(
            missingTasks.map(async n => ({ taskId: n.task_id, list: await api.approvals(true, n.task_id) })),
          );
          if (seq !== approvalSeq.current) return;
          for (const res of perTask) {
            if (res.status === "fulfilled") {
              grouped[res.value.taskId] = res.value.list.filter(a => a.status === "pending");
            }
          }
        }
      }
      setApprovalFeed(prev => {
        const nextByTask = { ...prev.byTask };
        const nextState = { ...prev.state };
        const nextError = { ...prev.error };
        for (const n of targets) {
          nextByTask[n.task_id] = grouped[n.task_id] ?? [];
          nextState[n.task_id] = "ok";
          nextError[n.task_id] = "";
        }
        return { byTask: nextByTask, state: nextState, error: nextError };
      });
    } catch (e) {
      if (seq !== approvalSeq.current) return;
      const msg = (e as Error).message || "读取失败";
      setApprovalFeed(prev => {
        const nextByTask = { ...prev.byTask };
        const nextState = { ...prev.state };
        const nextError = { ...prev.error };
        for (const n of targets) {
          nextByTask[n.task_id] = [];
          nextState[n.task_id] = "error";
          nextError[n.task_id] = msg;
        }
        return { byTask: nextByTask, state: nextState, error: nextError };
      });
    }
  }, []);

  const request = useRef(0);
  const load = useCallback(async () => {
    const seq = ++request.current;
    try {
      const s = await api.assistant();
      if (seq !== request.current) return;
      if (s.main && (!s.can_start_topic || (mainRef.current && mainRef.current !== s.main.id))) setView("current");
      setState(s); setDisabled(""); setRefreshError("");
      void loadApprovalsForNotes(s.notes);
      const id = s.main?.id ?? "";
      if (id !== mainRef.current) { mainRef.current = id; seqRef.current = 0; setEvents([]); }
      if (!id) return;
      if (s.can_start_topic && view !== "current") return;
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
      if (seq === request.current) {
        const msg = (e as Error).message || "读取失败";
        setState(prev => {
          if (prev) { setRefreshError(msg); return prev; }
          setDisabled(msg);
          return prev;
        });
      }
    }
  }, [view, loadApprovalsForNotes]);

  const refresh = useRef(load);
  refresh.current = load;
  useEffect(() => {
    load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = subscribe(() => {
      if (!timer) timer = setTimeout(() => { timer = undefined; refresh.current(); }, 150);
    });
    const onOnline = () => { void refresh.current(); };
    window.addEventListener("online", onOnline);
    const poll = setInterval(() => refresh.current(), isMock() ? 1500 : 15_000);
    return () => { request.current++; approvalSeq.current++; clearTimeout(timer); unsub(); window.removeEventListener("online", onOnline); clearInterval(poll); };
  }, [load]);

  const follow = useRef(true);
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
    setView("current");
    submission.dismiss();
    void load();
  }, [accepted, load]);
  const staleReply = !!state && !!replyTo && !questions[replyTo];
  const openCount = state?.notes.filter(n => n.state !== "closed").length ?? 0;
  const goalIssue = openCount ? "请先处理未完成的任务" : "";
  const reviewIssue = state?.review_issue || "";
  const blocked = newGoal && (goalIssue || (newGoal !== "focus" && reviewIssue));
  const send = (mode?: "steer" | "background") => {
    const t = text.trim();
    if (!t || sending || blocked || staleReply || models.incomplete || goal?.state === "paused") return;
    setErr("");
    follow.current = true;
    void submission.run(
      () => models.send(t, mode, replyTo || undefined, newGoal || undefined, newGoal ? limit : undefined),
      () => { setText(""); setReplyTo(""); chooseGoal(""); },
    );
  };
  const handoff = () => {
    if (!confirm("交接当前对话？小刺会归档原对话，带着最后的回复和未完成任务开启新会话，并立即汇报进度。")) return;
    api.handoff().then(() => load()).catch((e) => setErr((e as Error).message));
  };
  const changed = () => { load(); onCountsChanged?.(); };

  const m = mood(state);
  const notes = state?.notes ?? [];
  const needs = notes.filter((n) => column(n) === "needs").length;
  const ready = models.available ?? false;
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
            <h1>小刺
              {isMock() && <span className="mock-tag" title="后端未连接，正在展示示例数据">示例数据</span>}</h1>
            <div className="assistant-line">{disabled || m.line}</div>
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
              list={() => req<Topic[]>("/api/assistant/topics")} read={readTopic}/>}
          </div>}
          {!blank && goal && (openGoal || !events.some(event => event.payload.goal?.id === goal.id)) && <GoalPanel key={goal.id} goal={goal} notes={notes} busy={!!state?.busy} refresh={changed} error={setErr} peek={onPeek}/>}
          <div className="assistant-scroll" ref={scroller} onScroll={e => {
            const el = e.currentTarget;
            follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
          }}>
            {!state ? null : !blank ? <Timeline key={state.main?.id} events={events} state={state} notes={state.notes} onPeek={onPeek} peek={peek} /> : (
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
          {!isMock() && <div className="goal-tools goal-row">
            {!openGoal && !replyTo && <GoalPicker goalIssue={goalIssue} reviewIssue={reviewIssue} mode={goalMode} choose={chooseGoal} limit={limit} setLimit={setLimit} disabled={sending || !!state?.busy}/>}
            {!sending && <VoiceDraft append={phrase => { setText(text + phrase); draft.current?.focus(); }} error={setErr}/>}
          </div>}
          <div className={`composer assistant-composer${!ready ? " is-disabled" : ""}`}>
            <textarea ref={draft} rows={1} value={text} readOnly={sending} title="Enter 发送，Shift+Enter 换行" disabled={!ready && !isMock()}
              placeholder={!ready && !isMock() ? `小刺还不能工作：${state?.agent_reason || "没有可用的 Agent"}` : replyTo ? "回答选中的问题，其他工作继续执行" : state?.busy ? "回车排到下一轮，独立任务可交给后台" : fresh ? "开始新话题…" : "跟小刺说要办什么…"}
              onChange={e => { if (!sending) { submission.dismiss(); setText(e.target.value); } }}
              onKeyDown={e => sendOnEnter(e, send)} />
            {err && <span className="composer-err">{err}</span>}
            <button className="btn btn-primary" onClick={() => send()} aria-disabled={sending} disabled={!sending && (!text.trim() || !!blocked || staleReply || models.incomplete || goal?.state === "paused")} aria-label="发送" title={newGoal ? "启动目标" : state?.busy ? "排到下一轮" : "发送"}>
              {state?.busy ? <CornerDownLeft size={14} /> : <ArrowUp size={18} />}
            </button>
            {sending && <span className="assistant-models" role="status">正在发送给小刺…</span>}
            {sendError && <span className="assistant-models" role="alert">发送未确认，草稿已保留。请先核对对话再重试。{sendError}</span>}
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
          {refreshError && (
            <div className="notice wall-refresh-err" role="alert">
              <span>任务列表未能刷新（{refreshError}），当前显示上次结果。</span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void load()}>重试</button>
            </div>
          )}
          <Wall
            notes={notes}
            onPeek={onPeek}
            onChanged={changed}
            focusNoteId={focusNoteId}
            approvalFeed={approvalFeed}
            onRetryApprovals={taskId => void loadApprovalsForNotes(notes, taskId)}
            workspaceByTask={workspaceByTask}
          />
        </section>
        <section className="assistant-wall" id="assistant-team" role="tabpanel" aria-labelledby="assistant-team-tab" hidden={tab !== "team"}>
          <div className="role-board">
            <div className="wall-title">协作成员 <span>{state?.roles?.length ?? 0}</span>
              <a href="#/agents?tab=resident">管理成员</a>
            </div>
            <p>执行成员负责完成任务，复核成员独立检查结果。展开成员可查看职责。</p>
            {reviewIssue && <p className="notice">{reviewIssue}。团队复核和双方案比选暂不可用。</p>}
            {goalIssue && <p>{goalIssue}，再起草协作任务。</p>}
            {state?.roles?.map((role) => {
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
            {!!state?.roles?.length && !openGoal && <button type="button" className="btn btn-ghost btn-sm" disabled={!!reviewIssue || !!goalIssue || !!text || !!replyTo || sending || state.busy}
              onClick={() => { chooseGoal("team"); setText("请按团队职责分工，独立任务并行，交付后安排独立复核。目标是"); setTab("chat"); requestAnimationFrame(() => draft.current?.focus()); }}>起草协作任务</button>}
          </div>
        </section>
      </div>
    </div>
  );
}
