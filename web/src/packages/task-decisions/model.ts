export type DecisionApprovalStatus = "pending" | "allowed" | "denied" | "expired";
export type ApprovalFetchState = "idle" | "loading" | "ready" | "error";
export type ConfirmKind = "accept" | "cancel";

export interface DecisionApproval {
  id: string;
  task_id: string;
  task_title?: string;
  tool: string;
  input: string;
  reason?: string;
  status: DecisionApprovalStatus;
  decided_by?: string;
  created_at?: string;
  expires_at?: string;
}

export interface NoteCheckItem {
  criterion: string;
  met: boolean;
  evidence?: string;
}

export interface DecisionNoteInput {
  id: string;
  task_id: string;
  title: string;
  agent: string;
  agent_title?: string;
  node?: string;
  state: "running" | "review" | "needs_user" | "closed";
  outcome?: "accepted" | "cancelled";
  round: number;
  reason?: string;
  done_when: string[];
  checks: NoteCheckItem[];
  task_status: string;
  pending_approvals: number;
}

export interface ApprovalAssessment {
  missingInput: boolean;
  pathOnly: boolean;
  truncated: boolean;
  incomplete: boolean;
  warnings: string[];
  consequence: string;
  /** True when the list card must not expose a direct "allow" button and should guide to detail review. */
  blockInlineAllow: boolean;
  blockReason?: string;
}

export interface NoteDecisionSummary {
  hasApprovalWait: boolean;
  hasUserWait: boolean;
  isDualBlocked: boolean;
  checksMet: number;
  checksTotal: number;
  checksLabel: string;
  hasUnmetCriteria: boolean;
  isFailed: boolean;
  reasonLabel: string;
  reasonText: string;
  consequenceHint: string;
}

const PATH_ONLY_TOOL = /^(Edit|Write|MultiEdit|NotebookEdit|edit)$/i;
const SHELL_TOOL = /^(Bash|shell|exec)$/i;

export function firstLine(text?: string, max = 120): string {
  const line = (text ?? "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find(Boolean) ?? "";
  if (!line) return "";
  return line.length > max ? line.slice(0, max - 1) + "…" : line;
}

export function firstErrorLine(error?: string, max = 120): string {
  const raw = firstLine(error, max + 40);
  if (!raw) return "";
  // Strip local absolute home paths if present to keep failure snippets compact and clean.
  const cleaned = raw.replace(/\/Users\/[^/\s]+/g, "~").replace(/\/home\/[^/\s]+/g, "~");
  return cleaned.length > max ? cleaned.slice(0, max - 1) + "…" : cleaned;
}

export function isTruncatedInput(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) return false;
  // Backend node.go clips JSON payloads above 2000 bytes with trailing "…".
  if (trimmed.endsWith("…") && trimmed.length >= 1800) return true;
  if (/<truncated \d+ bytes>/i.test(trimmed)) return true;
  return false;
}

export function assessApproval(approval: Pick<DecisionApproval, "tool" | "input">, totalPending = 1): ApprovalAssessment {
  const tool = approval.tool || "未知工具";
  const input = (approval.input ?? "").trim();
  const missingInput = input.length === 0;
  const pathOnly = !missingInput && PATH_ONLY_TOOL.test(tool);
  const truncated = !missingInput && isTruncatedInput(input);
  const incomplete = missingInput || pathOnly || truncated;

  const warnings: string[] = [];
  if (missingInput) warnings.push("未提供具体参数，无法直接核对实际执行内容。");
  if (pathOnly) warnings.push("后端仅上报目标文件路径，不含修改内容（diff）；详情页同样无法补充 diff。");
  if (truncated) warnings.push("请求参数超过上报上限已被截断，完整内容未在此展示。");
  if (totalPending > 1) warnings.push(`当前任务共有 ${totalPending} 项待审批，请进入完整过程逐条按编号核对。`);

  let consequence: string;
  if (SHELL_TOOL.test(tool)) {
    consequence = "允许后，Agent 将执行上述命令；拒绝后不会执行，任务将收到拒绝结果。";
  } else if (PATH_ONLY_TOOL.test(tool)) {
    consequence = `允许后，Agent 将使用 ${tool} 修改目标文件；拒绝后不会写入。`;
  } else {
    consequence = `允许后，Agent 将使用 ${tool} 执行本次请求；拒绝后不会执行。`;
  }

  const blockInlineAllow = incomplete || totalPending > 1;
  let blockReason: string | undefined;
  if (totalPending > 1) {
    blockReason = `存在 ${totalPending} 项待审批，为防误批请进入完整过程逐条核对。`;
  } else if (missingInput) {
    blockReason = "缺少参数详情，列表禁止直接允许，请先进入完整过程核对上下文。";
  } else if (pathOnly) {
    blockReason = "缺少文件修改内容（diff），列表禁止直接允许，请先核对完整过程与前序说明。";
  } else if (truncated) {
    blockReason = "参数已被截断，列表禁止直接允许，请先进入完整过程核对上下文。";
  }

  return {
    missingInput,
    pathOnly,
    truncated,
    incomplete,
    warnings,
    consequence,
    blockInlineAllow,
    blockReason,
  };
}

export function checkForCriterion(note: Pick<DecisionNoteInput, "done_when" | "checks">, criterion: string, index: number): NoteCheckItem | undefined {
  return note.checks.find((x) => x.criterion === criterion)
    ?? (note.checks.length === note.done_when.length ? note.checks[index] : undefined);
}

