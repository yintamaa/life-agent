export interface TriageCheck {
  criterion: string;
  met: boolean;
  evidence?: string;
}

export type TriageApprovalStatus = "pending" | "allowed" | "denied" | "expired";

export interface TriageApproval {
  id: string;
  tool: string;
  input: string;
  reason?: string;
  status: TriageApprovalStatus;
  decided_by?: string;
  expires_at?: string;
}

export interface ApprovalFeed {
  status: "idle" | "loading" | "ready" | "error";
  items: TriageApproval[];
  error?: string;
}

export interface TriageTask {
  id: string;
  taskId?: string;
  title: string;
  agentLabel: string;
  node?: string;
  timeLabel: string;
  round?: number;
  taskStatus?: string;
  state: "needs_user" | "running" | "review" | "closed";
  pendingApprovals: number;
  reason?: string;
  activity?: string;
  doneWhen: string[];
  checks: TriageCheck[];
}

export type EndAction = "accept" | "cancel";

export interface DecideOutcome {
  status: TriageApprovalStatus;
  decidedBy?: string;
  conflict?: "already" | "expired";
}

export interface CriteriaItem {
  criterion: string;
  status: "met" | "unmet" | "pending";
  evidence?: string;
}

export interface CriteriaSummary {
  total: number;
  met: number;
  unmet: number;
  items: CriteriaItem[];
}

export interface BlockingReason {
  kind: "approval" | "decision";
  label: string;
  detail: string;
}

export function summarizeCriteria(doneWhen: string[], checks: TriageCheck[]): CriteriaSummary {
  const items: CriteriaItem[] = doneWhen.map((criterion, index) => {
    const matched = checks.find((item) => item.criterion === criterion)
      ?? (checks.length === doneWhen.length ? checks[index] : undefined);
    if (!matched) return { criterion, status: "pending" };
    return {
      criterion,
      status: matched.met ? "met" : "unmet",
      evidence: matched.evidence?.trim() || undefined,
    };
  });
  const met = items.filter((item) => item.status === "met").length;
  return { total: items.length, met, unmet: items.length - met, items };
}

export function blockingReasons(task: Pick<TriageTask, "state" | "pendingApprovals" | "reason" | "activity">): BlockingReason[] {
  const reasons: BlockingReason[] = [];
  if (task.pendingApprovals > 0) {
    const activity = task.activity?.trim();
    const preview = activity
      ? activity.replace(/^等你批准[：:]\s*/, "")
      : "";
    const detail = preview
      ? (task.pendingApprovals > 1 ? `共 ${task.pendingApprovals} 项待批 · ${preview}` : preview)
      : `有 ${task.pendingApprovals} 个操作等你批准`;
    reasons.push({ kind: "approval", label: "待审批", detail });
  }
  if (task.state === "needs_user") {
    reasons.push({
      kind: "decision",
      label: "待你决定",
      detail: task.reason?.trim() || "需要你决定下一步",
    });
  }
  return reasons;
}

export function approvalComplexity(
  approvals: TriageApproval[],
  pendingCount: number,
): { complex: boolean; reason?: string } {
  const active = approvals.filter((item) => item.status === "pending");
  if (pendingCount > 1 || active.length > 1) {
    return { complex: true, reason: `当前有 ${Math.max(pendingCount, active.length)} 项待审批，建议在完整过程中对照上下文逐项核对。` };
  }
  if (active.some((item) => !item.input.trim())) {
    return { complex: true, reason: "该审批未提供具体参数，请先打开完整过程核对上下文后再决定。" };
  }
  if (active.some((item) => item.input.length > 220 || item.input.split("\n").length > 5)) {
    return { complex: true, reason: "待审批命令较长，可在完整过程中结合前序步骤核对。" };
  }
  return { complex: false };
}

export function resolveApprovalState(
  approval: Pick<TriageApproval, "status" | "expires_at"> | undefined,
  feedStatus: "loading" | "ok" | "error",
  now: number,
): "loading" | "unknown" | TriageApprovalStatus {
  if (!approval) {
    return feedStatus === "loading" ? "loading" : "unknown";
  }
  if (approval.status === "pending" && approval.expires_at) {
    const expires = Date.parse(approval.expires_at);
    if (!Number.isNaN(expires) && expires <= now) return "expired";
  }
  return approval.status;
}

