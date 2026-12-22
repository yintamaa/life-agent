// Tab-scoped handoff lifecycle store, personal todo drift guard, and template availability checks.
// Framework-free: host owns routing, transport, and React state bindings.

export type HandoffAttempt = {
  intent: string;
  key: string;
  uncertain?: boolean;
};

export type HandoffDraft = {
  instruction: string;
  selectedID?: string;
  choice?: string;
  model?: string;
  target?: string;
  runtime?: string;
  ctxN?: number;
  team?: boolean;
  // Never persist autoStart across dismissal/remount.
  sourceTitle?: string;
  sourceTaskCount?: number;
  sourceDone?: boolean;
};

export type HandoffCreated = {
  id: string;
  title: string;
  kind: "task" | "workflow";
};

export type HandoffPending = {
  intent: string;
  key: string;
  recipient: string;
  draft: HandoffDraft;
};

export type HandoffSlotState = {
  pending: HandoffPending | null;
  draft: HandoffDraft | null;
  attempt: HandoffAttempt | null;
  error: string;
  created: HandoffCreated | null;
};

export type HandoffFinishResult =
  | { kind: "ok"; detached?: boolean; created?: HandoffCreated }
  | { kind: "rejected"; message: string }
  | { kind: "uncertain"; message: string };

export type HandoffSlot = {
  snapshot: () => HandoffSlotState;
  subscribe: (listener: () => void) => () => void;
  saveDraft: (draft: HandoffDraft | null) => void;
  discard: () => void;
  clearError: () => void;
  clearCreated: () => void;
  begin: (
    intent: string,
    newKey: () => string,
    recipient: string,
    draft: HandoffDraft,
  ) => { key: string; finish: (result: HandoffFinishResult) => void } | undefined;
};

const EMPTY_SLOT: HandoffSlotState = {
  pending: null,
  draft: null,
  attempt: null,
  error: "",
  created: null,
};

export function createHandoffStore() {
  const slots = new Map<string, HandoffSlot>();

  return function slot(contextKey: string): HandoffSlot {
    const existing = slots.get(contextKey);
    if (existing) return existing;

    let state: HandoffSlotState = EMPTY_SLOT;
    const listeners = new Set<() => void>();

    function update(next: HandoffSlotState) {
      state = next;
      listeners.forEach((listener) => listener());
    }

    const handle: HandoffSlot = {
      snapshot: () => state,
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      saveDraft(draft) {
        if (state.pending) return;
        update({ ...state, draft });
      },
      discard() {
        if (state.pending) return;
        if (!state.draft && !state.attempt && !state.error) return;
        update({ ...state, draft: null, attempt: null, error: "" });
      },
      clearError() {
        if (!state.error) return;
        update({ ...state, error: "" });
      },
      clearCreated() {
        if (!state.created) return;
        update({ ...state, created: null });
      },
      begin(intent, newKey, recipient, draft) {
        if (state.pending) return undefined;
        const key = state.attempt?.intent === intent ? state.attempt.key : newKey();
        const pending: HandoffPending = { intent, key, recipient, draft };
        update({ ...state, pending, draft, error: "", created: null });
        let settled = false;
        return {
          key,
          finish(result) {
            if (settled || state.pending !== pending) return;
            settled = true;
            if (result.kind === "ok") {
              update({
                pending: null,
                draft: null,
                attempt: null,
                error: "",
                created: result.detached ? (result.created ?? null) : null,
              });
              return;
            }
            if (result.kind === "uncertain") {
              update({
                pending: null,
                draft,
                attempt: { intent, key, uncertain: true },
                error: result.message,
                created: null,
              });
              return;
            }
            update({
              pending: null,
              draft,
              attempt: null,
              error: result.message,
              created: null,
            });
          },
        };
      },
    };

    slots.set(contextKey, handle);
    return handle;
  };
}

export type PersonalContextSnapshot = {
  title: string;
  done: boolean;
  taskCount: number;
};

export type PersonalDraftGuard = {
  doneChanged: boolean;
  titleChanged: boolean;
  tasksIncreased: boolean;
  uncertainRetry: boolean;
  needsConfirm: boolean;
  reasons: string[];
};

export function evaluatePersonalDraftGuard(
  draft: HandoffDraft | null,
  attempt: HandoffAttempt | null,
  current: PersonalContextSnapshot | undefined,
  reopened: boolean,
): PersonalDraftGuard {
  const doneChanged = Boolean(current?.done);
  const titleChanged = Boolean(
    reopened &&
      draft &&
      draft.sourceTitle !== undefined &&
      current &&
      current.title !== draft.sourceTitle,
  );
  const tasksIncreased = Boolean(
    reopened &&
      draft &&
      draft.sourceTaskCount !== undefined &&
      current &&
      current.taskCount > draft.sourceTaskCount,
  );
  const uncertainRetry = Boolean(reopened && attempt?.uncertain);

  const reasons: string[] = [];
  if (doneChanged) reasons.push("该待办已标记为完成，请确认是否仍要派活。");
  if (titleChanged && current) reasons.push(`待办标题已更新为「${current.title}」，当前保留你改写的草稿。`);
  if (tasksIncreased) reasons.push("该待办已新增关联任务，请先核对是否已经创建。");
  if (uncertainRetry) reasons.push("上次派活回执未知，确认后若目标未变将沿用原请求号重试，避免重复创建。");

  return {
    doneChanged,
    titleChanged,
    tasksIncreased,
    uncertainRetry,
    needsConfirm: reasons.length > 0,
    reasons,
  };
}

export type TemplateSummary = {
  kind: "resident" | "team" | "workflow";
  agent?: string;
  members?: string[];
};

export type PresetSummary = {
  name: string;
  title?: string;
  available: boolean;
  reason?: string;
};

export type TemplateAvailability = {
  checking: boolean;
  blocked: boolean;
  blockReason: string;
  offlineMembers: Array<{ name: string; title: string; reason?: string }>;
};

export function checkTemplateAvailability(
  template: TemplateSummary | undefined,
  presets: PresetSummary[] | undefined,
  presetsError?: string,
): TemplateAvailability {
  if (!template || template.kind === "workflow") {
    return { checking: false, blocked: false, blockReason: "", offlineMembers: [] };
  }
  if (!presets) {
    if (presetsError) {
      return {
        checking: false,
        blocked: true,
        blockReason: "无法核对 Agent 在线状态，请重新检查后再提交。",
        offlineMembers: [],
      };
    }
    return { checking: true, blocked: false, blockReason: "", offlineMembers: [] };
  }

  const lead = template.agent ? presets.find((p) => p.name === template.agent) : undefined;
  let blocked = false;
  let blockReason = "";
  if (lead && !lead.available) {
    blocked = true;
    const role = template.kind === "team" ? "主持人" : "常驻 Agent";
    const name = lead.title || lead.name;
    blockReason = `${role}「${name}」离线${lead.reason ? `：${lead.reason}` : ""}，可先起草草稿，恢复在线后再提交。`;
  }

  const offlineMembers: Array<{ name: string; title: string; reason?: string }> = [];
  if (template.kind === "team" && template.members?.length) {
    for (const memberName of template.members) {
      const preset = presets.find((p) => p.name === memberName);
      if (preset && !preset.available) {
        offlineMembers.push({
          name: preset.name,
          title: preset.title || preset.name,
          reason: preset.reason,
        });
      }
    }
  }

  return { checking: false, blocked, blockReason, offlineMembers };
}
