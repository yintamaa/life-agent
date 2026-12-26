import { tr } from "@life-agent/language/locale";
import { request, nativeEvents, pairedPhone } from "./packages/phone";
import type { Origin } from "./packages/origin";
import type { ItemRef } from "./packages/priority";
import type { DialoguePage, DialogueRequest } from "./packages/session-search";
import type { PackOption, PackPreview, PackRequest } from "./packages/workflow-packs";
import type { Quota, QuotaSource, QuotaTarget, UsageReport } from "./packages/usage";
import type {
  AgentPreset, Approval, AssistantState, ModelChoice, Conversation, Counts, CreateTaskReq, Message, NodeStatus, NativeView, OutsideSession, SearchHit, Source, Task,
  TaskEvent, View, Template, TemplateSpec, WorkflowRun, MessageRuleSpec, MessageRule,
} from "./types";

const enc = encodeURIComponent;

export async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await request(path, init);
  if (!r.ok) {
    let msg = `${r.status}`;
    let body: unknown;
    try { body = await r.json(); msg = (body as { error?: string }).error ?? msg; } catch { /* ignore */ }
    throw new ApiError(r.status, msg, body);
  }
  if (r.status === 204) return undefined as T;
  return r.json() as Promise<T>;
}

export class ApiError extends Error {
  constructor(public status: number, message: string, public body?: unknown) { super(message); }
}

export function stopFailure(reason: unknown) {
  if (reason instanceof ApiError) {
    if (reason.message && reason.message !== String(reason.status)) return reason;
    if (reason.status === 401) return new Error(tr("连接已失效，请重新连接工作台。"));
    if (reason.status === 403) return new Error(tr("当前连接无权停止本轮，请在执行电脑上核对授权。"));
  }
  return new Error(tr("未确认是否已停止。请先查看本轮状态，再决定是否重试。"));
}

const post = (path: string, body?: unknown, headers: Record<string, string> = {}, signal?: AbortSignal) =>
  req<void>(path, {
    method: "POST", signal,
    headers: body ? { "Content-Type": "application/json", ...headers } : headers,
    body: body ? JSON.stringify(body) : undefined,
  });

