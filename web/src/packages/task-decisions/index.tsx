import { AlertTriangle, Check, ChevronDown, ChevronRight, CircleDashed, ExternalLink, RefreshCw, ShieldAlert, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import "./decisions.css";
import {
  assessApproval,
  checkForCriterion,
  noteConfirmCopy,
  resumeConsequence,
  summarizeNoteWait,
  type ApprovalFetchState,
  type ConfirmKind,
  type DecisionApproval,
  type DecisionNoteInput,
} from "./model";

export * from "./model";

export function ApprovalConsequenceNotice({
  approval,
  totalPending = 1,
  compact = false,
}: {
  approval: Pick<DecisionApproval, "tool" | "input">;
  totalPending?: number;
  compact?: boolean;
}) {
  const assessment = assessApproval(approval, totalPending);
  return (
    <div className={`td-consequence${assessment.incomplete || totalPending > 1 ? " is-warn" : ""}`}>
      <p>{assessment.consequence}</p>
      {assessment.warnings.length > 0 && (
        <ul className="td-consequence-list">
          {(compact ? assessment.warnings.slice(0, 2) : assessment.warnings).map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function InlineConfirmBox({
  title,
  body,
  warning,
  confirmLabel,
  tone = "danger",
  busy = false,
  error = "",
  onConfirm,
  onCancel,
}: {
  title: string;
  body: string;
  warning?: string;
  confirmLabel: string;
  tone?: "danger" | "warn";
  busy?: boolean;
  error?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    boxRef.current?.scrollIntoView({ block: "nearest" });
    cancelRef.current?.focus();
  }, []);

  return (
    <div
      ref={boxRef}
      className={`td-confirm${tone === "warn" ? " is-warn" : ""}`}
      role="region"
      aria-label={title}
      data-decision-guard="open"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          if (!busy) onCancel();
        }
      }}
    >
      <div className="td-confirm-title">{title}</div>
      <p className="td-confirm-body">{body}</p>
      {warning && <p className="td-confirm-warn">{warning}</p>}
      {error && <div className="td-alert" role="alert">{error}</div>}
      <div className="td-actions">
        <button
          ref={cancelRef}
          type="button"
          className="td-btn td-btn-ghost"
          disabled={busy}
          onClick={onCancel}
        >
          取消返回
        </button>
        <button
          type="button"
          className={`td-btn ${tone === "danger" ? "td-btn-danger" : "td-btn-primary"}`}
          disabled={busy}
          onClick={onConfirm}
        >
          {busy ? "处理中…" : confirmLabel}
        </button>
      </div>
    </div>
  );
}

export function TaskCloseConfirm({
  taskTitle,
  isNoteTask,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  taskTitle: string;
  isNoteTask: boolean;
  busy: boolean;
  error?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="td-task-close-bar">
      <InlineConfirmBox
        title={isNoteTask ? `关闭「${taskTitle}」并视为验收通过？` : `确认关闭任务「${taskTitle}」？`}
        body={
          isNoteTask
            ? "该任务属于小刺便签。关闭后系统会将其直接视为「验收通过」，并通知小刺不用再验收。若要放弃此任务，请返回小刺任务进度选择「取消任务」。"
            : "关闭后任务将标记为已结束，无法继续追问。"
        }
        warning={isNoteTask ? "注意：此操作等同于人工验收通过，不会回滚改动且不可撤销。" : undefined}
        confirmLabel={isNoteTask ? "确认关闭并视为通过" : "确认关闭任务"}
        tone={isNoteTask ? "danger" : "warn"}
        busy={busy}
        error={error}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    </div>
  );
}

export interface WaitingNoteCardProps {
  note: DecisionNoteInput;
  metaText: string;
  expanded: boolean;
  highlighted?: boolean;
  panelOpen?: boolean;
  approvals: DecisionApproval[];
  approvalsState: ApprovalFetchState;
  draft: string;
  onDraftChange: (value: string) => void;
  onToggle: () => void;
  onPeek: (taskId: string, trigger?: HTMLElement | null) => void;
  onNoteAction: (action: "accept" | "cancel" | "resume", text?: string) => Promise<void>;
  onDecideApproval: (approvalId: string, allow: boolean) => Promise<{ conflict?: "already" | "expired"; status?: string }>;
  onRetryApprovals: () => void;
  triggerRef?: (el: HTMLButtonElement | null) => void;
  processButtonRef?: (el: HTMLButtonElement | null) => void;
  formatCountdown?: (expiresAt: string) => string | null;
}

export function WaitingNoteCard({
  note,
  metaText,
  expanded,
  highlighted = false,
  panelOpen = false,
  approvals,
  approvalsState,
  draft,
  onDraftChange,
  onToggle,
  onPeek,
  onNoteAction,
  onDecideApproval,
  onRetryApprovals,
  triggerRef,
  processButtonRef,
  formatCountdown,
}: WaitingNoteCardProps) {
  const [replyOpen, setReplyOpen] = useState(false);
  const [confirmKind, setConfirmKind] = useState<ConfirmKind | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [receipt, setReceipt] = useState("");
  const [decidedById, setDecidedById] = useState<Record<string, string>>({});

  const localTriggerRef = useRef<HTMLButtonElement | null>(null);
  const acceptBtnRef = useRef<HTMLButtonElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const resumeBtnRef = useRef<HTMLButtonElement | null>(null);
  const replyInputRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingFocusRef = useRef<"accept" | "cancel" | "resume" | "trigger" | null>(null);

  const summary = summarizeNoteWait(note, approvals, approvalsState);
  const hasDraft = draft.trim().length > 0;

  // Restore focus immediately after React commits the closed state (zero BODY flash).
  useEffect(() => {
    const target = pendingFocusRef.current;
    if (!target) return;
    if (target === "accept" && !confirmKind) {
      pendingFocusRef.current = null;
      acceptBtnRef.current?.focus();
    } else if (target === "cancel" && !confirmKind) {
      pendingFocusRef.current = null;
      cancelBtnRef.current?.focus();
    } else if (target === "resume" && !replyOpen) {
      pendingFocusRef.current = null;
      resumeBtnRef.current?.focus();
    } else if (target === "trigger" && !expanded) {
      pendingFocusRef.current = null;
      localTriggerRef.current?.focus();
    }
  }, [confirmKind, replyOpen, expanded]);

  // Reset transient confirmation/reply UI whenever collapsed or locked by side panel.
  useEffect(() => {
    if (!expanded) {
      setConfirmKind(null);
      setReplyOpen(false);
      setErr("");
      setReceipt("");
    }
  }, [expanded]);

  useEffect(() => {
    if (panelOpen) {
      setConfirmKind(null);
    }
  }, [panelOpen]);

  const activeApprovals = approvals.filter((a) => !decidedById[a.id] && a.status === "pending");

  const runNoteAction = async (action: "accept" | "cancel" | "resume", text?: string) => {
    if (busy) return;
    setBusy(true);
    setErr("");
    setReceipt("");
    try {
      await onNoteAction(action, text);
      if (action === "resume") {
        onDraftChange("");
        setReplyOpen(false);
      }
      setConfirmKind(null);
    } catch (e) {
      setErr((e as Error).message || "操作失败，请核对最新状态后再试");
    } finally {
      setBusy(false);
    }
  };

  const runDecide = async (a: DecisionApproval, allow: boolean) => {
    if (busy) return;
    setBusy(true);
    setErr("");
    setReceipt("");
    try {
      const r = await onDecideApproval(a.id, allow);
      if (r.conflict === "already") {
        const label = r.status === "allowed" ? "已允许" : r.status === "denied" ? "已拒绝" : "已过期";
        setDecidedById((m) => ({ ...m, [a.id]: `已在其他设备处理（${label}）` }));
        setReceipt(`该审批已在其他设备处理：${label}`);
      } else if (r.conflict === "expired") {
        setDecidedById((m) => ({ ...m, [a.id]: "已过期（自动拒绝）" }));
        setReceipt("Agent 已不再等待这条审批（超时自动拒绝）");
      } else {
        setDecidedById((m) => ({ ...m, [a.id]: allow ? "已允许" : "已拒绝" }));
        setReceipt(allow ? "已允许该操作" : "已拒绝该操作");
      }
    } catch (e) {
      setErr(`提交失败：${(e as Error).message || "请重试"}。未自动重发，请先核对状态。`);
    } finally {
      setBusy(false);
    }
  };

  const closeConfirm = () => {
    pendingFocusRef.current = confirmKind ?? "trigger";
    setConfirmKind(null);
    setErr("");
  };

  const collapseCard = () => {
    pendingFocusRef.current = "trigger";
    onToggle();
  };

  const confirmCopy = confirmKind ? noteConfirmCopy(confirmKind, note) : null;

  return (
    <li
      className={`td-card is-needs${expanded ? " is-open" : ""}${highlighted ? " is-highlighted" : ""}`}
      data-note-id={note.id}
      onKeyDown={(e) => {
        if (e.key === "Escape" && expanded && !e.defaultPrevented && !e.nativeEvent.isComposing && !panelOpen) {
          e.preventDefault();
          e.stopPropagation();
          if (confirmKind) {
            if (!busy) closeConfirm();
          } else if (replyOpen) {
            pendingFocusRef.current = "resume";
            setReplyOpen(false);
          } else {
            collapseCard();
          }
        }
      }}
    >
      <button
        type="button"
        ref={(el) => {
          localTriggerRef.current = el;
          triggerRef?.(el);
        }}
        className="td-trigger"
        aria-expanded={expanded}
        aria-controls={`td-drawer-${note.id}`}
        onClick={onToggle}
      >
        <span className={`td-trigger-icon${summary.isFailed ? " is-err" : ""}`} aria-hidden="true">
          {summary.hasApprovalWait && !summary.hasUserWait ? <ShieldAlert size={16} /> : <AlertTriangle size={16} />}
        </span>
        <span className="td-trigger-main">
          <span className="td-trigger-top">
            <span className="td-title">{note.title}</span>
            <span className={`td-badge ${summary.isFailed ? "is-err" : "is-warn"}`}>{summary.reasonLabel}</span>
            {summary.checksLabel && <span className="td-badge">{summary.checksLabel}</span>}
            {note.round > 0 && <span className="td-badge">返工 {note.round}</span>}
            {hasDraft && <span className="td-badge is-draft">有草稿</span>}
          </span>
          <span className="td-meta">{metaText}</span>
          <span className={`td-reason-line${summary.hasApprovalWait && !summary.hasUserWait && approvalsState === "ready" && approvals.length > 0 ? " is-code" : ""}`}>
            {summary.reasonText}
          </span>
        </span>
        <span className="td-trigger-aside">
          {expanded ? "收起" : "核对"}
          {expanded ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />}
        </span>
      </button>

      {expanded && (
        <div className="td-drawer" id={`td-drawer-${note.id}`}>
          {panelOpen && (
            <div className="td-locked" role="status">
              <span>已在过程面板打开，为防重复提交请先在面板中处理或关闭面板。</span>
            </div>
          )}

          {/* Section 1: Waiting approval details & safe decision */}
          {summary.hasApprovalWait && (
            <div>
              <div className="td-section-label">等待审批</div>
              {approvalsState === "loading" && (
                <div className="td-status" role="status">正在拉取最新审批状态，完成前不可提交…</div>
              )}
              {approvalsState === "error" && (
                <div className="td-alert" role="alert">
                  审批状态拉取失败，暂不可直接允许或拒绝。
                  <div className="td-actions" style={{ marginTop: 8 }}>
                    <button type="button" className="td-btn td-btn-ghost" onClick={onRetryApprovals}>
                      <RefreshCw size={13} /> 重试读取
                    </button>
                    {note.task_id && (
                      <button
                        type="button"
                        className="td-btn td-btn-quiet"
                        onClick={(e) => onPeek(note.task_id, e.currentTarget)}
                      >
                        查看完整过程 <ExternalLink size={13} />
                      </button>
                    )}
                  </div>
                </div>
              )}
              {approvalsState === "ready" && activeApprovals.length === 0 && !receipt && (
                <div className="td-alert" role="alert">
                  当前审批列表中未匹配到待审批记录（可能超过列表上限或已在其他设备处理），暂不可直接提交。
                  <div className="td-actions" style={{ marginTop: 8 }}>
                    <button type="button" className="td-btn td-btn-ghost" onClick={onRetryApprovals}>
                      <RefreshCw size={13} /> 重新核对
                    </button>
                    {note.task_id && (
                      <button
                        type="button"
                        className="td-btn td-btn-primary"
                        onClick={(e) => onPeek(note.task_id, e.currentTarget)}
                      >
                        查看完整过程 <ExternalLink size={13} />
                      </button>
                    )}
                  </div>
                </div>
              )}
              {approvalsState === "ready" && activeApprovals.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {activeApprovals.map((a) => {
                    const assessment = assessApproval(a, activeApprovals.length);
                    const left = a.expires_at && formatCountdown ? formatCountdown(a.expires_at) : null;
                    return (
                      <div key={a.id} className="td-approval-box">
                        <div className="td-approval-head">
                          <ShieldAlert size={14} aria-hidden="true" />
                          <span>{a.tool}</span>
                          {left && <span className="td-badge is-warn">剩余 {left}</span>}
                          <span className="td-approval-id">#{a.id}</span>
                        </div>
                        {a.input ? (
                          <pre className="td-code">{a.input}</pre>
                        ) : (
                          <div className="td-status">未提供具体参数</div>
                        )}
                        <ApprovalConsequenceNotice approval={a} totalPending={activeApprovals.length} />
                        {!panelOpen && (
                          <div className="td-actions">
                            {!assessment.blockInlineAllow ? (
                              <>
                                <button
                                  type="button"
                                  className="td-btn td-btn-allow"
                                  disabled={busy}
                                  onClick={() => runDecide(a, true)}
                                >
                                  <Check size={14} /> 允许执行
                                </button>
                                <button
                                  type="button"
                                  className="td-btn td-btn-ghost"
                                  disabled={busy}
                                  onClick={() => runDecide(a, false)}
                                >
                                  <X size={14} /> 拒绝
                                </button>
                              </>
                            ) : (
                              <>
                                {note.task_id && (
                                  <button
                                    type="button"
                                    className="td-btn td-btn-primary"
                                    onClick={(e) => onPeek(note.task_id, e.currentTarget)}
                                  >
                                    查看完整过程核对 <ExternalLink size={13} />
                                  </button>
                                )}
                                {activeApprovals.length === 1 && (
                                  <button
                                    type="button"
                                    className="td-btn td-btn-ghost"
                                    disabled={busy}
                                    onClick={() => runDecide(a, false)}
                                  >
                                    <X size={14} /> 拒绝
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Section 2: User decision (needs_user) */}
          {summary.hasUserWait && (
            <div>
              <div className="td-section-label">等待原因</div>
              <p className="td-reason-full">{note.reason || "需要你决定下一步操作。"}</p>
            </div>
          )}

          {/* Collapsible criteria checklist (secondary evidence on demand to keep 390px compact) */}
          {note.done_when.length > 0 && (
            <details className="td-fold">
              <summary>
                <span>验收标准 · {summary.checksMet}/{summary.checksTotal} 已达标</span>
              </summary>
              <ul className="td-checks">
                {note.done_when.map((c, i) => {
                  const ck = checkForCriterion(note, c, i);
                  return (
                    <li key={c} className={ck ? (ck.met ? "is-met" : "is-unmet") : ""}>
                      {ck ? (ck.met ? <Check size={13} /> : <X size={13} />) : <CircleDashed size={13} />}
                      <span>
                        {c}
                        {ck?.evidence && <span className="td-check-ev">{ck.evidence}</span>}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </details>
          )}

          {/* Resume editor */}
          {summary.hasUserWait && replyOpen && !panelOpen && !confirmKind && (
            <div className="td-reply">
              <div className="td-consequence">
                <p>{resumeConsequence(note)}</p>
              </div>
              <textarea
                ref={replyInputRef}
                rows={2}
                aria-label="补充说明"
                value={draft}
                disabled={busy}
                placeholder="写明接下来怎么处理（草稿仅保留在当前标签页内存）"
                onChange={(e) => {
                  setErr("");
                  onDraftChange(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                    e.preventDefault();
                    if (!busy && draft.trim()) void runNoteAction("resume", draft.trim());
                  }
                }}
              />
              <div className="td-actions">
                <button
                  type="button"
                  className="td-btn td-btn-primary"
                  disabled={busy || !draft.trim()}
                  onClick={() => runNoteAction("resume", draft.trim())}
                >
                  {busy ? "发送中…" : "发送并继续"}
                </button>
                <button
                  type="button"
                  className="td-btn td-btn-ghost"
                  disabled={busy}
                  onClick={() => runNoteAction("resume", "继续")}
                >
                  直接发送「继续」
                </button>
                <button
                  type="button"
                  className="td-btn td-btn-quiet"
                  disabled={busy}
                  onClick={() => {
                    pendingFocusRef.current = "resume";
                    setReplyOpen(false);
                  }}
                >
                  收起输入
                </button>
              </div>
            </div>
          )}

          {/* Inline consequence confirmation for accept / cancel */}
          {summary.hasUserWait && confirmKind && confirmCopy && !panelOpen && (
            <InlineConfirmBox
              title={confirmCopy.title}
              body={confirmCopy.body}
              warning={confirmCopy.warning}
              confirmLabel={confirmCopy.confirmLabel}
              tone={confirmCopy.tone}
              busy={busy}
              error={err}
              onConfirm={() => void runNoteAction(confirmKind)}
              onCancel={closeConfirm}
            />
          )}

          {receipt && <div className="td-status" role="status">{receipt}</div>}
          {err && !confirmKind && <div className="td-alert" role="alert">{err}</div>}

          {/* Primary & secondary footer actions */}
          <div className="td-actions">
            {summary.hasUserWait && !panelOpen && !confirmKind && (
              <>
                {!replyOpen && (
                  <button
                    ref={resumeBtnRef}
                    type="button"
                    className="td-btn td-btn-primary"
                    disabled={busy}
                    onClick={() => {
                      setReplyOpen(true);
                      requestAnimationFrame(() => replyInputRef.current?.focus());
                    }}
                  >
                    {hasDraft ? "继续编辑说明" : "补充说明并继续"}
                  </button>
                )}
                <button
                  ref={acceptBtnRef}
                  type="button"
                  className="td-btn td-btn-ghost"
                  disabled={busy}
                  onClick={() => {
                    setReplyOpen(false);
                    setErr("");
                    setConfirmKind("accept");
                  }}
                >
                  验收通过…
                </button>
                <button
                  ref={cancelBtnRef}
                  type="button"
                  className="td-btn td-btn-quiet"
                  disabled={busy}
                  onClick={() => {
                    setReplyOpen(false);
                    setErr("");
                    setConfirmKind("cancel");
                  }}
                >
                  取消任务…
                </button>
              </>
            )}
            <span className="td-actions-tail">
              {note.task_id && (
                <button
                  ref={processButtonRef}
                  type="button"
                  className="td-btn td-btn-quiet"
                  onClick={(e) => onPeek(note.task_id, e.currentTarget)}
                >
                  查看完整过程 <ChevronRight size={14} />
                </button>
              )}
              <button type="button" className="td-btn td-btn-quiet" onClick={collapseCard}>
                取消返回
              </button>
            </span>
          </div>
        </div>
      )}
    </li>
  );
}
