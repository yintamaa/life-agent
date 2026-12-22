export interface ApprovalInput {
  id: string;
  taskId: string;
  taskTitle: string;
  tool: string;
  input: string;
  reason?: string;
  createdAt: string;
  meta?: string;
}

export interface NoteNeedInput {
  id: string;
  taskId: string;
  title: string;
  reason: string;
  updatedAt: string;
  meta?: string;
}

export interface FailedTaskInput {
  id: string;
  title: string;
  error: string;
  updatedAt: string;
  meta?: string;
}

export interface PlanTaskInput {
  id: string;
  title: string;
  updatedAt: string;
  meta?: string;
}

export interface ExternalNeedInput {
  id: string;
  title: string;
  where: string;
  activity: string;
  updatedAt: string;
  meta?: string;
  hasPendingQuestion: boolean;
  autoConnect: boolean;
}

export interface ApprovalInspection {
  incomplete: boolean;
  pathOnly: boolean;
  empty: boolean;
  truncated: boolean;
  expandable: boolean;
  caution: string;
}

const PATH_ONLY_TOOL = /^(Edit|Write|MultiEdit|NotebookEdit)$/i;

export function inspectApproval(tool: string, input: string): ApprovalInspection {
  const trimmed = input.trim();
  const pathOnly = PATH_ONLY_TOOL.test(tool.trim());
  const empty = !trimmed;
  const truncated = !empty && (trimmed.endsWith("…") || trimmed.length >= 2000);
  const expandable = !empty && (trimmed.length > 160 || trimmed.split("\n").length > 3);
  const incomplete = pathOnly || empty || truncated;
  const caution = empty
    ? "未提供具体参数，请先看上下文核对再决定。"
    : pathOnly
      ? "仅显示目标文件路径，未包含具体修改内容，建议先看上下文核对变更。"
      : truncated
        ? "参数已截断，关键尾部未完整展示，请先看上下文核对。"
        : "";
  return { incomplete, pathOnly, empty, truncated, expandable, caution };
}

export function firstErrorLine(error?: string): string {
  if (!error) return "";
  for (const raw of error.split(/\r?\n/)) {
    const line = raw.trim();
    if (line) return line.length > 140 ? line.slice(0, 140) + "…" : line;
  }
  return "";
}

export type DecisionItem =
  | { kind: "approval"; key: string; approval: ApprovalInput; inspection: ApprovalInspection }
  | { kind: "external"; key: string; external: ExternalNeedInput; actionHint: string }
  | {
      kind: "note";
      key: string;
      note: NoteNeedInput;
      linkedFailure?: { taskId: string; title: string; errorLine: string };
    }
  | { kind: "plan"; key: string; plan: PlanTaskInput }
  | { kind: "failed"; key: string; failed: FailedTaskInput; errorLine: string };

export interface DecisionQueueInput {
  approvals: ApprovalInput[];
  externals: ExternalNeedInput[];
  notes: NoteNeedInput[];
  plans: PlanTaskInput[];
  failed: FailedTaskInput[];
}

export function externalActionHint(item: Pick<ExternalNeedInput, "where" | "hasPendingQuestion" | "autoConnect">): string {
  const where = item.where || "原窗口";
  if (item.hasPendingQuestion) return "会话内待确认/回答 · 点此打开处理";
  if (item.autoConnect) return `需在 ${where} 或会话内确认 · 打开将尝试连接原会话`;
  return `需回到 ${where} 确认 · 此处仅看记录`;
}

/**
 * Build a unified, de-duplicated decision queue.
 * Rules:
 * - Every approval keeps its own identity (multiple approvals on the same task are never collapsed).
 * - External sessions waiting for user input are surfaced with explicit location/connection hints and never routed to hub approvals.
 * - A `needs_user` note merges with a failed task ONLY when `note.taskId` is non-empty and matches `failed.id`.
 * - Notes with empty `taskId` and unmatched failed tasks remain standalone.
 */
export function buildDecisionQueue(input: DecisionQueueInput): DecisionItem[] {
  const items: DecisionItem[] = [];
  const failedById = new Map<string, FailedTaskInput>();
  for (const f of input.failed) {
    if (f.id) failedById.set(f.id, f);
  }
  const mergedFailedIds = new Set<string>();

  for (const approval of input.approvals) {
    items.push({
      kind: "approval",
      key: `approval:${approval.id}`,
      approval,
      inspection: inspectApproval(approval.tool, approval.input),
    });
  }

  for (const external of input.externals) {
    items.push({
      kind: "external",
      key: `external:${external.id}`,
      external,
      actionHint: externalActionHint(external),
    });
  }

  for (const note of input.notes) {
    const matched = note.taskId ? failedById.get(note.taskId) : undefined;
    if (matched) mergedFailedIds.add(matched.id);
    items.push({
      kind: "note",
      key: `note:${note.id}`,
      note,
      linkedFailure: matched
        ? { taskId: matched.id, title: matched.title, errorLine: firstErrorLine(matched.error) }
        : undefined,
    });
  }

  for (const plan of input.plans) {
    items.push({
      kind: "plan",
      key: `plan:${plan.id}`,
      plan,
    });
  }

  for (const failed of input.failed) {
    if (mergedFailedIds.has(failed.id)) continue;
    items.push({
      kind: "failed",
      key: `failed:${failed.id}`,
      failed,
      errorLine: firstErrorLine(failed.error),
    });
  }

  return items;
}

export type HomeSection = "decisions" | "running" | "messages";

export interface HomeReturnState {
  section: HomeSection;
  showIdle: boolean;
  scrollTop: number;
  focusId: string | null;
  knownIds: string[];
  pendingRestore: boolean;
}

const returnStore = new Map<string, HomeReturnState>();

export function saveHomeReturn(scope: string, state: Omit<HomeReturnState, "pendingRestore">, pendingRestore = true) {
  returnStore.set(scope, { ...state, pendingRestore });
}

export function readHomeReturn(scope: string): HomeReturnState | undefined {
  return returnStore.get(scope);
}

export function markHomeRestored(scope: string) {
  const existing = returnStore.get(scope);
  if (existing) returnStore.set(scope, { ...existing, pendingRestore: false });
}

export function clearHomeReturn(scope: string) {
  returnStore.delete(scope);
}

/**
 * Find the safest focus target when returning to Today:
 * 1) The exact trigger item if still present.
 * 2) The next surviving item after its former position, or the previous surviving item.
 * 3) Null if the list is now empty (host falls back to section tab/heading).
 */
export function resolveReturnTarget(focusId: string | null, previousIds: string[], currentIds: string[]): string | null {
  if (!focusId || !currentIds.length) return null;
  const currentSet = new Set(currentIds);
  if (currentSet.has(focusId)) return focusId;
  const oldIndex = previousIds.indexOf(focusId);
  if (oldIndex < 0) return currentIds[0] ?? null;
  for (let i = oldIndex + 1; i < previousIds.length; i++) {
    if (currentSet.has(previousIds[i])) return previousIds[i];
  }
  for (let i = oldIndex - 1; i >= 0; i--) {
    if (currentSet.has(previousIds[i])) return previousIds[i];
  }
  return currentIds[0] ?? null;
}
