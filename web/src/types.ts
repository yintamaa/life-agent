export type Platform = "extension" | "feishu" | "wechat" | "qq" | "discord" | "telegram" | "wecom" | "dingtalk" | "slack" | "imessage" | "mail" | "sms" | "notification";
export type SourceState = "ok" | "syncing" | "connecting" | "error" | "disabled";
export type View = "needs" | "fyi" | "noise" | "all" | "unread" | "mention" | "p2p" | "group" | "alert";

export interface Source {
  id: string;
  platform: Platform;
  name: string;
  state: SourceState;
  last_sync_at: string | null;
  can_send?: boolean;
  manual_send?: boolean;
  can_login?: boolean;
  can_start?: boolean;
  send_blocked?: string;
  counts?: Counts;
  error: string;
}

export type Counts = Record<View, number> & { memory_pending?: number; dev_pending?: number; workflow_waiting?: number; tasks_active?: number; tasks_automatic?: number; approvals?: number; notes_needs?: number; notes_open?: number; assistant_questions?: number };

export interface Conversation {
  id: string;
  source: string;
  platform: Platform;
  kind: "p2p" | "group" | "mail";
  title: string;
  avatar: string;
  last_message_at: string;
  last_preview: string;
  last_sender: string;
  unread: number;
  mentions: number;
  needs_attention: boolean;
  tier?: "action" | "fyi" | "noise";
  triage_mode?: string;
  triage_reason?: string;
  is_alert: boolean;
  can_send: boolean;
}

export type MessageType =
  | "text" | "image" | "sticker" | "file" | "card" | "voice" | "video" | "link" | "system" | "mail" | "other";

export interface Message {
  image_count?: number;
  id: string;
  conversation_id: string;
  sender_id: string;
  sender_name: string;
  is_self: boolean;
  type: MessageType;
  text: string;
  subject: string;
  sent_at: string;
  mentions_me: boolean;
}

export interface SearchHit extends Message {
  conversation_title: string;
  platform: Platform;
}

// ---------- agent orchestration ----------

export type RuntimeName = "claude-code" | "codex" | "agy" | "t3" | "traecli";
export type TaskStatus = "queued" | "running" | "waiting_approval" | "idle" | "failed" | "cancelled" | "done";

export interface NodeInfo {
  name: string;
  runtimes: Array<import("./packages/runtime-picker/choices").Runtime & { name: RuntimeName; version: string }>;
  tools?: import("./packages/runtime-picker/choices").Tool[];
  workspaces: Array<{ name: string; path: string; worktree: boolean; project_root?: string }>;
}

export interface NodeStatus {
  project_access?: import("./packages/workspace-picker/choices").ProjectAccess;
  project_tools?: boolean;
  workspace_access?: import("./packages/workspace-picker/choices").Access;
  workspace_restart?: boolean;
  pending_workspaces?: import("./packages/workspace-picker/choices").Project[];
  name: string;
  local?: boolean;
  online: boolean;
  last_seen: string;
  info?: NodeInfo;
}

/** Named agent preset from config.yaml (where / which CLI / standing instructions). */
export interface AgentPreset {
  name: string;
  title: string;
  node: string;
  workspace: string;
  runtime: RuntimeName;
  model?: string;
  instructions?: string;
  available: boolean;
  can_review?: boolean;
  reason?: string;
}

export interface Task {
  children?: Pick<Task, "id" | "title" | "status" | "node" | "workspace" | "runtime" | "session_id" | "updated_at" | "pending_approvals">[];
  controls?: {
    ticket?: string;
    queue: boolean;
    pending?: { id: string; text: string; effort?: string; error?: string };
  };
  automatic?: boolean;
  id: string;
  title: string;
  /** preset name, "" = custom */
  agent?: string;
  instruction: string;
  status: TaskStatus;
  node: string;
  workspace: string;
  runtime: RuntimeName;
  model: string;
  effort?: string;
  conversation_id: string;
  session_id: string;
  workdir: string;
  result: string;
  error: string;
  cost_usd: number;
  created_at: string;
  updated_at: string;
  pending_approvals: number;
  /** team lead this subtask belongs to */
  parent_id?: string;
  team?: TeamState;
  /** what the agent is doing right now ("改 work.go"); empty between steps */
  activity?: string;
  activity_at?: string;
  /** when the current / last turn started */
  turn_at?: string;
}

export type TeamPhase = "planning" | "plan_ready" | "running" | "summarizing" | "summary_pending" | "done" | "stopped";

export interface PlanItem { agent: string; title: string; instruction: string }

import type { AssistantGoal } from "./packages/goal";
import type { TeamRole } from "./packages/roles";
export type { AssistantGoal, GoalMode } from "./packages/goal";

