export type DeskSection = "decisions" | "active" | "messages";

export interface DeskAnchor {
  section: DeskSection;
  scrollTop: number;
  focusId: string | null;
  itemOrder: string[];
  fromDrawer: boolean;
  lastOpenedId: string | null;
  pendingReturn: boolean;
}

const initialAnchor = (): DeskAnchor => ({
  section: "decisions",
  scrollTop: 0,
  focusId: null,
  itemOrder: [],
  fromDrawer: false,
  lastOpenedId: null,
  pendingReturn: false,
});

/**
 * Pick a safe return target by stable ID rather than list index so background
 * refreshes or reorders cannot shift focus onto an unrelated item.
 * When the original item and all its saved neighbours are gone, return null so
 * callers fall back to a neutral landmark (active tab, drawer trigger, or heading)
 * instead of jumping to an arbitrary first item.
 */
export function resolveReturnTarget(
  availableIds: readonly string[],
  savedFocusId: string | null,
  savedOrder: readonly string[],
): string | null {
  if (!savedFocusId || !availableIds.length) return null;
  const present = new Set(availableIds);
  if (present.has(savedFocusId)) return savedFocusId;
  const idx = savedOrder.indexOf(savedFocusId);
  if (idx >= 0) {
    for (let i = idx + 1; i < savedOrder.length; i++) {
      if (present.has(savedOrder[i])) return savedOrder[i];
    }
    for (let i = idx - 1; i >= 0; i--) {
      if (present.has(savedOrder[i])) return savedOrder[i];
    }
  }
  return null;
}

/** Tab-scoped in-memory continuity store (never persists sensitive text to URL or storage). */
export function createDeskContinuity() {
  let state: DeskAnchor = initialAnchor();
  return {
    read: (): DeskAnchor => state,
    save: (patch: Partial<DeskAnchor>) => {
      state = { ...state, ...patch };
    },
    markOpened: (
      focusId: string,
      section: DeskSection,
      scrollTop: number,
      itemOrder: string[],
      fromDrawer = false,
    ) => {
      state = {
        section,
        scrollTop,
        focusId,
        itemOrder,
        fromDrawer,
        lastOpenedId: focusId,
        pendingReturn: true,
      };
    },
    peekReturn: (): DeskAnchor | null => (state.pendingReturn ? state : null),
    consumeReturn: (): DeskAnchor | null => {
      if (!state.pendingReturn) return null;
      const snapshot = state;
      state = { ...state, pendingReturn: false };
      return snapshot;
    },
    clearReturn: () => {
      if (state.pendingReturn) state = { ...state, pendingReturn: false };
    },
    reset: () => {
      state = initialAnchor();
    },
  };
}
