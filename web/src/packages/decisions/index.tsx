import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Check, ChevronRight, RefreshCw, ShieldAlert, ShieldCheck, ShieldX, X } from "lucide-react";
import "./decisions.css";

export interface ApprovalRecord {
  id: string;
  task_id?: string;
  task_title?: string;
  tool: string;
  input: string;
  reason?: string;
  status: "pending" | "allowed" | "denied" | "expired";
  decided_by?: string;
  created_at?: string;
  expires_at?: string;
}

export interface DecisionOutcome {
  approval?: ApprovalRecord;
  conflict?: "already" | "expired";
}

export interface ApprovalSummary {
  summary: string;
  consequence: string;
  needsContext: boolean;
  warnings: string[];
}

const PATH_ONLY_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit", "edit"]);

/** Summarize an approval's visible scope, consequence and any missing context cues. */
export function describeApproval({ tool, input = "", scope, pendingCount = 1 }: {
  tool: string;
  input?: string;
  scope?: string;
  pendingCount?: number;
}): ApprovalSummary {
  const trimmed = input.trim();
  const firstLine = trimmed.split(/\r?\n/)[0] ?? "";
  const pathOnly = PATH_ONLY_TOOLS.has(tool);
  const emptyInput = !trimmed;
  const truncated = trimmed.length >= 2000 || trimmed.endsWith("…");
  const multiple = pendingCount > 1;
  const warnings: string[] = [];

  if (pathOnly) warnings.push("仅显示文件路径，未展示实际改动内容，请先查看完整过程核对上下文。");
  if (emptyInput) warnings.push("未提供具体参数，请先查看完整过程核对后再决定。");
  else if (truncated) warnings.push("参数内容可能已被截断（超过 2000 字节），请先查看完整过程核对完整指令。");
  if (multiple) warnings.push(`当前任务共有 ${pendingCount} 项待审批操作，请逐条核对后再决定。`);

  const target = scope ? ` ${scope} ` : "当前环境";
  const consequence = `允许后将在${target}使用 ${tool} 执行本次请求；拒绝后本次操作中止。`;
  const clipped = firstLine.length > 72 ? firstLine.slice(0, 72) + "…" : firstLine;
  const summary = emptyInput ? `${tool} · 缺少参数，需查看详情` : `${tool} · ${clipped}`;
  return { summary, consequence, needsContext: warnings.length > 0, warnings };
}

export interface CriteriaSummary {
  total: number;
  met: number;
  unmet: number;
  unverified: number;
  label: string;
}

export function summarizeCriteria(
  doneWhen: string[],
  checks: Array<{ criterion: string; met: boolean; evidence?: string }>,
): CriteriaSummary {
  const total = doneWhen.length;
  if (!total) return { total: 0, met: 0, unmet: 0, unverified: 0, label: "无验收条目" };
  let met = 0;
  let unmet = 0;
  for (let i = 0; i < total; i++) {
    const criterion = doneWhen[i];
    const matched = checks.find(item => item.criterion === criterion) ?? (checks.length === total ? checks[i] : undefined);
    if (!matched) continue;
    if (matched.met) met++;
    else unmet++;
  }
  const unverified = total - met - unmet;
  const label = met === total
    ? `${met}/${total} 项已达标`
    : unmet > 0
      ? `${unmet}/${total} 项未达标`
      : `${met}/${total} 项未核验`;
  return { total, met, unmet, unverified, label };
}