export const postJSON = <T>(path: string, body: unknown, headers: Record<string, string> = {}) =>
  req<T>(path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

/** A fresh idempotency key; reuse the same key only for automatic retries of one send. */
export const newOpKey = () =>
  (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);

export interface Connection extends Source {
  enabled: boolean;
  login?: string;
  account?: string;
  version?: string;
  capabilities?: string[];
  settings?: { name: string; title: string; options: string[]; value: string }[];
}
export type LoginPrompt = { issuer?: string; flow?: string; png?: string; expires_at?: number; url?: string; user_code?: string; interval?: number; done?: boolean };
export type Commands = { agent: string; prefix: string; default_agent: string; runtime: string };
const admin = { "X-Lifeagent-Admin": "1" };
const projectURL = "/api/nodes/projects";
const workspaceURL = "/api/nodes/workspaces";
export const folderActions: import("./packages/workspace-picker").FolderActions<NodeStatus> = {
  browse: (node, path, after, signal) => req(projectURL, { method: "POST", signal,
    headers: { "Content-Type": "application/json", ...admin }, body: JSON.stringify({ node, action: "browse", path, after }) }),
  register: async (node, change) => {
    const status = await postJSON<NodeStatus>(projectURL, { node, ...change }, admin);
    const project = status.info?.workspaces?.find(ws => ws.name === change.name && ws.worktree === change.worktree);
    if (!status.online || status.name !== node || !project ||
        (change.action === "bind" ? project.path !== change.path : !["/", "\\"].some(sep =>
          project.path === change.path + sep + change.name))) {
      throw Error(tr("操作未确认，请刷新列表后重试。"));
    }
    window.dispatchEvent(new CustomEvent("lifeagent:workspaces", { detail: status }));
    return { project, status };
  },
  pick: node => postJSON(workspaceURL, {node, action: "pick"}, admin),
  inspect: (node, path, worktree) => postJSON(workspaceURL, {node, action: "inspect", path, worktree}, admin),
  add: async (node, project, after_restart) => {
    const status = await postJSON<NodeStatus>(workspaceURL, {node, action: "add", ...project, after_restart}, admin);
    const returned = [...status.info?.workspaces ?? [], ...status.pending_workspaces ?? []];
    if (status.name !== node || !returned.some(ws => ws.name === project.name && ws.path === project.path && ws.worktree === project.worktree)) {
      throw Error(tr("操作未确认，请刷新列表后重试。"));
    }
    window.dispatchEvent(new CustomEvent("lifeagent:workspaces", { detail: status }));
    return status;
  },
};
const searchDialogue = async ({ query, before, node }: DialogueRequest, signal: AbortSignal) => {
  try {
    const path = node ? `/api/outside/${enc(node)}/search` : "/api/tasks/search";
    return await req<DialoguePage>(path, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query, before }), signal,
    });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 405)) {
      throw new Error(tr("当前服务不支持正文搜索，请更新工作台或返回会话列表按标题查找"));
    }
    throw error;
  }
};
export const api = {
  searchDialogue,
  usage: (signal: AbortSignal) => req<UsageReport>("/api/usage", { signal }),
  quota: {
    list: signal => req<QuotaTarget[]>("/api/usage/quota", { signal }),
    read: (node, runtime, signal) => req<Quota>(`/api/usage/quota?node=${enc(node)}&runtime=${enc(runtime)}`, { signal }),
  } satisfies QuotaSource,
  packs: () => req<PackOption[]>("/api/workflow-packs", { headers: admin }),
  previewPack: (request: PackRequest) => postJSON<PackPreview>("/api/workflow-packs/preview", request, admin),
  startPack: (request: PackRequest, key: string) => postJSON<WorkflowRun>("/api/workflow-packs/runs", request, { ...admin, "Idempotency-Key": key }),
  connections: () => req<Connection[]>("/api/connections", { headers: admin }),
  saveExtensionSettings: (id: string, values: Record<string, string>) => post(`/api/connections/${enc(id)}/settings`, values, admin),
  connectionAction: (id: string, action: string, flow?: string) =>
    postJSON<LoginPrompt | undefined>(`/api/connections/${enc(id)}/${action}`, { flow }, admin),
  commands: (id: string, agent?: string) => {
    const path = `/api/conversations/${enc(id)}/commands`;
    return agent === undefined ? req<Commands>(path, { headers: admin }) : postJSON<Commands>(path, { agent }, admin);
  },
  sources: (counts = false) => req<Source[]>(counts ? "/api/sources?counts=1" : "/api/sources"),
  counts: (signal?: AbortSignal) => req<Counts>("/api/counts", { signal }),
  conversation: (id: string) => req<Conversation>(`/api/conversations/${enc(id)}`),
  conversations: (view: View, sources: string[] = [], before?: Conversation) => {
    const q = new URLSearchParams({ view, limit: "50" });
    sources.forEach((s) => q.append("source", s));
    if (before) { q.set("before", before.last_message_at); q.set("before_id", before.id); }
    return req<Conversation[]>(`/api/conversations?${q}`);
  },
  messages: (id: string, before?: string) => req<Message[]>(`/api/conversations/${enc(id)}/messages?limit=50${before ? "&before_id=" + enc(before) : ""}`),
  /** seenAt = newest message the user had on screen; newer messages stay unread. */
  read: (id: string, seenAt?: string) =>
    post(`/api/conversations/${enc(id)}/read`, seenAt ? { seen_at: seenAt } : undefined),
  /** Rejects with ApiError 409 if messages arrived after seenAt (they won't be dismissed). */
  done: (id: string, seenAt?: string) =>
    post(`/api/conversations/${enc(id)}/done`, seenAt ? { seen_at: seenAt } : undefined),
  history: (id: string, before?: number) => postJSON<{ messages: Message[]; before: number }>(
    `/api/conversations/${enc(id)}/history`, { before }, admin),
  readReceipt: (id: string, message_id: string, fingerprint: string) =>
    postJSON<void>(`/api/conversations/${enc(id)}/read-receipt`, { message_id, fingerprint },
      { ...admin, "Idempotency-Key": newOpKey() }),
  react: (id: string, message_id: string, key: string, active: boolean, fingerprint: string) =>
    postJSON<void>(`/api/conversations/${enc(id)}/reaction`, { message_id, key, active, fingerprint },
      { ...admin, "Idempotency-Key": newOpKey() }),
  sendAttachment: (id: string, file: File, kind: "image" | "file", fingerprint: string, op: string) =>
    req<void>(`/api/conversations/${enc(id)}/attachment?kind=${kind}&name=${enc(file.name)}`, {
      method: "POST", body: file, headers: { ...admin, "X-Lifeagent-Fingerprint": fingerprint, "Idempotency-Key": op },
    }),
  prepareSend: (id: string) => postJSON<{fingerprint: string; can_reply: boolean; can_react: boolean; can_attach?: boolean; emoji_keys?: string[]}>(`/api/conversations/${enc(id)}/prepare-send`, {}, admin),
  send: (id: string, text: string, opKey: string, reply_to?: string, fingerprint?: string) =>
    fingerprint ? postJSON<{ message_id: string } | undefined>(`/api/conversations/${enc(id)}/send`, { text, reply_to, fingerprint, receipt: true },
      { "Idempotency-Key": opKey, ...admin }) :
      post(`/api/conversations/${enc(id)}/send`, { text, reply_to }, { "Idempotency-Key": opKey }),
  search: async (q: string, signal?: AbortSignal) => req<SearchHit[]>(`/api/search?q=${enc(q)}&limit=50`, { signal }),

  workflowInbox: () => req<Record<string, number>>("/api/workflow-inbox"),
  messageRules: () => req<MessageRule[]>("/api/message-rules"),
  addMessageRule: (spec: MessageRuleSpec) =>
    postJSON<MessageRule>("/api/message-rules", spec),
  pauseMessageRule: (id: string, paused: boolean) =>
    postJSON<MessageRule>(`/api/message-rules/${enc(id)}/pause`, { paused }),
  deleteMessageRule: (id: string) =>
    req<void>(`/api/message-rules/${enc(id)}`, { method: "DELETE" }),
  workflowReply: (r: WorkflowRun, text: string) =>
    postJSON<WorkflowRun>(`/api/workflow-runs/${enc(r.id)}/reply`, { revision: r.revision, text }),
  templates: () => req<Template[]>("/api/templates"),
  saveTemplate: (spec: TemplateSpec, id?: string) => req<Template>(id ? `/api/templates/${enc(id)}` : "/api/templates", {
      method: id ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(spec),
    }),
  deleteTemplate: (id: string) => req<void>(`/api/templates/${enc(id)}`, { method: "DELETE" }),
  resetResident: (id: string, task_id: string) => postJSON<Template>(`/api/templates/${enc(id)}/reset-session`, { task_id }),
  schedule: (id: string, paused: boolean) => postJSON<Template>(`/api/templates/${enc(id)}/schedule`, { paused }),
  workflowRuns: (conversation?: string | null, template?: string | null, include?: string | null) => {
    const params = new URLSearchParams();
    if (conversation) params.set("conversation_id", conversation);
    if (template) params.set("template_id", template);
    if (include) params.set("include", include);
    return req<WorkflowRun[]>("/api/workflow-runs" + (params.size ? "?" + params : ""));
  },
  startWorkflow: (id: string, instruction: string, key: string, conversation_id?: string) =>
    postJSON<WorkflowRun>(`/api/templates/${enc(id)}/runs`, { instruction, conversation_id }, { "Idempotency-Key": key }),
  workflowAction: (r: WorkflowRun, action: "confirm" | "retry" | "cancel" | "discard") =>
    postJSON<WorkflowRun>(`/api/workflow-runs/${enc(r.id)}/${action}`, { revision: r.revision }, r.pack ? admin : {}),

  // ---- agent orchestration ----
  nodes: () => req<NodeStatus[]>("/api/nodes"),
  changeTool: async (change: import("./packages/runtime-picker/choices").ToolChange | {node: string; action: "refresh"}) => {
    const info = await postJSON<import("./types").NodeInfo>("/api/nodes/tools", change, admin);
    window.dispatchEvent(new CustomEvent("lifeagent:tools", { detail: info }));
    return info;
  },
  agents: () => req<AgentPreset[]>("/api/agents"),
  tasks: (status: string, origin: Origin | "approvals", signal?: AbortSignal) =>
    req<Task[]>(`/api/tasks?status=${enc(status)}&limit=100&origin=${origin}&children=1`, { signal }),
  task: (id: string, signal?: AbortSignal) => req<Task>(`/api/tasks/${enc(id)}`, { signal }),
  /** Incremental: only events with seq > after. */
  taskEvents: (id: string, after: number, limit?: number, signal?: AbortSignal) =>
    req<TaskEvent[]>(`/api/tasks/${enc(id)}/events?after=${after}${limit ? "&limit=" + limit : ""}`, { signal }),
  /** opKey: keep the same key across automatic retries of one submit. */
  createTask: (body: CreateTaskReq, opKey: string) =>
    postJSON<Task>("/api/tasks", body, { "Idempotency-Key": opKey }),
  taskInput: (id: string, text: string, effort?: string) => post(`/api/tasks/${enc(id)}/input`, { text, effort }),
  taskAction: (id: string, action: { mode: "queue" | "steer" | "withdraw"; text?: string; effort?: string; ticket?: string; turn_at?: string }) =>
    post(`/api/tasks/${enc(id)}/action`, action),
  taskCancel: async (id: string) => {
    try { await post(`/api/tasks/${enc(id)}/cancel`); }
    catch (reason) { throw stopFailure(reason); }
  },
  taskClose: (id: string) => post(`/api/tasks/${enc(id)}/close`),
  children: (id: string, signal?: AbortSignal) => req<Task[]>(`/api/tasks/${enc(id)}/children`, { signal }),
  /** Dispatch the lead's pending plan. 409 when there is none (e.g. another device started it). */
  teamStart: (id: string, plan = "") => post(`/api/tasks/${enc(id)}/team/start?plan=${enc(plan)}`),
  teamSummarize: (id: string) => post(`/api/tasks/${enc(id)}/team/summarize`),
  outsideEffort: (node: string, id: string, lease: string, signal: AbortSignal) =>
    req<NativeView>(`/api/outside/${enc(node)}/${enc(id)}/native?effort=1`, { headers: { "X-Outside-Lease": lease }, signal }),
  outsideNative: (node: string, id: string, lease: string, skills = false, signal?: AbortSignal) =>
    req<NativeView>(`/api/outside/${enc(node)}/${enc(id)}/native${skills ? "?skills=1" : ""}`, { headers: { "X-Outside-Lease": lease }, signal }),
  outsideControl: (node: string, id: string, cmd: object, opKey: string, signal?: AbortSignal) =>
    post(`/api/outside/${enc(node)}/${enc(id)}/control`, cmd, { "Idempotency-Key": opKey, ...admin }, signal).then(() => notify("outside")),
  /** Sessions the user runs themselves on each node. */
  outside: (signal?: AbortSignal) => req<OutsideSession[]>("/api/outside", { signal }),
  /** Incremental like taskEvents; read live from the node. 404 once the session ended. */
  outsideEvents: (node: string, id: string, after: number, signal?: AbortSignal) =>
    req<TaskEvent[]>(`/api/outside/${enc(node)}/${enc(id)}/events?after=${after}`, { signal }),
  // ---- 小刺 (main session) ----
  assistant: (signal?: AbortSignal) => req<AssistantState>("/api/assistant", { signal }),
  /** Talk to 小刺; queued while it is busy. */
  ask: (text: string, choice?: ModelChoice, runtime?: string, switch_from?: string, options?: {main_id?: string; mode?: string; ticket?: string; question?: string; goal_mode?: string; goal_limit?: number; priority?: ItemRef}) => postJSON<Task>("/api/assistant/messages", { text, choice, runtime, switch_from, ...options }),
  controlGoal: (id: string, command: "pause" | "resume" | "end") => post(`/api/assistant/goals/${enc(id)}/${command}`, {}),
  handoff: () => postJSON<Task>("/api/assistant/handoff", {}),
  noteAction: (id: string, action: "accept" | "cancel" | "resume", text?: string) =>
    post(`/api/assistant/notes/${enc(id)}`, { action, text }),
  approvals: (pendingOnly: boolean, taskId?: string, signal?: AbortSignal) =>
    req<Approval[]>(`/api/approvals?pending=${pendingOnly ? 1 : 0}${taskId ? `&task_id=${enc(taskId)}` : ""}`, { signal }),
  /**
   * First decision across devices wins. Resolves with the effective approval;
   * `conflict` is "already" when another device decided first, "expired" when
   * the agent stopped waiting.
   */
  decide: async (id: string, allow: boolean): Promise<{ approval: Approval; conflict?: "already" | "expired" }> => {
    try {
      return { approval: await postJSON<Approval>(`/api/approvals/${enc(id)}`, { allow }) };
    } catch (e) {
      if (e instanceof ApiError && (e.status === 409 || e.status === 410)) {
        const a = (e.body as { approval?: Approval } | undefined)?.approval;
        if (a) return { approval: a, conflict: e.status === 409 ? "already" as const : "expired" as const };
      }
      throw e;
    }
  },
};

