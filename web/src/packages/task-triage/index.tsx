import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  AlertTriangle, Check, ChevronDown, ChevronRight, CircleDashed, ExternalLink, RefreshCw, ShieldAlert, X,
} from "lucide-react";
import {
  approvalComplexity,
  approvalOutcomeText,
  blockingReasons,
  canSubmitResume,
  endConsequence,
  formatCountdown,
  nextEscapeLayer,
  resolveApprovalState,
  summarizeCriteria,
  type ApprovalFeed,
  type DecideOutcome,
  type EndAction,
  type TriageApproval,
  type TriageTask,
} from "./model";
import "./triage.css";

export * from "./model";

export interface TaskTriageCardProps {
  task: TriageTask;
  expanded: boolean;
  detailOpen: boolean;
  now: number;
  draft: string;
  approvalFeed: ApprovalFeed;
  triggerRef?: (el: HTMLButtonElement | null) => void;
  detailTriggerRef?: (el: HTMLButtonElement | null) => void;
  onToggleExpand: () => void;
  onCollapse: () => void;
  onDraftChange: (value: string) => void;
  onOpenDetail: () => void;
  onCloseDetail?: () => void;
  onReloadApprovals: () => void;
  onRefresh: () => void;
  onDecideApproval: (approval: TriageApproval, allow: boolean) => Promise<DecideOutcome>;
  onResume: (instruction: string) => Promise<void>;
  onEndTask: (action: EndAction) => Promise<void>;
}