export function InlineConfirm({
  title,
  consequence,
  confirmLabel,
  cancelLabel = "取消返回",
  tone = "warn",
  busy = false,
  error,
  onConfirm,
  onCancel,
}: {
  title: string;
  consequence: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: "warn" | "danger";
  busy?: boolean;
  error?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancelRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div
      className={`dec-confirm is-${tone}`}
      role="group"
      aria-label={title}
      data-decision-confirm="true"
      onKeyDown={event => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing && !busy) {
          event.preventDefault();
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <div className="dec-confirm-head">
        <AlertTriangle size={15} aria-hidden />
        <strong>{title}</strong>
      </div>
      <p className="dec-confirm-body">{consequence}</p>
      {error && <div className="dec-error" role="alert">{error}</div>}
      <div className="dec-confirm-actions">
        <button
          ref={cancelRef}
          type="button"
          className="btn btn-ghost"
          disabled={busy}
          onClick={onCancel}
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          className={`btn ${tone === "danger" ? "dec-btn-danger" : "btn-primary"}`}
          disabled={busy}
          onClick={onConfirm}
        >
          {busy ? "处理中…" : confirmLabel}
        </button>
      </div>
    </div>
  );
}

export function ApprovalDecision({
  approval,
  fallback,
  scope,
  pendingCount = 1,
  loadState = "ok",
  loadError,
  remaining,
  expired = false,
  heading,
  timeLabel,
  inspectLabel = "查看完整过程",
  requireConfirmForComplex = false,
  onDecide,
  onInspect,
  onRetryLoad,
}: {
  approval?: ApprovalRecord;
  fallback?: { id?: string; tool?: string; input?: string; reason?: string; expires_at?: string };
  scope?: string;
  pendingCount?: number;
  loadState?: "loading" | "ok" | "error" | "missing";
  loadError?: string;
  remaining?: string | null;
  expired?: boolean;
  heading?: ReactNode;
  timeLabel?: ReactNode;
  inspectLabel?: string;
  requireConfirmForComplex?: boolean;
  onDecide?: (id: string, allow: boolean) => Promise<DecisionOutcome>;
  onInspect?: () => void;
  onRetryLoad?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [noteIsError, setNoteIsError] = useState(false);
  const [local, setLocal] = useState<ApprovalRecord | null>(null);
  const [confirmAllow, setConfirmAllow] = useState(false);
  const allowRef = useRef<HTMLButtonElement>(null);

  const id = local?.id ?? approval?.id ?? fallback?.id ?? "";
  useEffect(() => {
    setLocal(null);
    setNote("");
    setNoteIsError(false);
    setConfirmAllow(false);
    setBusy(false);
  }, [id]);

  const record = local ?? approval;
  const tool = record?.tool ?? fallback?.tool ?? "操作";
  const input = record?.input ?? fallback?.input ?? "";
  const reason = record?.reason ?? fallback?.reason ?? "";
  const unknownStatus = !record && (loadState === "loading" || loadState === "error" || loadState === "missing");
  const rawStatus = record?.status ?? "pending";
  const shown = unknownStatus ? "unknown" : (expired && rawStatus === "pending" ? "expired" : rawStatus);
  const info = describeApproval({ tool, input, scope, pendingCount });

  const submit = async (allow: boolean) => {
    if (!id || !onDecide || busy || shown !== "pending") return;
    setBusy(true);
    setNote("");
    setNoteIsError(false);
    try {
      const outcome = await onDecide(id, allow);
      if (outcome.approval) setLocal(outcome.approval);
      setConfirmAllow(false);
      if (outcome.conflict === "already") {
        const verdict = outcome.approval?.status === "allowed" ? "允许" : outcome.approval?.status === "denied" ? "拒绝" : "已处理";
        setNote(`已在其他设备处理：${verdict}`);
      } else if (outcome.conflict === "expired") {
        setNote("Agent 已不再等待这条审批（超时自动拒绝）");
      } else if (!outcome.approval) {
        setNote(allow ? "已允许" : "已拒绝");
      }
    } catch (error) {
      setNoteIsError(true);
      setNote(`操作失败：${(error as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`dec-approval is-${shown}`}>
      <div className="dec-approval-head">
        {shown === "allowed" ? <ShieldCheck size={15} aria-hidden />
          : shown === "denied" ? <ShieldX size={15} aria-hidden />
          : <ShieldAlert size={15} aria-hidden />}
        <div className="dec-approval-title">
          {heading ?? (
            <>
              <strong>
                {shown === "pending" ? "等待审批"
                  : shown === "allowed" ? "已允许"
                  : shown === "denied" ? "已拒绝"
                  : shown === "expired" ? "已过期（自动拒绝）"
                  : loadState === "loading" ? "正在核对审批状态"
                  : "审批状态未知"}
              </strong>
              <span className="dec-approval-tool"> · {tool}</span>
            </>
          )}
        </div>
        {shown === "pending" && remaining && <span className="dec-countdown" title="超时后自动拒绝">{remaining}</span>}
        {record?.decided_by && shown !== "pending" && shown !== "unknown" && (
          <span className="dec-approval-by">{record.decided_by}</span>
        )}
        {timeLabel && <span className="dec-time">{timeLabel}</span>}
      </div>

      {shown === "unknown" && (
        <div className={loadState === "loading" ? "dec-status" : "dec-error"} role={loadState === "loading" ? "status" : "alert"}>
          {loadState === "loading"
            ? "正在确认最新审批状态，状态确认前暂停提交。"
            : loadState === "missing"
              ? "未查到对应的待审批记录（可能已被处理、超时或超出列表上限），已暂停提交。"
              : `未能读取审批状态${loadError ? `：${loadError}` : ""}。已暂停提交，请重试或查看完整过程。`}
        </div>
      )}

      {shown === "pending" && <p className="dec-consequence">{info.consequence}</p>}

      {shown === "pending" && info.needsContext && (
        <div className="dec-warning" role="note">
          <AlertTriangle size={14} aria-hidden />
          <div>{info.warnings.map((line, i) => <div key={i}>{line}</div>)}</div>
        </div>
      )}

      {input && <pre className="dec-code"><code>{input}</code></pre>}
      {reason && <div className="dec-reason">说明：{reason}</div>}

      {shown === "pending" && confirmAllow && (
        <InlineConfirm
          title={`确认直接允许 ${tool}？`}
          consequence={`${info.warnings.join(" ")} ${info.consequence}`}
          confirmLabel="确认允许"
          cancelLabel="取消返回"
          tone="warn"
          busy={busy}
          onConfirm={() => void submit(true)}
          onCancel={() => {
            setConfirmAllow(false);
            requestAnimationFrame(() => allowRef.current?.focus({ preventScroll: true }));
          }}
        />
      )}

      <div className="dec-actions">
        {shown === "pending" && !confirmAllow && (
          <>
            <button
              ref={allowRef}
              type="button"
              className={`btn ${requireConfirmForComplex && info.needsContext ? "btn-ghost" : "btn-allow"}`}
              disabled={busy || !id || !onDecide}
              onClick={() => {
                if (requireConfirmForComplex && info.needsContext) setConfirmAllow(true);
                else void submit(true);
              }}
            >
              <Check size={14} aria-hidden /> 允许
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy || !id || !onDecide}
              onClick={() => void submit(false)}
            >
              <X size={14} aria-hidden /> 拒绝
            </button>
          </>
        )}
        {shown === "unknown" && loadState !== "loading" && onRetryLoad && (
          <button type="button" className="btn btn-ghost" onClick={onRetryLoad}>
            <RefreshCw size={13} aria-hidden /> 重试加载
          </button>
        )}
        {onInspect && (
          <button
            type="button"
            className={`btn ${shown === "pending" && requireConfirmForComplex && info.needsContext ? "btn-primary" : "btn-quiet"} dec-inspect`}
            onClick={onInspect}
          >
            {inspectLabel} <ChevronRight size={13} aria-hidden />
          </button>
        )}
      </div>

      {note && (
        <div className={noteIsError ? "dec-error" : "dec-status"} role={noteIsError ? "alert" : "status"}>
          {note}
        </div>
      )}
    </div>
  );
}
