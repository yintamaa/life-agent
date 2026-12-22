export type TodoEntry = {
  id: string;
  revision: number;
  title: string;
  due: string;
  done: boolean;
  source?: string;
  conversation?: string;
  tasks: { id: string; title: string; status: string }[];
};

export type TodoChange = Omit<TodoEntry, "tasks">;

export type SaveResult = { notice?: string } | void;

export type UncertainCreate = {
  id: string;
  title: string;
  due: string;
};

export type EditDraft = {
  id: string;
  title: string;
  due: string;
  baseRevision: number;
  baseTitle: string;
  baseDue: string;
  baseDone: boolean;
};

export type EditInspection =
  | { kind: "ok"; live: TodoEntry }
  | { kind: "other-tab"; live: TodoEntry }
  | {
      kind: "conflict";
      live: TodoEntry;
      doneChanged: boolean;
      contentChanged: boolean;
    }
  | { kind: "missing" };

export type CreatePlan =
  | { action: "already-saved"; notice: string }
  | { action: "update-existing"; change: TodoChange; notice: string }
  | { action: "create"; change: TodoChange; nextDraftID: string };

export type OverwriteCheck =
  | { ok: true; change: TodoChange }
  | { ok: false; reason: "missing" | "revision-changed"; live?: TodoEntry };

export function errorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : undefined;
}

export function isConflictError(error: unknown): boolean {
  return errorStatus(error) === 409;
}

/**
 * Network failures, timeouts, and 5xx responses leave creation uncertain:
 * the server may already have committed the row before the response dropped.
 * Definitive 4xx errors (except 408/409/429) did not insert the row.
 */
export function isUncertainCreateError(error: unknown): boolean {
  const status = errorStatus(error);
  if (status === undefined) return true;
  if (status >= 500 || status === 408 || status === 429) return true;
  return false;
}

export function createEditDraft(item: TodoEntry): EditDraft {
  return {
    id: item.id,
    title: item.title,
    due: item.due,
    baseRevision: item.revision,
    baseTitle: item.title,
    baseDue: item.due,
    baseDone: item.done,
  };
}

export function isEditDirty(draft: EditDraft): boolean {
  return draft.title.trim() !== draft.baseTitle || draft.due !== draft.baseDue;
}

export function inspectEdit(
  draft: EditDraft,
  items: readonly TodoEntry[],
  activeDone: boolean,
): EditInspection {
  const live = items.find((item) => item.id === draft.id);
  if (!live) return { kind: "missing" };
  const revisionChanged = live.revision !== draft.baseRevision;
  const doneChanged = live.done !== draft.baseDone;
  const contentChanged = live.title !== draft.baseTitle || live.due !== draft.baseDue;
  if (revisionChanged || doneChanged || contentChanged) {
    return { kind: "conflict", live, doneChanged, contentChanged };
  }
  if (live.done !== activeDone) {
    return { kind: "other-tab", live };
  }
  return { kind: "ok", live };
}

/**
 * Overwriting after a conflict updates only title and due date while preserving
 * the server's latest `done` state. If the revision moved again before the user
 * confirmed, reject locally so the UI requires fresh confirmation.
 */
export function buildOverwriteChange(
  draft: EditDraft,
  confirmedRevision: number,
  items: readonly TodoEntry[],
): OverwriteCheck {
  const live = items.find((item) => item.id === draft.id);
  if (!live) return { ok: false, reason: "missing" };
  if (live.revision !== confirmedRevision) {
    return { ok: false, reason: "revision-changed", live };
  }
  return {
    ok: true,
    change: {
      id: live.id,
      revision: live.revision,
      title: draft.title.trim(),
      due: draft.due,
      done: live.done,
      source: live.source,
      conversation: live.conversation,
    },
  };
}

/**
 * Decide how to retry a creation after an uncertain receipt once the latest
 * server list has been fetched.
 * - If the original draftID already landed:
 *   - same content -> treat as already saved (no duplicate POST)
 *   - edited content -> convert to an update against the existing revision,
 *     preserving its current `done` state
 * - If the original draftID is confirmed absent:
 *   - safe to rotate to a fresh ID when content changed, or reuse when unchanged
 */
export function resolveUncertainCreate(
  uncertain: UncertainCreate,
  nextTitle: string,
  nextDue: string,
  latestItems: readonly TodoEntry[],
  newID: () => string,
): CreatePlan {
  const trimmed = nextTitle.trim();
  const existing = latestItems.find((item) => item.id === uncertain.id);
  if (existing) {
    if (existing.title === trimmed && existing.due === nextDue) {
      return { action: "already-saved", notice: "已确认加入待办" };
    }
    return {
      action: "update-existing",
      change: {
        id: existing.id,
        revision: existing.revision,
        title: trimmed,
        due: nextDue,
        done: existing.done,
        source: existing.source,
        conversation: existing.conversation,
      },
      notice: "上次提交已创建，已直接更新为修改后的内容",
    };
  }
  const changed = trimmed !== uncertain.title || nextDue !== uncertain.due;
  const id = changed ? newID() : uncertain.id;
  return {
    action: "create",
    nextDraftID: id,
    change: {
      id,
      revision: 0,
      title: trimmed,
      due: nextDue,
      done: false,
    },
  };
}

export type PostToggleFocus =
  | { kind: "item"; id: string }
  | { kind: "tab" };

/**
 * When toggling a todo moves it out of the current tab, move focus to the next
 * item at the same index, or the previous item, or fall back to the active tab.
 */
export function pickPostToggleFocus(
  visibleBefore: readonly Pick<TodoEntry, "id">[],
  toggledID: string,
): PostToggleFocus {
  const index = visibleBefore.findIndex((item) => item.id === toggledID);
  if (index < 0) return { kind: "tab" };
  const remaining = visibleBefore.filter((item) => item.id !== toggledID);
  if (!remaining.length) return { kind: "tab" };
  const next = remaining[Math.min(index, remaining.length - 1)];
  return { kind: "item", id: next.id };
}
