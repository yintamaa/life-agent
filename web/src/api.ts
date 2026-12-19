import { createDemoStore } from "./packages/demo";
import { byOrigin, type Origin } from "./packages/origin";
import { mock } from "./mock";
import type {
  AgentPreset, Approval, AssistantState, ModelChoice, Conversation, Counts, CreateTaskReq, Message, NodeStatus, NativeView, OutsideSession, SearchHit, Source, Task,
  TaskEvent, View, Template, TemplateSpec, WorkflowRun, MessageRuleSpec, MessageRule,
} from "./types";

let useMock = import.meta.env.VITE_MOCK === "1";
let everOk = false;
export const isMock = () => useMock;

const enc = encodeURIComponent;
let demo: ReturnType<typeof createDemoStore> | undefined;

export async function req<T>(path: string, init?: RequestInit): Promise<T> {
  // The isolated failure-injection harness supplies its own transport.
  if (useMock && !import.meta.env.VITE_UX_TEST_TRANSPORT) {
    demo ??= createDemoStore();
    return demo(path, init) as T;
  }
  const r = await fetch(path, init);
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

/** Try the real API; if it is unreachable (network error / proxy 5xx with no backend), flip to mock mode. */
async function call<T>(real: () => Promise<T>, fake: () => T): Promise<T> {
  if (useMock) return fake();
  try {
    const v = await real();
    everOk = true;
    return v;
  } catch (e) {
    // Only fall back before the backend has ever answered; afterwards surface real errors.
    // 503 is a real answer (e.g. agent orchestration disabled), not "backend down".
    if (everOk || (e instanceof ApiError && (e.status < 500 || e.status === 503))) throw e;
    console.warn("[life-agent] API 不可用，切换到 mock 数据", e);
    useMock = true;
    return fake();
  }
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
export const api = {
  connections: () => req<Connection[]>("/api/connections", { headers: admin }),
  saveExtensionSettings: (id: string, values: Record<string, string>) => post(`/api/connections/${enc(id)}/settings`, values, admin),
  connectionAction: (id: string, action: string, flow?: string) =>
    postJSON<LoginPrompt | undefined>(`/api/connections/${enc(id)}/${action}`, { flow }, admin),
  commands: (id: string, agent?: string) => {
    const path = `/api/conversations/${enc(id)}/commands`;
    return agent === undefined ? req<Commands>(path, { headers: admin }) : postJSON<Commands>(path, { agent }, admin);
  },
  sources: (counts = false) => call(() => req<Source[]>(counts ? "/api/sources?counts=1" : "/api/sources"), mock.sources),
  counts: () => call(() => req<Counts>("/api/counts"), mock.counts),
  conversation: (id: string) => call(() => req<Conversation>(`/api/conversations/${enc(id)}`), () => mock.conversation(id)),
  conversations: (view: View, sources: string[] = [], before?: Conversation) => {
    const q = new URLSearchParams({ view, limit: "50" });
    sources.forEach((s) => q.append("source", s));
    if (before) { q.set("before", before.last_message_at); q.set("before_id", before.id); }
    return call(() => req<Conversation[]>(`/api/conversations?${q}`), () => mock.conversations(view, sources, before));
  },
  messages: (id: string, before?: string) => call(() =>
    req<Message[]>(`/api/conversations/${enc(id)}/messages?limit=50${before ? "&before_id=" + enc(before) : ""}`),
    () => mock.messages(id, before)),
  /** seenAt = newest message the user had on screen; newer messages stay unread. */
  read: (id: string, seenAt?: string) =>
    call(() => post(`/api/conversations/${enc(id)}/read`, seenAt ? { seen_at: seenAt } : undefined), () => mock.read(id)),
  /** Rejects with ApiError 409 if messages arrived after seenAt (they won't be dismissed). */
  done: (id: string, seenAt?: string) =>
    call(() => post(`/api/conversations/${enc(id)}/done`, seenAt ? { seen_at: seenAt } : undefined), () => mock.done(id)),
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
      call(() => post(`/api/conversations/${enc(id)}/send`, { text, reply_to }, { "Idempotency-Key": opKey }), () => mock.send(id, text)),
  // Cancelling a search must never switch the whole app to mock data.
  search: async (q: string, signal?: AbortSignal) => useMock
    ? mock.search(q)
    : req<SearchHit[]>(`/api/search?q=${enc(q)}&limit=50`, { signal }),

  workflowInbox: () => call(() => req<Record<string, number>>("/api/workflow-inbox"), mock.workflowInbox),
  messageRules: () => call(() => req<MessageRule[]>("/api/message-rules"), mock.messageRules),
  addMessageRule: (spec: MessageRuleSpec) =>
    call(() => postJSON<MessageRule>("/api/message-rules", spec), () => mock.addMessageRule(spec)),
  pauseMessageRule: (id: string, paused: boolean) =>
    call(() => postJSON<MessageRule>(`/api/message-rules/${enc(id)}/pause`, { paused }), () => mock.pauseMessageRule(id, paused)),
  deleteMessageRule: (id: string) =>
    call(() => req<void>(`/api/message-rules/${enc(id)}`, { method: "DELETE" }), () => mock.deleteMessageRule(id)),
  workflowReply: (r: WorkflowRun, text: string) =>
    call(() => postJSON<WorkflowRun>(`/api/workflow-runs/${enc(r.id)}/reply`, { revision: r.revision, text }),
      () => mock.workflowReply(r, text)),
  templates: () => call(() => req<Template[]>("/api/templates"), mock.templates),
  saveTemplate: (spec: TemplateSpec, id?: string) => call(() =>
    req<Template>(id ? `/api/templates/${enc(id)}` : "/api/templates", {
      method: id ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(spec),
    }), () => mock.saveTemplate(spec, id)),
  deleteTemplate: (id: string) => call(() => req<void>(`/api/templates/${enc(id)}`, { method: "DELETE" }), () => mock.deleteTemplate(id)),
  resetResident: (id: string, task_id: string) => call(() => postJSON<Template>(`/api/templates/${enc(id)}/reset-session`, { task_id }), () => mock.resetResident(id, task_id)),
  schedule: (id: string, paused: boolean) => call(() => postJSON<Template>(`/api/templates/${enc(id)}/schedule`, { paused }), () => mock.schedule(id, paused)),
  workflowRuns: (conversation?: string | null, template?: string | null, include?: string | null) => {
    const params = new URLSearchParams();
    if (conversation) params.set("conversation_id", conversation);
    if (template) params.set("template_id", template);
    if (include) params.set("include", include);
    return call(() => req<WorkflowRun[]>("/api/workflow-runs" + (params.size ? "?" + params : "")),
      () => mock.workflowRuns().filter((r) => (!conversation || r.conversation_id === conversation) && (!template || r.template_id === template)));
  },
  startWorkflow: (id: string, instruction: string, key: string, conversation_id?: string) =>
    call(() => postJSON<WorkflowRun>(`/api/templates/${enc(id)}/runs`, { instruction, conversation_id }, { "Idempotency-Key": key }),
      () => mock.startWorkflow(id, instruction, conversation_id)),
  workflowAction: (r: WorkflowRun, action: "confirm" | "retry" | "cancel" | "discard") =>
    call(() => postJSON<WorkflowRun>(`/api/workflow-runs/${enc(r.id)}/${action}`, { revision: r.revision }),
      () => mock.workflowAction(r, action)),

  // ---- agent orchestration ----
  nodes: () => call(() => req<NodeStatus[]>("/api/nodes"), mock.nodes),
  agents: () => call(() => req<AgentPreset[]>("/api/agents"), mock.agents),
  tasks: async (status: string, origin: Origin | "approvals") => {
    const rows = await call(() => req<Task[]>(`/api/tasks?status=${enc(status)}&limit=100&origin=${origin}`), () => mock.tasks(status));
    // Older hubs ignore the parameter. Never duplicate their rows in the two feeds.
    return origin === "approvals" ? rows.filter(t => t.pending_approvals > 0) : byOrigin(rows, origin);
  },
  task: (id: string) => call(() => req<Task>(`/api/tasks/${enc(id)}`), () => mock.task(id)),
  /** Incremental: only events with seq > after. */
  taskEvents: (id: string, after: number) =>
    call(() => req<TaskEvent[]>(`/api/tasks/${enc(id)}/events?after=${after}`), () => mock.taskEvents(id, after)),
  /** opKey: keep the same key across automatic retries of one submit. */
  createTask: (body: CreateTaskReq, opKey: string) =>
    call(() => postJSON<Task>("/api/tasks", body, { "Idempotency-Key": opKey }), () => mock.createTask(body)),
  taskInput: (id: string, text: string) => call(() => post(`/api/tasks/${enc(id)}/input`, { text }), () => mock.taskInput(id, text)),
  taskCancel: (id: string) => call(() => post(`/api/tasks/${enc(id)}/cancel`), () => mock.taskCancel(id)),
  taskClose: (id: string) => call(() => post(`/api/tasks/${enc(id)}/close`), () => mock.taskClose(id)),
  children: (id: string) => call(() => req<Task[]>(`/api/tasks/${enc(id)}/children`), () => mock.children(id)),
  /** Dispatch the lead's pending plan. 409 when there is none (e.g. another device started it). */
  teamStart: (id: string, plan = "") => call(() => post(`/api/tasks/${enc(id)}/team/start?plan=${enc(plan)}`), () => mock.teamStart(id)),
  teamSummarize: (id: string) => call(() => post(`/api/tasks/${enc(id)}/team/summarize`), () => mock.teamStart(id)),
  outsideNative: (node: string, id: string, lease: string, skills = false, signal?: AbortSignal) =>
    req<NativeView>(`/api/outside/${enc(node)}/${enc(id)}/native${skills ? "?skills=1" : ""}`, { headers: { "X-Outside-Lease": lease }, signal }),
  outsideControl: (node: string, id: string, cmd: object, opKey: string, signal?: AbortSignal) =>
    post(`/api/outside/${enc(node)}/${enc(id)}/control`, cmd, { "Idempotency-Key": opKey, ...admin }, signal).then(notify),
  /** Sessions the user runs themselves on each node. */
  outside: () => call(() => req<OutsideSession[]>("/api/outside"), mock.outside),
  /** Incremental like taskEvents; read live from the node. 404 once the session ended. */
  outsideEvents: (node: string, id: string, after: number) =>
    call(() => req<TaskEvent[]>(`/api/outside/${enc(node)}/${enc(id)}/events?after=${after}`), () => mock.outsideEvents(node, id, after)),
  // ---- 小刺 (main session) ----
  assistant: () => call(() => req<AssistantState>("/api/assistant"), mock.assistant),
  /** Talk to 小刺; queued while it is busy. */
  ask: (text: string, choice?: ModelChoice, runtime?: string, switch_from?: string, options?: {main_id?: string; mode?: string; ticket?: string; question?: string; goal_mode?: string; goal_limit?: number}) => call(() => postJSON<Task>("/api/assistant/messages", { text, choice, runtime, switch_from, ...options }), () => mock.ask(text)),
  controlGoal: (id: string, command: "pause" | "resume" | "end") => post(`/api/assistant/goals/${enc(id)}/${command}`, {}),
  handoff: () => call(() => postJSON<Task>("/api/assistant/handoff", {}), mock.handoff),
  noteAction: (id: string, action: "accept" | "cancel" | "resume", text?: string) =>
    call(() => post(`/api/assistant/notes/${enc(id)}`, { action, text }), () => mock.noteAction(id, action, text)),
  approvals: (pendingOnly: boolean, taskId?: string) =>
    call(
      () => req<Approval[]>(`/api/approvals?pending=${pendingOnly ? 1 : 0}${taskId ? `&task_id=${enc(taskId)}` : ""}`),
      () => mock.approvals(pendingOnly, taskId),
    ),
  /**
   * First decision across devices wins. Resolves with the effective approval;
   * `conflict` is "already" when another device decided first, "expired" when
   * the agent stopped waiting.
   */
  decide: (id: string, allow: boolean): Promise<{ approval: Approval; conflict?: "already" | "expired" }> =>
    call(
      async () => {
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
      () => mock.decide(id, allow),
    ),
};

// ---- web push (never mocked: needs a real backend + service worker) ----
export const pushApi = {
  vapid: () => req<{ public_key: string }>("/api/push/vapid"),
  subscribe: (sub: PushSubscriptionJSON) => postJSON<void>("/api/push/subscribe", sub),
  unsubscribe: (endpoint: string) => postJSON<void>("/api/push/unsubscribe", { endpoint }),
  /** delivered = web_push + stream; stream counts Android apps on the long connection. */
  test: () => postJSON<{ delivered: number; web_push?: number; stream?: number }>("/api/push/test", {}),
};

/**
 * Subscribe to backend change events. Returns unsubscribe. No-op in mock mode.
 * Each event carries the hub's change seq as its SSE id; on reconnect the
 * browser sends Last-Event-ID and the hub immediately reports anything missed.
 */
let es: EventSource | null = null;
const listeners = new Set<() => void>();
let retry: ReturnType<typeof setTimeout> | undefined;
const notify = () => listeners.forEach((listener) => listener());

function connectEvents(recovering = false, delay = 3000) {
  const stream = new EventSource("/api/events");
  es = stream;
  stream.addEventListener("changed", () => { if (es === stream) notify(); });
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
    // Leave native reconnects alone. Some clients only enter CLOSED after
    // their error handler returns, so check the state after a short delay.
    retry = setTimeout(() => {
      retry = undefined;
      if (es === stream && stream.readyState === EventSource.CLOSED && !useMock) {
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

// A hidden tab must not monopolize an HTTP/1 connection. On return,
// refresh even if changes happened while the old stream was closed.
function syncVisibility() {
  if (document.hidden) closeEvents();
  else if (!es && !useMock && listeners.size) {
    connectEvents();
    notify();
  }
}

export function subscribe(onChange: () => void): () => void {
  if (useMock || typeof EventSource === "undefined") return () => {};
  listeners.add(onChange);
  if (listeners.size === 1) document.addEventListener("visibilitychange", syncVisibility);
  if (!es && !document.hidden) connectEvents();
  return () => {
    listeners.delete(onChange);
    if (listeners.size === 0) {
      document.removeEventListener("visibilitychange", syncVisibility);
      closeEvents();
    }
  };
}
