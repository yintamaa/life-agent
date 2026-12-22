export type DeskSection = "decisions" | "active" | "messages";

export interface DeskAnchor {
  section: DeskSection;
  scrollTop: number;
  focusId: string | null;
  itemOrder: string[];
  lastOpenedId: string | null;
  pendingReturn: boolean;
}

const initialAnchor = (): DeskAnchor => ({
  section: "decisions",
  scrollTop: 0,
  focusId: null,
  itemOrder: [],
  lastOpenedId: null,
  pendingReturn: false,
});

/**
 * Pick a safe return target by stable ID rather than list index so background
 * refreshes or reorders cannot shift focus onto an unrelated item (and callers
 * bind anchors to safe navigation/preview controls, never to approval buttons).
 */
export function resolveReturnTarget(
  availableIds: readonly string[],
  savedFocusId: string | null,
  savedOrder: readonly string[],
): string | null {
  if (!availableIds.length) return null;
  const present = new Set(availableIds);
  if (savedFocusId && present.has(savedFocusId)) return savedFocusId;
  if (savedFocusId) {
    const idx = savedOrder.indexOf(savedFocusId);
    if (idx >= 0) {
      for (let i = idx + 1; i < savedOrder.length; i++) {
        if (present.has(savedOrder[i])) return savedOrder[i];
      }
      for (let i = idx - 1; i >= 0; i--) {
        if (present.has(savedOrder[i])) return savedOrder[i];
      }
    }
  }
  return availableIds[0] ?? null;
}

/** Tab-scoped in-memory continuity store (never persists sensitive text to URL or storage). */
export function createDeskContinuity() {
  let state: DeskAnchor = initialAnchor();
  return {
    read: (): DeskAnchor => state,
    save: (patch: Partial<DeskAnchor>) => {
      state = { ...state, ...patch };
    },
    markOpened: (focusId: string, section: DeskSection, scrollTop: number, itemOrder: string[]) => {
      state = { section, scrollTop, focusId, itemOrder, lastOpenedId: focusId, pendingReturn: true };
    },
    consumeReturn: (): DeskAnchor | null => {
      if (!state.pendingReturn) return null;
      const snapshot = state;
      state = { ...state, pendingReturn: false };
      return snapshot;
    },
    reset: () => {
      state = initialAnchor();
    },
  };
}
