// Pure decision-queue, allowlisted error classification, and multi-source feed
// status logic for the workbench Today view. Host-agnostic: no API or router imports.

export type FeedState = "loading" | "ok" | "off" | "error";

export interface DecisionApprovalInput {
  id: string;
  task_id: string;
  task_title?: string;
  tool: string;
  input: string;
  reason?: string;
  status: string;
  created_at: string;
}

export interface DecisionNoteInput {
  id: string;
  task_id: string;
  title: string;
  agent: string;
  agent_title?: string;
  state: string;
  reason?: string;
  node?: string;
  updated_at: string;
}

export interface DecisionTaskInput {
  id: string;
  title: string;
  status: string;
  node: string;
  workspace: string;
  runtime: string;
  error?: string;
  updated_at: string;
  team?: { role?: string; phase?: string };
}

export interface DecisionOutsideInput {
  id: string;
  node: string;
  runtime: string;
  title: string;
  cwd: string;
  project_root?: string;
  where: string;
  state: string;
  updated_at: string;
  control?: {
    pending?: { id: string; title: string; detail?: string }[];
  };
}

export interface CommandInputInfo {
  empty: boolean;
  serverTruncated: boolean;
  long: boolean;
  preview: string;
  full: string;
  expandLabel: string;
  collapseLabel: string;
  truncationNote: string;
}

export interface DecisionApprovalItem {
  kind: "approval";
  key: string;
  id: string;
  taskId: string;
  tool: string;
  title: string;
  project: string;
  node: string;
  runtimeLabel: string;
  inputInfo: CommandInputInfo;
  createdAt: string;
}

export interface DecisionNoteItem {
  kind: "note";
  key: string;
  id: string;
  taskId: string;
  title: string;
  taskTitle?: string;
  reason: string;
  agentLabel: string;
  project: string;
  node: string;
  runtimeLabel: string;
  linkedFailure?: { taskId: string; title: string; category: string };
  updatedAt: string;
}

export interface DecisionPlanItem {
  kind: "plan";
  key: string;
  id: string;
  taskId: string;
  title: string;
  project: string;
  node: string;
  runtimeLabel: string;
  updatedAt: string;
}

export interface DecisionFailedItem {
  kind: "failed";
  key: string;
  id: string;
  taskId: string;
  title: string;
  project: string;
  node: string;
  runtimeLabel: string;
  category: string;
  updatedAt: string;
}

export interface DecisionOutsideItem {
  kind: "outside";
  key: string;
  id: string;
  outsideKey: string;
  title: string;
  project: string;
  node: string;
  runtimeLabel: string;
  where: string;
  canHandleInDetail: boolean;
  pendingTitle?: string;
  updatedAt: string;
}

export type DecisionItem =
  | DecisionApprovalItem
  | DecisionNoteItem
  | DecisionPlanItem
  | DecisionFailedItem
  | DecisionOutsideItem;

/** Allowlisted failure classification: never returns raw paths, tokens, or error lines. */
export function classifyFailure(error?: string): string {
  const text = (error ?? "").toLowerCase();
  if (!text.trim()) return "任务失败，打开过程查看详情";
  if (/sandbox|network|resolve host|enotfound|econnrefused|econnreset|dns|unreachable/.test(text)) {
    return "沙箱或网络受限";
  }
  if (/timeout|timed out|deadline exceeded|context canceled/.test(text)) {
    return "执行超时或已中止";
  }
  if (/permission|eacces|eperm|unauthorized|forbidden|401|403/.test(text)) {
    return "权限不足或认证失效";
  }
  if (/rate limit|429|quota|too many requests/.test(text)) {
    return "模型限流或配额不足";
  }
  if (/offline|node.*not.*connected|disconnected/.test(text)) {
    return "执行节点离线";
  }
  if (/exit status|exit code|non-zero|command failed/.test(text)) {
    return "命令执行异常退出";
  }
  return "任务执行异常，打开过程查看详情";
}

/** Honest command input inspection: never claims "完整命令" when already server-truncated. */
export function describeCommandInput(input?: string): CommandInputInfo {
  const full = (input ?? "").trim();
  if (!full) {
    return {
      empty: true,
      serverTruncated: false,
      long: false,
      preview: "",
      full: "",
      expandLabel: "",
      collapseLabel: "",
      truncationNote: "未提供具体参数，请先核对上下文。",
    };
  }
  const serverTruncated = full.endsWith("…") || full.endsWith("...");
  const lines = full.split("\n");
  const long = full.length > 160 || lines.length > 3;
  const preview = long
    ? (lines.length > 3 ? lines.slice(0, 3).join("\n") : full.slice(0, 160)).trimEnd() + "…"
    : full;
  return {
    empty: false,
    serverTruncated,
    long,
    preview,
    full,
    expandLabel: serverTruncated ? "展开已下发片段" : "展开命令",
    collapseLabel: serverTruncated ? "收起片段" : "收起命令",
    truncationNote: serverTruncated ? "参数已由服务端截断，完整内容请看上下文。" : "",
  };
}

function lastSegment(p?: string): string {
  if (!p) return "";
  const clean = p.replace(/[\\/]+$/, "");
  const seg = clean.split(/[\\/]/).pop();
  return seg || clean;
}

export function encodeOutsideKey(node: string, id: string): string {
  return `x:${encodeURIComponent(node)}:${id}`;
}

export function waitingSummaryTasks<T extends DecisionTaskInput>(tasks: T[]): T[] {
  return tasks.filter(
    (t) => t.team?.role === "lead" && t.team.phase === "summary_pending" && t.status !== "failed",
  );
}