// ---- web push (requires a backend + service worker) ----
export const pushApi = {
  vapid: () => req<{ public_key: string }>("/api/push/vapid"),
  subscribe: (sub: PushSubscriptionJSON) => postJSON<void>("/api/push/subscribe", sub),
  unsubscribe: (endpoint: string) => postJSON<void>("/api/push/unsubscribe", { endpoint }),
  /** delivered = web_push + stream; stream counts Android apps on the long connection. */
  test: () => postJSON<{ delivered: number; web_push?: number; stream?: number }>("/api/push/test", {}),
};

/**
 * Subscribe to backend change events. Returns unsubscribe.
 * Each event carries the hub's change seq as its SSE id; on reconnect the
 * browser sends Last-Event-ID and the hub immediately reports anything missed.
 */
let es: EventSource | null = null;
type ChangeListener = (source?: string) => void;
const listeners = new Map<ChangeListener, (() => boolean) | undefined>();
let retry: ReturnType<typeof setTimeout> | undefined;
const notify = (source?: string) => listeners.forEach((background, listener) => {
  if (!document.hidden || background?.()) listener(source);
});

function connectEvents(recovering = false, delay = 3000) {
  const stream = new EventSource("/api/events");
  es = stream;
  stream.addEventListener("changed", event => {
    if (es !== stream) return;
    let source: unknown;
    try { source = JSON.parse(event.data)?.source; } catch { /* refresh all on a legacy event */ }
    notify(typeof source === "string" ? source : undefined);
    if (source === "reasoning") window.dispatchEvent(new Event("lifeagent:reasoning"));
  });
  stream.addEventListener("open", () => {
    if (es !== stream) return;
    clearTimeout(retry);
    retry = undefined;
    delay = 3000;
    // A newly constructed stream has no Last-Event-ID. Refresh all views
    // even when the last update was committed while we were offline.
    if (recovering) notify();
    recovering = false;
  });
  stream.addEventListener("error", () => {
    if (es !== stream || retry !== undefined) return;
    recovering = true;
    // Leave native reconnects alone. Some clients only enter CLOSED after
    // their error handler returns, so check the state after a short delay.
    retry = setTimeout(() => {
      retry = undefined;
      if (es === stream && stream.readyState === EventSource.CLOSED) {
        connectEvents(true, Math.min(60000, delay * 2));
      }
    }, delay);
  });
}