export function formatCountdown(iso: string | undefined, now: number): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso) - now;
  if (Number.isNaN(ms) || ms <= 0) return null;
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

export function approvalOutcomeText(allow: boolean, outcome: DecideOutcome): string {
  const statusText = outcome.status === "allowed"
    ? "已允许"
    : outcome.status === "denied"
      ? "已拒绝"
      : outcome.status === "expired"
        ? "已过期（自动拒绝）"
        : "待审批";
  if (outcome.conflict === "already") {
    return `已在其他设备处理：${statusText}${outcome.decidedBy ? `（${outcome.decidedBy}）` : ""}`;
  }
  if (outcome.conflict === "expired") {
    return "Agent 已不再等待（已过期并自动拒绝）";
  }
  return allow ? "已允许本次操作" : "已拒绝本次操作";
}

export function canSubmitResume(input: {
  text: string;
  pendingApprovals: number;
  busy: boolean;
  detailOpen: boolean;
}): { allowed: boolean; reason?: string } {
  if (input.detailOpen) return { allowed: false, reason: "已在过程面板打开，请关闭面板后再在此操作" };
  if (input.pendingApprovals > 0) return { allowed: false, reason: "请先处理上方待审批操作，再决定是否继续任务" };
  if (input.busy) return { allowed: false, reason: "正在提交指示…" };
  if (!input.text.trim()) return { allowed: false, reason: "请写明下一步要求后再继续（不会发送空白指令）" };
  return { allowed: true };
}

export function endConsequence(
  task: Pick<TriageTask, "title" | "taskStatus">,
  action: EndAction,
  criteria: CriteriaSummary,
): { heading: string; body: string; confirmLabel: string; cancelLabel: string; danger: boolean } {
  if (action === "accept") {
    const failedHint = task.taskStatus === "failed" ? "且当前任务状态为失败" : "";
    const unmetHint = criteria.total > 0 && criteria.unmet > 0
      ? `注意：当前仍有 ${criteria.unmet}/${criteria.total} 项完成标准未达标${failedHint ? `，${failedHint}` : ""}。`
      : failedHint ? "注意：当前任务状态为失败。" : "";
    return {
      heading: "确认直接验收通过？",
      body: `${unmetHint}确认后将永久关闭便签「${task.title}」并通知小刺已验收通过，无法撤销。`,
      confirmLabel: "确认验收通过",
      cancelLabel: "返回不操作",
      danger: criteria.unmet > 0 || task.taskStatus === "failed",
    };
  }
  return {
    heading: "确认终止并取消这条便签？",
    body: `确认后将永久取消便签「${task.title}」并通知小刺停止跟进，无法撤销。`,
    confirmLabel: "确认终止便签",
    cancelLabel: "返回不操作",
    danger: true,
  };
}

export function nextEscapeLayer(state: {
  confirming: EndAction | null;
  endOpen: boolean;
  expanded: boolean;
}): "confirm" | "end" | "panel" | "none" {
  if (state.confirming) return "confirm";
  if (state.endOpen) return "end";
  if (state.expanded) return "panel";
  return "none";
}

export function noteDetailActionConsequence(
  action: "cancel" | "close",
  isNote: boolean,
  title: string,
): { heading: string; body: string; confirmLabel: string; cancelLabel: string } {
  if (action === "close") {
    if (isNote) {
      return {
        heading: "结束任务并标记为验收通过？",
        body: `结束「${title}」会将对应便签直接标记为「验收通过」（即使当前未达标或执行失败），无法撤销。建议先回到「任务进度」核对完成标准。`,
        confirmLabel: "确认结束并验收",
        cancelLabel: "先不结束",
      };
    }
    return {
      heading: "关闭这个任务？",
      body: `关闭「${title}」后状态将变为「已关闭」，无法继续追问，但仍可查阅记录。`,
      confirmLabel: "确认关闭任务",
      cancelLabel: "先不关闭",
    };
  }
  return {
    heading: "停止当前运行中的任务？",
    body: isNote
      ? `将中止「${title}」当前回合，对应便签会转为「待你处理」。`
      : `将中止「${title}」当前回合，之后仍可在输入框继续追问。`,
    confirmLabel: "确认停止运行",
    cancelLabel: "继续运行",
  };
}