export interface TeamState {
  selection?: ModelChoice;
  goal?: AssistantGoal;
  questions?: Record<string, string>;
  parked?: { runtime: string; choice: ModelChoice };
  sessions?: Record<string, {runtime: string; choice: ModelChoice}>;
  name?: string;
  members?: string[];
  /** main = 小刺 (main session); note = a task running one of its notes */
  role: "lead" | "sub" | "main" | "note";
  generation?: number;
  turns?: number;
  retired?: boolean;
  phase?: TeamPhase;
  round?: number;
  max_rounds?: number;
  auto_start?: boolean;
  plan_id?: string;
  plan?: { summary?: string; subtasks: PlanItem[]; errors?: string[] };
}

export type TaskEventType =
  | "user" | "session" | "state" | "text" | "thinking" | "tool" | "tool_result" | "usage"
  | "approval" | "approval_decided" | "log" | "error" | "result" | "team_round" | "team_results"
  | "supervision" | "assistant_actions" | "memory_context";

export interface TaskEventPayload {
  memory?: import("./packages/memory").Receipt;
  memory_changed?: boolean;
  included?: import("./packages/memory").Reference[];
  usage?: import("./packages/usage").Tokens;
  cost_reported?: boolean;
  goal?: AssistantGoal;
  mode?: string;
  runtime?: string;
  text?: string;
  tool?: string;
  input?: string;
  session_id?: string;
  /** pairs a tool call with its result (parallel calls) */
  call_id?: string;
  cost_usd?: number;
  is_error?: boolean;
  // approval
  id?: string;
  task_id?: string;
  reason?: string;
  expires_at?: string;
  // approval_decided
  status?: "allowed" | "denied";
  by?: string;
  model?: string;
  effort?: string;
  // user (小刺 inbox): sent while 小刺 was busy
  queued?: boolean;
  // supervision
  lines?: string[];
  // assistant_actions
  applied?: string[];
  errors?: string[];
  /** note ids an action block dispatched */
  notes?: string[];
  // team_round / team_results
  round?: number;
  summary?: string;
  subtasks?: PlanItem[];
}

export interface TaskEvent {
  seq: number;
  type: TaskEventType;
  payload: TaskEventPayload;
  at: string;
}

export type ApprovalStatus = "pending" | "allowed" | "denied" | "expired";

export interface Approval {
  id: string;
  task_id: string;
  task_title?: string;
  tool: string;
  input: string;
  reason: string;
  status: ApprovalStatus;
  decided_by: string;
  created_at: string;
  expires_at: string;
}

export interface CreateTaskReq {
  team_target?: import("./packages/team-dispatch").RosterTarget;
  effort?: string;
  personal_id?: string;
  team_id?: string;
  resident_id?: string;
  outside_id?: string;
  resume_original?: boolean;
  title?: string;
  instruction: string;
  conversation_id?: string;
  context_messages?: number;
  /** preset name; when set the server fills node/workspace/runtime/model */
  agent?: string;
  node?: string;
  workspace?: string;
  workspace_target?: {path: string; worktree: boolean};
  runtime?: RuntimeName;
  model?: string;
  /** agent team: `agent` (optional) is the lead that splits the work across presets */
  team?: boolean;
  auto_start?: boolean;
}


// ---------- 小刺 (main session) ----------

export type NoteState = "running" | "review" | "needs_user" | "closed";

export interface NoteCheck { criterion: string; met: boolean; evidence?: string }

/** One work item 小刺 handed to an agent, reviewed against done_when. */
export interface Note {
  role_id?: string;
  review_of?: string;
  id: string;
  main_id: string;
  task_id: string;
  title: string;
  instruction: string;
  done_when: string[];
  agent: string;
  agent_title: string;
  state: NoteState;
  outcome?: "accepted" | "cancelled";
  round: number;
  reason?: string;
  checks: NoteCheck[];
  created_at: string;
  updated_at: string;
  closed_at?: string;
  task_status: TaskStatus | "";
  pending_approvals: number;
  node: string;
  activity?: string;
  activity_at?: string;
  turn_at?: string;
}

export type ModelChoice = { model: string; effort: string };

export interface AssistantState {
  personal_preferences?: number;
  tool_target?: import("./packages/runtime-picker/choices").ToolTarget;
  preview?: string;
  can_start_topic?: boolean;
  review_issue?: string;
  roles?: TeamRole[];
  ticket?: string;
  approvals?: Approval[];
  runtime?: string;
  runtimes?: string[];
  choice?: ModelChoice;
  main: Task | null;
  busy: boolean;
  queued: number;
  suggest_handoff: boolean;
  agent: string;
  agent_ready: boolean;
  agent_reason?: string;
  notes: Note[];
}

