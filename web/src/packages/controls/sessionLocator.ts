export type SessionEntrySource = "rail" | "home" | "search";

export interface SessionOpenInput {
  id: string;
  source: SessionEntrySource;
  currentFull: string | null;
  currentPreview: string | null;
  subordinate: boolean;
}

export type SessionOpenAction =
  | { kind: "close-preview" }
  | { kind: "focus-preview"; id: string }
  | { kind: "open-preview"; id: string }
  | { kind: "focus-full"; id: string }
  | { kind: "open-full"; id: string };

/**
 * Decides how selecting a session behaves across workbench entry points.
 * Clicking the active preview row in the sidebar toggles it closed, while
 * confirming a session from search or home always opens or focuses it.
 */
export function resolveSessionOpen(input: SessionOpenInput): SessionOpenAction {
  const { id, source, currentFull, currentPreview, subordinate } = input;
  if (id === currentPreview) {
    return source === "rail" ? { kind: "close-preview" } : { kind: "focus-preview", id };
  }
  if (id === currentFull) {
    return { kind: "focus-full", id };
  }
  return subordinate ? { kind: "open-preview", id } : { kind: "open-full", id };
}

export interface SearchRequest<F extends string = string, O extends string = string> {
  mode: "消息" | F;
  /** Scopes this search modal to an origin without mutating the shared rail origin. */
  originOverride?: O;
  /** Short human label explaining why this search opened with a scoped origin. */
  sourceLabel?: string;
}

export interface SearchOriginState<O extends string> {
  scoped: boolean;
  effectiveOrigin: O;
  diverged: boolean;
}

export function resolveSearchOrigin<O extends string>(
  sharedOrigin: O,
  originOverride?: O,
  localOrigin?: O,
): SearchOriginState<O> {
  if (originOverride === undefined) {
    return { scoped: false, effectiveOrigin: sharedOrigin, diverged: false };
  }
  const effectiveOrigin = localOrigin ?? originOverride;
  return {
    scoped: true,
    effectiveOrigin,
    diverged: effectiveOrigin !== sharedOrigin,
  };
}

export interface GlobalSearchGuard {
  searchOpen: boolean;
  handoffOpen: boolean;
  busyNewSession: boolean;
  otherModalOpen: boolean;
}

/**
 * Allows Cmd/Ctrl+K to close an already-open search dialog, while preventing
 * it from stacking on top of another open modal or busy submission flow.
 */
export function shouldBlockGlobalSearch(guard: GlobalSearchGuard): boolean {
  if (guard.searchOpen) return false;
  return guard.handoffOpen || guard.busyNewSession || guard.otherModalOpen;
}

export interface FocusGroupSnapshot {
  key: string;
  visibleIds: readonly string[];
}

export type RailMutationKind = "pin" | "unpin" | "hide";

export interface RailMutation {
  kind: RailMutationKind;
  id: string;
  groupKey: string;
}

export type RailFocusTarget =
  | { kind: "action"; id: string }
  | { kind: "row"; id: string }
  | { kind: "group"; key: string }
  | { kind: "search" };

/**
 * Computes a deterministic keyboard focus target after mutating a session row
 * in a grouped rail, preventing focus from dropping to document.body when the
 * row unmounts or migrates to another group.
 */
export function planRailFocus(
  groups: readonly FocusGroupSnapshot[],
  mutation: RailMutation,
): RailFocusTarget {
  if (mutation.kind === "pin" || mutation.kind === "unpin") {
    return { kind: "action", id: mutation.id };
  }
  const groupIndex = groups.findIndex(g => g.key === mutation.groupKey);
  if (groupIndex >= 0) {
    const ids = groups[groupIndex].visibleIds;
    const rowIndex = ids.indexOf(mutation.id);
    if (rowIndex >= 0) {
      if (rowIndex + 1 < ids.length) return { kind: "row", id: ids[rowIndex + 1] };
      if (rowIndex - 1 >= 0) return { kind: "row", id: ids[rowIndex - 1] };
    }
    if (groupIndex + 1 < groups.length) return { kind: "group", key: groups[groupIndex + 1].key };
    if (groupIndex - 1 >= 0) return { kind: "group", key: groups[groupIndex - 1].key };
  }
  return { kind: "search" };
}