export function TaskTriageCard({
  task,
  expanded,
  detailOpen,
  now,
  draft,
  approvalFeed,
  triggerRef,
  detailTriggerRef,
  onToggleExpand,
  onCollapse,
  onDraftChange,
  onOpenDetail,
  onCloseDetail,
  onReloadApprovals,
  onRefresh,
  onDecideApproval,
  onResume,
  onEndTask,
}: TaskTriageCardProps) {
  const [endOpen, setEndOpen] = useState(false);
  const [confirming, setConfirming] = useState<EndAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState("");
  const [err, setErr] = useState("");
  const busyRef = useRef(false);
  const localTrigger = useRef<HTMLButtonElement | null>(null);
  const endToggleRef = useRef<HTMLButtonElement | null>(null);
  const endActionRefs = useRef<Partial<Record<EndAction, HTMLButtonElement | null>>>({});
  const confirmBoxRef = useRef<HTMLDivElement | null>(null);
  const confirmCancelRef = useRef<HTMLButtonElement | null>(null);
  const pendingFocus = useRef<"trigger" | "end-toggle" | EndAction | null>(null);

  const reasons = blockingReasons(task);
  const criteria = summarizeCriteria(task.doneWhen, task.checks);
  const resumeGate = canSubmitResume({
    text: draft,
    pendingApprovals: task.pendingApprovals,
    busy,
    detailOpen,
  });

  useEffect(() => {
    if (!expanded || detailOpen) {
      setEndOpen(false);
      setConfirming(null);
      setErr("");
    }
  }, [expanded, detailOpen]);

  useEffect(() => {
    if (confirming) {
      confirmBoxRef.current?.scrollIntoView({ block: "nearest" });
      confirmCancelRef.current?.focus({ preventScroll: true });
      return;
    }
    const target = pendingFocus.current;
    if (!target) return;
    pendingFocus.current = null;
    if (target === "trigger") localTrigger.current?.focus({ preventScroll: true });
    else if (target === "end-toggle") endToggleRef.current?.focus({ preventScroll: true });
    else endActionRefs.current[target]?.focus({ preventScroll: true });
  }, [confirming, endOpen, expanded]);

  const setMainTrigger = (el: HTMLButtonElement | null) => {
    localTrigger.current = el;
    triggerRef?.(el);
  };

  const collapseAndFocus = () => {
    pendingFocus.current = "trigger";
    setConfirming(null);
    setEndOpen(false);
    setErr("");
    onCollapse();
  };

  const handlePanelKeyDown = (e: KeyboardEvent<HTMLLIElement>) => {
    if (e.key !== "Escape" || e.nativeEvent.isComposing || e.defaultPrevented) return;
    const layer = nextEscapeLayer({ confirming, endOpen, expanded: expanded && !detailOpen });
    if (layer === "none") return;
    e.preventDefault();
    e.stopPropagation();
    if (layer === "confirm") {
      pendingFocus.current = confirming;
      setConfirming(null);
    } else if (layer === "end") {
      pendingFocus.current = "end-toggle";
      setEndOpen(false);
    } else if (layer === "panel") {
      collapseAndFocus();
    }
  };

  const handleDecide = async (approval: TriageApproval, allow: boolean) => {
    if (busyRef.current || detailOpen) return;
    busyRef.current = true;
    setDecidingId(approval.id);
    setErr("");
    setFeedback("");
    try {
      const outcome = await onDecideApproval(approval, allow);
      setFeedback(approvalOutcomeText(allow, outcome));
    } catch (error) {
      setErr(`操作失败：${(error as Error).message}`);
    } finally {
      busyRef.current = false;
      setDecidingId(null);
    }
  };

  const handleResume = async () => {
    if (busyRef.current || !resumeGate.allowed) return;
    busyRef.current = true;
    setBusy(true);
    setErr("");
    setFeedback("");
    try {
      await onResume(draft.trim());
      onDraftChange("");
      collapseAndFocus();
    } catch (error) {
      setErr(`发送失败（草稿已保留，未自动重发）：${(error as Error).message}`);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleConfirmEnd = async () => {
    if (!confirming || busyRef.current || detailOpen) return;
    const action = confirming;
    busyRef.current = true;
    setBusy(true);
    setErr("");
    setFeedback("");
    try {
      await onEndTask(action);
      setConfirming(null);
      setEndOpen(false);
      onCollapse();
    } catch (error) {
      setErr(`操作失败：${(error as Error).message}`);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const pendingApprovals = approvalFeed.items.filter(
    (item) => resolveApprovalState(item, "ok", now) === "pending",
  );
  const complexity = approvalComplexity(pendingApprovals, task.pendingApprovals);
  const confirmSpec = confirming ? endConsequence(task, confirming, criteria) : null;
  const hasDraft = draft.trim().length > 0;

  return (
    <li className={`triage-card${expanded && !detailOpen ? " is-expanded" : ""}`} data-triage-id={task.id} onKeyDown={handlePanelKeyDown}>
      <div className="triage-head">
        <span className="triage-title">{task.title}</span>
        <span className="triage-badges">
          {hasDraft && !expanded && <span className="triage-chip is-draft">有草稿</span>}
          {task.taskStatus === "failed" && <span className="triage-chip is-failed">执行失败</span>}
          {!!task.round && task.round > 0 && <span className="triage-chip">返工 {task.round}</span>}
        </span>
      </div>

      <div className="triage-meta">
        <span>{task.agentLabel}{task.node ? ` · ${task.node}` : ""} · {task.timeLabel}</span>
        {criteria.total > 0 && (
          <span className="triage-criteria-pill">
            完成标准 {criteria.met}/{criteria.total} 达标
          </span>
        )}
      </div>

      {reasons.length > 0 && (
        <ul className="triage-reasons">
          {reasons.map((item) => (
            <li key={item.kind} className="triage-reason">
              {item.kind === "approval" ? <ShieldAlert size={14} aria-hidden /> : <AlertTriangle size={14} aria-hidden />}
              <span className="triage-reason-label">{item.label}：</span>
              <span className="triage-reason-detail">{item.detail}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="triage-bar">
        {detailOpen ? (
          <>
            <span className="triage-locked-hint" role="status">
              <ExternalLink size={14} aria-hidden /> 已在过程面板打开（单入口处理中）
            </span>
            {onCloseDetail && (
              <button
                ref={detailTriggerRef}
                type="button"
                className="btn btn-ghost btn-sm triage-open-detail"
                onClick={onCloseDetail}
              >
                返回列表
              </button>
            )}
          </>
        ) : (
          <>
            <button
              ref={setMainTrigger}
              type="button"
              className={`btn ${expanded ? "btn-ghost" : "btn-primary"} btn-sm`}
              aria-expanded={expanded}
              onClick={expanded ? collapseAndFocus : onToggleExpand}
            >
              {expanded ? "收起返回" : "核对原因与处理"}
            </button>
            {task.taskId && (
              <button
                ref={detailTriggerRef}
                type="button"
                className="btn btn-quiet btn-sm triage-open-detail"
                onClick={onOpenDetail}
              >
                查看过程 <ChevronRight size={13} aria-hidden />
              </button>
            )}
          </>
        )}
      </div>

      {expanded && !detailOpen && (
        <div className="triage-panel" role="region" aria-label={`${task.title} 处理详情`}>
          {task.pendingApprovals > 0 && (
            <section className="triage-section" aria-label="待审批操作">
              <h4 className="triage-section-title"><ShieldAlert size={14} aria-hidden /> 待审批操作</h4>
              {approvalFeed.status === "loading" || approvalFeed.status === "idle" ? (
                <div className="triage-status" role="status">正在核对最新审批状态…</div>
              ) : approvalFeed.status === "error" ? (
                <div className="triage-error">
                  <span>审批状态未知（{approvalFeed.error || "加载失败"}），暂不可授权。</span>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={onReloadApprovals}>
                    <RefreshCw size={13} aria-hidden /> 重试核对
                  </button>
                </div>
              ) : pendingApprovals.length === 0 ? (
                <div className="triage-status" role="status">
                  <span>当前已无待审批操作（可能已在其他设备处理或已过期）。</span>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={onRefresh}>刷新列表</button>
                </div>
              ) : (
                <>
                  {complexity.complex && task.taskId && (
                    <div className="triage-callout">
                      <span>{complexity.reason}</span>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenDetail}>
                        在过程面板对照日志核对
                      </button>
                    </div>
                  )}
                  {pendingApprovals.map((approval) => {
                    const left = formatCountdown(approval.expires_at, now);
                    const state = resolveApprovalState(approval, "ok", now);
                    const disabled = decidingId !== null || state !== "pending";
                    return (
                      <div key={approval.id} className="triage-approval-box">
                        <div className="triage-approval-head">
                          <span>工具 · {approval.tool}</span>
                          {left && <span className="triage-countdown" title="超时后自动拒绝">剩余 {left}</span>}
                        </div>
                        <pre className="triage-code">{approval.input || "（未提供具体参数，请先打开完整过程核对）"}</pre>
                        {approval.reason && <p className="triage-consequence">请求原因：{approval.reason}</p>}
                        <p className="triage-consequence">
                          后果：允许后将立即在 {task.node || "目标节点"} 执行此操作；拒绝将中止本次调用，Agent 需另寻方案。
                        </p>
                        <div className="triage-actions">
                          <button
                            type="button"
                            className="btn btn-allow btn-sm"
                            disabled={disabled}
                            onClick={() => void handleDecide(approval, true)}
                          >
                            <Check size={14} aria-hidden /> 允许执行
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={disabled}
                            onClick={() => void handleDecide(approval, false)}
                          >
                            <X size={14} aria-hidden /> 拒绝本次
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </>
              )}
            </section>
          )}

          {criteria.total > 0 && (
            <section className="triage-section" aria-label="完成标准与证据">
              <h4 className="triage-section-title">完成标准（{criteria.met}/{criteria.total} 达标）</h4>
              <ul className="triage-checks">
                {criteria.items.map((item) => (
                  <li key={item.criterion} className={item.status === "met" ? "is-met" : item.status === "unmet" ? "is-unmet" : ""}>
                    {item.status === "met"
                      ? <Check size={13} aria-hidden />
                      : item.status === "unmet"
                        ? <X size={13} aria-hidden />
                        : <CircleDashed size={13} aria-hidden />}
                    <span className="triage-check-main">
                      <span>{item.criterion}</span>
                      {item.evidence && <span className="triage-check-evidence">证据：{item.evidence}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {task.state === "needs_user" && (
            <section className="triage-section triage-resume" aria-label="给原任务发指令">
              <h4 className="triage-section-title">恢复执行（发送给原任务）</h4>
              <p className="triage-consequence">
                指令会直接发给原任务（{task.agentLabel}{task.node ? ` · ${task.node}` : ""}）继续执行，不会自动切换运行时或放开权限；如需换工具或重派，请回小刺对话重新安排。
              </p>
              {task.pendingApprovals > 0 && (
                <div className="triage-status" role="status">请先处理上方待审批操作，再决定是否继续任务。</div>
              )}
              <textarea
                rows={2}
                aria-label={`给 ${task.title} 的下一步指示`}
                value={draft}
                disabled={busy || task.pendingApprovals > 0}
                placeholder="写明原任务接下来怎么做（Enter 发送，Shift+Enter 换行）"
                onChange={(e) => { setErr(""); onDraftChange(e.target.value); }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
                    e.preventDefault();
                    if (!e.repeat && resumeGate.allowed) void handleResume();
                  }
                }}
              />
              <div className="triage-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={!resumeGate.allowed}
                  onClick={() => void handleResume()}
                >
                  {busy ? "发送中…" : "发送指示并继续"}
                </button>
                <button
                  type="button"
                  className="btn btn-quiet btn-sm"
                  disabled={busy}
                  onClick={collapseAndFocus}
                >
                  {hasDraft ? "暂存草稿并返回" : "收起返回"}
                </button>
              </div>
            </section>
          )}

          {task.state === "needs_user" && (
            <section className="triage-end" aria-label="结束此任务">
              <button
                ref={endToggleRef}
                type="button"
                className="triage-end-toggle"
                aria-expanded={endOpen}
                onClick={() => {
                  if (endOpen) {
                    setEndOpen(false);
                    setConfirming(null);
                  } else {
                    setEndOpen(true);
                  }
                }}
              >
                {endOpen ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                结束此任务（验收或终止）
              </button>

              {endOpen && !confirmSpec && (
                <div className="triage-actions">
                  <button
                    ref={(el) => { endActionRefs.current.accept = el; }}
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={busy}
                    onClick={() => setConfirming("accept")}
                  >
                    标记验收通过
                  </button>
                  <button
                    ref={(el) => { endActionRefs.current.cancel = el; }}
                    type="button"
                    className="btn btn-quiet btn-sm"
                    disabled={busy}
                    onClick={() => setConfirming("cancel")}
                  >
                    终止并取消便签
                  </button>
                </div>
              )}

              {endOpen && confirmSpec && (
                <div ref={confirmBoxRef} className="triage-confirm" role="group" aria-label={confirmSpec.heading}>
                  <strong>{confirmSpec.heading}</strong>
                  <p>{confirmSpec.body}</p>
                  <div className="triage-actions">
                    <button
                      ref={confirmCancelRef}
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={busy}
                      onClick={() => {
                        pendingFocus.current = confirming;
                        setConfirming(null);
                      }}
                    >
                      {confirmSpec.cancelLabel}
                    </button>
                    <button
                      type="button"
                      className={`btn btn-sm ${confirmSpec.danger ? "triage-btn-danger" : "btn-primary"}`}
                      disabled={busy}
                      onClick={() => void handleConfirmEnd()}
                    >
                      {busy ? "处理中…" : confirmSpec.confirmLabel}
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          {feedback && <div className="triage-status" role="status">{feedback}</div>}
          {err && <div className="triage-error" role="status">{err}</div>}
        </div>
      )}
    </li>
  );
}