/** Sessions the user started in another tool. Only the node can offer a live control channel. */
export type OutsideState = "working" | "needs" | "idle" | "stopped";
export interface NativeSkill { id: string; name: string; scope: string }
export interface NativeView {
  settings_revision?: number;
  reasoning?: { model: string; thread: string; levels: string[] | null; turn_switching?: boolean; applied_turn?: string; applied_effort?: string };
  failure?: string;
  revision: number;
  turn?: string;
  item?: string;
  text?: string;
  tool?: string;
  queued?: number;
  skills?: NativeSkill[];
}
export interface OutsideChild {
  id: string;
  parent_id: string;
  title: string;
  state: OutsideState;
  updated_at: string;
  last_text?: string;
}

export interface OutsideSession {
  subagents?: OutsideChild[];
  project_root?: string;
  resume_original?: boolean;
  control_reason?: "disabled" | "unpaired" | "workspace" | "occupied";
  control?: {
    channel: "peer" | "app-server" | "agy-acp" | "agy-terminal";
    features?: string[];
    turn_id?: string;
    owner_input?: boolean;
    reconnect?: string;
    lease?: string;
    pending?: { id: string; title: string; detail: string; questions?: { id: string; question: string; multi?: boolean; options?: string[] }[] }[];
  };
  /** "claude:<session>" / "codex:<thread>", unique per node */
  id: string;
  node: string;
  runtime: RuntimeName;
  session_id: string;
  pid?: number;
  title: string;
  cwd: string;
  /** 终端 / VS Code / 桌面 App / 后台 */
  where: string;
  state: OutsideState;
  activity?: string;
  tool?: string;
  tool_input?: string;
  last_text?: string;
  started_at: string;
  turn_at?: string;
  updated_at: string;
}

// Hub-managed Agent sessions, rosters and sequential workflows.
export type TemplateKind = "resident" | "team" | "workflow";
export interface MessageRuleSpec {
  include_bots: boolean;
  conversation_id: string;
  template_id: string;
  keyword: string;
  mention_only: boolean;
  cooldown_minutes: number;
}
export interface MessageRule extends MessageRuleSpec {
  paused: boolean;
  triggered: number;
  cooled: number;
  overflow: number;
  last_triggered_at?: string;
  id: string;
  title: string;
  source: string;
}
export interface Condition {
  from: number;
  op: "contains" | "not_contains" | "equals" | "not_equals";
  value: string;
}
export interface Branch { agent: string; instruction: string }
export interface BranchResult {
  task_id?: string;
  previous?: string[];
  done?: boolean;
  output?: string;
  error?: string;
  truncated?: boolean;
}
export interface Step {
  when?: Condition;
  parallel?: Branch[];
  team_id?: string;
  agent: string;
  instruction: string;
  confirm?: boolean;
}
export interface TemplateSpec {
  assistant_role?: "worker" | "reviewer" | "";
  notes?: string;
  single_conversation?: boolean;
  cost_limit_usd?: number;
  draft_reply?: boolean;
  kind: TemplateKind;
  name: string;
  agent?: string;
  members?: string[];
  steps?: Step[];
  prompt?: string;
  interval_minutes?: number;
}
export interface Template extends TemplateSpec {
  usage?: { results: number; priced: number; cost_usd: number; bound_title?: string; closed?: boolean };
  bound_conversation_id?: string;
  last_scheduled_id?: string;
  skipped_ticks?: number;
  id: string;
  task_id?: string;
  paused?: boolean;
  next_at?: string;
  last_error?: string;
}
export interface WorkflowRun {
  pack?: import("./packages/workflow-packs").PackRun;
  delivery?: {
    profile: string; project: string; item: string; repo?: string; target?: string; branch: string;
    base?: string; head?: string; tested?: string; mr?: number; url?: string; pending?: string; history?: string[];
  };
  scheduled_at?: string;
  team_phase?: TeamPhase;
  trigger?: { owner?: boolean; is_bot?: boolean; rule_id: string; message_id: string; source: string; title: string; sender: string; text: string; sent_at: string };
  draft_reply?: boolean;
  reply?: string;
  id: string;
  template_id: string;
  name: string;
  instruction: string;
  conversation_id?: string;
  steps: (Step & { fields?: Record<string, string>; skipped?: string; truncated?: boolean; branches?: BranchResult[]; roster?: Template; task_id?: string; previous?: string[]; output?: string })[];
  state: "running" | "waiting" | "failed" | "done" | "cancelled" | "draft" | "sending" | "sent" | "uncertain";
  current: number;
  error?: string;
  revision: number;
  created_at: string;
  updated_at: string;
}
