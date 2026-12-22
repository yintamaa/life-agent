export type FeedState = "loading" | "ok" | "off" | "error";

export interface DeskApproval {
  id: string;
  task_id: string;
  task_title?: string;
  tool: string;
  input: string;
  reason: string;
  status: string;
  created_at: string;
}

export interface DeskNote {
  id: string;
  task_id: string;
  title: string;
  state: string;
  reason?: string;
  agent?: string;
  agent_title?: string;
  node?: string;
  updated_at: string;
}

export interface DeskTask {
  id: string;
  title: string;
  status: string;
  automatic?: boolean;
  agent?: string;
  node?: string;
  workspace?: string;
  runtime?: string;
  workdir?: string;
  error?: string;
  updated_at: string;
  parent_id?: string;
  team?: {
    role?: string;
    phase?: string;
    plan?: { subtasks?: unknown[] };
  };
}

export interface DeskOutsidePending {
  id: string;
  title: string;
  detail?: string;
  questions?: Array<{ id: string; question: string }>;
}

export interface DeskOutside {
  id: string;
  node: string;
  runtime: string;
  title: string;
  cwd: string;
  project_root?: string;
  where: string;
  state: string;
  activity?: string;
  updated_at: string;
  control?: {
    channel?: string;
    features?: string[];
    pending?: DeskOutsidePending[];
  };
}

export interface DeskRunningEntry {
  id: string;
  title: string;
  state: string;
  automatic?: boolean;
  hidden?: boolean;
}

export type OutsidePermissionKind = "question" | "confirm" | "external";

export interface OutsidePermissionHint {
  kind: OutsidePermissionKind;
  hint: string;
  actionLabel: string;
  promptSummary?: string;
}

export interface ApprovalDecision {
  kind: "approval";
  id: string;
  anchorId: string;
  approval: DeskApproval;
  taskId: string;
  taskTitle: string;
  contextMeta: string;
}

export interface NoteDecision {
  kind: "note";
  id: string;
  anchorId: string;
  note: DeskNote;
  contextMeta: string;
  linkedFailedTask?: {
    id: string;
    title: string;
    contextMeta: string;
    errorCategory: string;
  };
}

export interface OutsideDecision {
  kind: "outside";
  id: string;
  anchorId: string;
  outsideKey: string;
  outside: DeskOutside;
  title: string;
  contextMeta: string;
  permission: OutsidePermissionHint;
}

export interface PlanDecision {
  kind: "plan";
  id: string;
  anchorId: string;
  task: DeskTask;
  contextMeta: string;
  subtaskCount: number;
}

export interface FailedDecision {
  kind: "failed";
  id: string;
  anchorId: string;
  task: DeskTask;
  contextMeta: string;
  errorCategory: string;
}

export type TodayDecision =
  | ApprovalDecision
  | NoteDecision
  | OutsideDecision
  | PlanDecision
  | FailedDecision;

export interface SummaryPendingItem {
  kind: "summary_pending";
  id: string;
  anchorId: string;
  task: DeskTask;
  contextMeta: string;
  statusLabel: string;
}

export interface TodayQueue {
  decisions: TodayDecision[];
  summaryPending: SummaryPendingItem[];
  runningEntries: DeskRunningEntry[];
  decisionCount: number;
  runningCount: number;
  internalApprovalCount: number;
}

const RUNTIME_NAMES: Record<string, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  agy: "Antigravity",
};