function closeEvents() {
  clearTimeout(retry);
  retry = undefined;
  es?.close();
  es = null;
}

// Keep one stream for background transcripts. Hidden tabs with no live
// readers still release their HTTP/1 slot. A frozen page may miss any event.
function syncVisibility() {
  if (document.hidden && !Array.from(listeners.values()).some(active => active?.())) {
    closeEvents();
    return;
  }
  if (!es && listeners.size) connectEvents();
  notify();
}

function restorePage(event: PageTransitionEvent) {
  if (event.persisted) syncVisibility();
}

// The native iOS bridge and reconnects send an unscoped change. Coalesce
// bursts there, and allow one trailing read if a node changes during a fetch.
export function watchNodes(read: () => Promise<void>) {
  let pending: ReturnType<typeof setTimeout> | undefined;
  let running = false, again = false, closed = false;
  async function refresh() {
    pending = undefined;
    if (running) { again = true; return; }
    running = true;
    try {
      do {
        again = false;
        await read();
      } while (again && !closed);
    } finally { running = false; }
  }
  const stop = subscribe(source => {
    if (source === "nodes") { clearTimeout(pending); void refresh(); }
    else if (!source && pending === undefined) pending = setTimeout(refresh, 1000);
  });
  // Android WebView can keep an intercepted stream open without delivering
  // a small change to the page. Only recheck foreground target pickers.
  const poll = pairedPhone() && !nativeEvents() ? setInterval(() => {
    if (!document.hidden && !running && pending === undefined) void refresh();
  }, 5000) : undefined;
  return () => { closed = true; clearInterval(poll); clearTimeout(pending); stop(); };
}

export function subscribe(onChange: ChangeListener, background?: () => boolean): () => void {
  if (nativeEvents()) {
    const listener = () => { if (!document.hidden || background?.()) onChange(); };
    window.addEventListener("lifeagent:changed", listener);
    document.addEventListener("visibilitychange", listener);
    return () => {
      window.removeEventListener("lifeagent:changed", listener);
      document.removeEventListener("visibilitychange", listener);
    };
  }
  if (typeof EventSource === "undefined") return () => {};
  listeners.set(onChange, background);
  if (listeners.size === 1) {
    document.addEventListener("visibilitychange", syncVisibility);
    window.addEventListener("online", syncVisibility);
    window.addEventListener("pagehide", closeEvents);
    window.addEventListener("pageshow", restorePage);
  }
  if (!es && (!document.hidden || background?.())) connectEvents();
  return () => {
    listeners.delete(onChange);
    if (listeners.size === 0) {
      document.removeEventListener("visibilitychange", syncVisibility);
      window.removeEventListener("online", syncVisibility);
      window.removeEventListener("pagehide", closeEvents);
      window.removeEventListener("pageshow", restorePage);
      closeEvents();
    }
  };
}