/**
 * Build a deduplicated, honest decision queue:
 * - Each pending Hub approval stays independent by approval.id.
 * - Each needs_user note stays keyed by note.id; if its non-empty task_id matches a failed task,
 *   the failure is attached to the note (preserving both titles and both entry points) instead of double-counting.
 * - Team plan_ready leads require user confirmation; summary_pending does NOT (auto-recovers in backend).
 * - Standalone failed tasks use allowlisted failure categories only.
 * - External sessions with state==="needs" are included with strict permission isolation (no Hub allow/deny).
 */
export function buildDecisionQueue(input: {
  approvals: DecisionApprovalInput[];
  notes: DecisionNoteInput[];
  tasks: DecisionTaskInput[];
  outside: DecisionOutsideInput[];
  runtimeLabels?: Record<string, string>;
}): DecisionItem[] {
  const labels = input.runtimeLabels ?? {};
  const labelOf = (r?: string) => (r ? labels[r] ?? r : "");
  const taskById = new Map(input.tasks.map((t) => [t.id, t]));
  const items: DecisionItem[] = [];

  for (const a of input.approvals) {
    if (a.status !== "pending") continue;
    const task = taskById.get(a.task_id);
    items.push({
      kind: "approval",
      key: `approval:${a.id}`,
      id: a.id,
      taskId: a.task_id,
      tool: a.tool,
      title: task?.title || a.task_title || "",
      project: task?.workspace || "",
      node: task?.node || "",
      runtimeLabel: labelOf(task?.runtime),
      inputInfo: describeCommandInput(a.input),
      createdAt: a.created_at,
    });
  }

  for (const o of input.outside) {
    if (o.state !== "needs") continue;
    const outKey = encodeOutsideKey(o.node, o.id);
    const pending = o.control?.pending;
    items.push({
      kind: "outside",
      key: `outside:${outKey}`,
      id: outKey,
      outsideKey: outKey,
      title: o.title || lastSegment(o.cwd) || "外部会话",
      project: lastSegment(o.project_root || o.cwd),
      node: o.node,
      runtimeLabel: labelOf(o.runtime),
      where: o.where || "原窗口",
      canHandleInDetail: Boolean(pending && pending.length > 0),
      pendingTitle: pending?.[0]?.title,
      updatedAt: o.updated_at,
    });
  }

  const absorbedFailed = new Set<string>();
  for (const n of input.notes) {
    if (n.state !== "needs_user") continue;
    const linked = n.task_id ? taskById.get(n.task_id) : undefined;
    const failedLink = linked && linked.status === "failed" ? linked : undefined;
    if (failedLink) absorbedFailed.add(failedLink.id);
    const distinctTaskTitle =
      linked?.title && linked.title.trim() !== n.title.trim() ? linked.title : undefined;
    items.push({
      kind: "note",
      key: `note:${n.id}`,
      id: n.id,
      taskId: n.task_id,
      title: n.title,
      taskTitle: distinctTaskTitle,
      reason: n.reason || "",
      agentLabel: n.agent_title || n.agent || "",
      project: linked?.workspace || "",
      node: linked?.node || n.node || "",
      runtimeLabel: labelOf(linked?.runtime),
      linkedFailure: failedLink
        ? { taskId: failedLink.id, title: failedLink.title, category: classifyFailure(failedLink.error) }
        : undefined,
      updatedAt: n.updated_at,
    });
  }

  for (const t of input.tasks) {
    if (t.team?.role === "lead" && t.team.phase === "plan_ready" && t.status !== "failed") {
      items.push({
        kind: "plan",
        key: `plan:${t.id}`,
        id: t.id,
        taskId: t.id,
        title: t.title,
        project: t.workspace,
        node: t.node,
        runtimeLabel: labelOf(t.runtime),
        updatedAt: t.updated_at,
      });
    }
  }

  for (const t of input.tasks) {
    if (t.status === "failed" && !absorbedFailed.has(t.id)) {
      items.push({
        kind: "failed",
        key: `failed:${t.id}`,
        id: t.id,
        taskId: t.id,
        title: t.title,
        project: t.workspace,
        node: t.node,
        runtimeLabel: labelOf(t.runtime),
        category: classifyFailure(t.error),
        updatedAt: t.updated_at,
      });
    }
  }

  return items;
}

export interface TodayFeeds {
  approvals: FeedState;
  tasks: FeedState;
  assistant: FeedState;
  outside: FeedState;
  needs: FeedState;
}

export interface TodayFeedSummary {
  agentOff: boolean;
  workLoading: boolean;
  workErrors: string[];
  needsLoading: boolean;
  needsError: boolean;
  canShowEmptyDecisions: boolean;
}

export function summarizeTodayFeeds(feeds: TodayFeeds): TodayFeedSummary {
  const agentOff = feeds.approvals === "off" || feeds.tasks === "off";
  const workErrors: string[] = [];
  if (feeds.approvals === "error") workErrors.push("审批");
  if (feeds.tasks === "error") workErrors.push("任务");
  if (feeds.assistant === "error") workErrors.push("小刺便签");
  if (feeds.outside === "error") workErrors.push("本机外部会话");

  const activeFeeds: FeedState[] = agentOff
    ? [feeds.assistant, feeds.outside]
    : [feeds.approvals, feeds.tasks, feeds.assistant, feeds.outside];
  const workLoading = activeFeeds.some((s) => s === "loading");
  return {
    agentOff,
    workLoading,
    workErrors,
    needsLoading: feeds.needs === "loading",
    needsError: feeds.needs === "error",
    canShowEmptyDecisions: !workLoading && workErrors.length === 0,
  };
}