const dirTail = (p?: string) => (p || "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "";

const spaced = (w: string) => (/^[\x00-\x7f]+$/.test(w) ? ` ${w} ` : w);

const runtimeLabel = (r?: string) => (r ? RUNTIME_NAMES[r] || r : "");

const joinMeta = (...parts: Array<string | undefined>) =>
  [...new Set(parts.map((s) => (s || "").trim()).filter(Boolean))].join(" · ");

/**
 * Allowlist-only failure classifier for Home page cards.
 * Never returns raw error strings (avoids leaking local paths, tokens, or headers).
 */
export function classifyTaskError(raw?: string): string {
  const s = (raw || "").toLowerCase();
  if (!s.trim()) return "执行异常，打开任务查看完整日志";
  if (/(sandbox|network|enotfound|econnrefused|econnreset|could not resolve|fetch failed|dns|offline|socket|connect)/.test(s)) {
    return "网络或沙箱受限，打开任务查看日志";
  }
  if (/(timeout|timed out|deadline exceeded|etimedout)/.test(s)) {
    return "执行超时，打开任务查看日志";
  }
  if (/(unauthorized|forbidden|permission denied|eacces|401|403|invalid api key|auth|token|credential)/.test(s)) {
    return "权限或凭据受限，打开任务查看日志";
  }
  if (/(rate limit|too many requests|429|quota|overloaded)/.test(s)) {
    return "模型限流或额度受限，打开任务查看日志";
  }
  if (/(cancel|abort|sigterm|sigkill|killed|interrupt)/.test(s)) {
    return "任务已中断，打开任务查看日志";
  }
  if (/(exit status|exit code|non-zero|command failed|failed with)/.test(s)) {
    return "命令执行失败，打开任务查看日志";
  }
  return "执行异常，打开任务查看完整日志";
}

/**
 * Honest permission classification for external sessions waiting on user.
 * Never assumes `stream` implies approval; inspects `control.pending` directly.
 */
export function classifyOutsideNeeds(o: Pick<DeskOutside, "where" | "control">): OutsidePermissionHint {
  const first = o.control?.pending?.[0];
  if (first?.questions && first.questions.length > 0) {
    return {
      kind: "question",
      hint: "原生会话有待回答的问题，打开会话后回复",
      actionLabel: "去会话回答",
      promptSummary: first.title || first.questions[0]?.question,
    };
  }
  if (first) {
    return {
      kind: "confirm",
      hint: "原生会话有待确认操作，请在会话页核对后决定",
      actionLabel: "去会话核对",
      promptSummary: first.title || first.detail,
    };
  }
  const where = o.where?.trim();
  return {
    kind: "external",
    hint: where ? `需回到${spaced(where)}确认，此处仅查看进展` : "需回到原窗口确认，此处仅查看进展",
    actionLabel: "查看进展",
  };
}

const makeOutsideKey = (o: Pick<DeskOutside, "node" | "id">) =>
  `x:${encodeURIComponent(o.node)}:${o.id}`;

export function buildTodayQueue(input: {
  approvals: DeskApproval[];
  notes: DeskNote[];
  tasks: DeskTask[];
  outside: DeskOutside[] | null;
  manualEntries?: DeskRunningEntry[];
  hiddenIds?: ReadonlySet<string>;
}): TodayQueue {
  const { approvals, notes, tasks, outside, manualEntries = [], hiddenIds } = input;
  const taskById = new Map(tasks.map((t) => [t.id, t]));
  const decisions: TodayDecision[] = [];

  // 1. Internal pending approvals (each approval counted & shown separately).
  for (const a of approvals) {
    if (a.status !== "pending") continue;
    const task = taskById.get(a.task_id);
    const project = dirTail(task?.workspace || task?.workdir);
    const contextMeta = joinMeta(project, runtimeLabel(task?.runtime), task?.node);
    decisions.push({
      kind: "approval",
      id: `approval:${a.id}`,
      anchorId: `approval:${a.id}`,
      approval: a,
      taskId: a.task_id,
      taskTitle: a.task_title || task?.title || "",
      contextMeta,
    });
  }

  // 2. 小刺 needs_user notes, deduplicated with currently linked failed task when valid.
  const mergedFailedTaskIds = new Set<string>();
  for (const n of notes) {
    if (n.state !== "needs_user") continue;
    const linked = n.task_id ? taskById.get(n.task_id) : undefined;
    let linkedFailedTask: NoteDecision["linkedFailedTask"];
    if (linked && linked.status === "failed") {
      mergedFailedTaskIds.add(linked.id);
      linkedFailedTask = {
        id: linked.id,
        title: linked.title,
        contextMeta: joinMeta(dirTail(linked.workspace || linked.workdir), runtimeLabel(linked.runtime), linked.node),
        errorCategory: classifyTaskError(linked.error),
      };
    }
    const contextMeta = joinMeta(
      n.agent_title || n.agent,
      dirTail(linked?.workspace || linked?.workdir),
      runtimeLabel(linked?.runtime),
      n.node || linked?.node,
    );
    decisions.push({
      kind: "note",
      id: `note:${n.id}`,
      anchorId: `note:${n.id}`,
      note: n,
      contextMeta,
      linkedFailedTask,
    });
  }

  // 3. External sessions waiting on user (read-only / session-page handling, never internal approval API).
  for (const o of outside ?? []) {
    if (o.state !== "needs") continue;
    const key = makeOutsideKey(o);
    if (hiddenIds?.has(key)) continue;
    const project = dirTail(o.project_root || o.cwd);
    const contextMeta = joinMeta(project, runtimeLabel(o.runtime), o.where, o.node);
    decisions.push({
      kind: "outside",
      id: `outside:${key}`,
      anchorId: `outside:${key}`,
      outsideKey: key,
      outside: o,
      title: o.title || dirTail(o.cwd) || o.id,
      contextMeta,
      permission: classifyOutsideNeeds(o),
    });
  }

  // 4. Team lead plans awaiting explicit human approval (plan_ready).
  // Note: summary_pending auto-retries in backend (team.go:453-456), so it goes to running, not decisions.
  const summaryPending: SummaryPendingItem[] = [];
  const summaryIds = new Set<string>();
  for (const t of tasks) {
    if (t.team?.role !== "lead" || t.status === "failed") continue;
    if (t.team.phase === "plan_ready") {
      decisions.push({
        kind: "plan",
        id: `plan:${t.id}`,
        anchorId: `plan:${t.id}`,
        task: t,
        contextMeta: joinMeta(dirTail(t.workspace || t.workdir), runtimeLabel(t.runtime), t.node),
        subtaskCount: t.team.plan?.subtasks?.length ?? 0,
      });
    } else if (t.team.phase === "summary_pending") {
      summaryIds.add(t.id);
      summaryPending.push({
        kind: "summary_pending",
        id: `summary:${t.id}`,
        anchorId: `summary:${t.id}`,
        task: t,
        contextMeta: joinMeta(dirTail(t.workspace || t.workdir), runtimeLabel(t.runtime), t.node),
        statusLabel: "等待汇总，可手动重试",
      });
    }
  }

  // 5. Unlinked failed tasks (not merged into an active needs_user note).
  for (const t of tasks) {
    if (t.status !== "failed") continue;
    if (t.team?.role === "main") continue;
    if (mergedFailedTaskIds.has(t.id)) continue;
    decisions.push({
      kind: "failed",
      id: `failed:${t.id}`,
      anchorId: `failed:${t.id}`,
      task: t,
      contextMeta: joinMeta(dirTail(t.workspace || t.workdir), runtimeLabel(t.runtime), t.node),
      errorCategory: classifyTaskError(t.error),
    });
  }

  // Running entries for the "进行中" tab: working / queued manual entries, excluding needs & summaryPending.
  const runningEntries = manualEntries.filter(
    (e) => !e.automatic && !e.hidden && (e.state === "working" || e.state === "queued") && !summaryIds.has(e.id),
  );

  return {
    decisions,
    summaryPending,
    runningEntries,
    decisionCount: decisions.length,
    runningCount: summaryPending.length + runningEntries.length,
    internalApprovalCount: decisions.filter((d) => d.kind === "approval").length,
  };
}