export function countCriteria(note: Pick<DecisionNoteInput, "done_when" | "checks">): { met: number; total: number } {
  const total = note.done_when.length;
  let met = 0;
  for (let i = 0; i < total; i++) {
    const ck = checkForCriterion(note, note.done_when[i], i);
    if (ck?.met) met++;
  }
  return { met, total };
}

export function summarizeNoteWait(
  note: DecisionNoteInput,
  pendingApprovals: DecisionApproval[],
  fetchState: ApprovalFetchState,
): NoteDecisionSummary {
  const hasApprovalWait = note.pending_approvals > 0;
  const hasUserWait = note.state === "needs_user";
  const isDualBlocked = hasApprovalWait && hasUserWait;
  const { met: checksMet, total: checksTotal } = countCriteria(note);
  const checksLabel = checksTotal > 0 ? `验收 ${checksMet}/${checksTotal}` : "";
  const hasUnmetCriteria = checksTotal > 0 && checksMet < checksTotal;
  const isFailed = note.task_status === "failed";

  let reasonLabel = "待处理";
  let reasonText = "";
  let consequenceHint = "";

  if (hasApprovalWait && !hasUserWait) {
    reasonLabel = note.pending_approvals > 1 ? `${note.pending_approvals} 项待审批` : "待审批";
    if (fetchState === "loading") {
      reasonText = `正在读取 ${note.pending_approvals} 项待审批命令与范围…`;
      consequenceHint = "读取完成后再决定，当前不可提交";
    } else if (fetchState === "error") {
      reasonText = "待审批详情加载失败，暂不可直接允许或拒绝";
      consequenceHint = "展开重试或进入完整过程核对";
    } else if (pendingApprovals.length > 0) {
      const first = pendingApprovals[0];
      const cmd = firstLine(first.input, 96);
      const more = pendingApprovals.length > 1 ? `（共 ${pendingApprovals.length} 项待审批）` : "";
      reasonText = cmd ? `${first.tool}：${cmd}${more}` : `${first.tool} 等你批准（未提供参数）${more}`;
      const assessed = assessApproval(first, pendingApprovals.length);
      consequenceHint = assessed.blockInlineAllow
        ? "信息不完整或多条待批，展开核对后需进完整过程确认"
        : "展开查看完整命令与后果后再允许或拒绝";
    } else {
      reasonText = `有 ${note.pending_approvals} 个操作等待批准（当前审批列表未命中）`;
      consequenceHint = "展开重新核对或进入完整过程确认最新状态";
    }
  } else if (hasUserWait) {
    reasonLabel = isFailed ? "执行失败 · 待你决定" : "待你确认";
    reasonText = firstLine(note.reason, 140) || "需要你决定继续、验收或取消";
    if (isDualBlocked) {
      reasonText = `${reasonText}（另含 ${note.pending_approvals} 项待审批）`;
    }
    consequenceHint = "展开查看原因与后果，可补充说明继续或确认结束";
  }

  return {
    hasApprovalWait,
    hasUserWait,
    isDualBlocked,
    checksMet,
    checksTotal,
    checksLabel,
    hasUnmetCriteria,
    isFailed,
    reasonLabel,
    reasonText,
    consequenceHint,
  };
}

export function resumeConsequence(note: Pick<DecisionNoteInput, "agent" | "agent_title" | "node">): string {
  const who = [note.agent_title || note.agent, note.node].filter(Boolean).join(" · ");
  return `将向当前原任务（${who || "当前 Agent"}）发送补充说明并继续；不会自动切换运行时、模型或放开沙箱网络权限。`;
}

export function noteConfirmCopy(
  kind: ConfirmKind,
  note: Pick<DecisionNoteInput, "title" | "done_when" | "checks" | "task_status">,
): { title: string; body: string; warning?: string; confirmLabel: string; tone: "danger" | "warn" } {
  const { met, total } = countCriteria(note);
  const failed = note.task_status === "failed";
  const unmet = total > 0 && met < total;

  if (kind === "accept") {
    const warnings: string[] = [];
    if (failed) warnings.push("底层任务当前为失败状态");
    if (unmet) warnings.push(`验收标准仅达标 ${met}/${total}`);
    return {
      title: `确认验收通过「${note.title}」？`,
      body: "确认后将关闭此便签并通知小刺「用户已亲自验收通过，不用再管」。此操作不可撤销。",
      warning: warnings.length ? `注意：${warnings.join("，")}。仍要人工判定通过吗？` : undefined,
      confirmLabel: "确认验收通过",
      tone: warnings.length ? "danger" : "warn",
    };
  }
  return {
    title: `确认取消任务「${note.title}」？`,
    body: "确认后将关闭此便签、不再继续执行并通知小刺已取消。Agent 已产生的文件改动不会自动回滚。",
    confirmLabel: "确认取消任务",
    tone: "danger",
  };
}

/**
 * Computes which waiting item should receive focus when the currently expanded/focused
 * item disappears during a background refresh. Returns null when no sibling remains
 * (caller must move focus to a persistent container/heading, never document.body).
 */
export function nextFocusTarget(removedId: string, prevIds: string[], nextIds: string[]): string | null {
  if (nextIds.length === 0) return null;
  if (nextIds.includes(removedId)) return removedId;
  const oldIndex = prevIds.indexOf(removedId);
  if (oldIndex < 0) return nextIds[0];
  for (let i = oldIndex + 1; i < prevIds.length; i++) {
    if (nextIds.includes(prevIds[i])) return prevIds[i];
  }
  for (let i = oldIndex - 1; i >= 0; i--) {
    if (nextIds.includes(prevIds[i])) return prevIds[i];
  }
  return nextIds[0];
}
