// Pure appearance state store with cross-tab storage synchronization that preserves
// explicit session-only overrides when browser storage is unavailable.

export const APPEARANCE_COLORS = [
  ["chestnut", "栗子", "#8a5a3c", "#d6a57c"],
  ["pine", "松林", "#146751", "#79d9b1"],
  ["bay", "海湾", "#165e9d", "#86c6ff"],
  ["iris", "紫藤", "#6843a3", "#c7adff"],
  ["berry", "莓果", "#a13258", "#ff9fbc"],
] as const;

export const APPEARANCE_MODES = [
  ["auto", "跟随系统"],
  ["light", "浅色"],
  ["dark", "深色"],
] as const;

export type AppearanceColor = (typeof APPEARANCE_COLORS)[number][0];
export type AppearanceMode = (typeof APPEARANCE_MODES)[number][0];
export type AppearanceChoice = { color: AppearanceColor; mode: AppearanceMode };

export const APPEARANCE_DEFAULTS: AppearanceChoice = { color: "chestnut", mode: "auto" };

export type AppearanceSnapshot = {
  choice: AppearanceChoice;
  sessionOnly: boolean;
  externalUpdate: boolean;
};

export function parseAppearanceChoice(raw: string | null | undefined): AppearanceChoice | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<AppearanceChoice> | null;
    if (
      value &&
      APPEARANCE_COLORS.some(([id]) => id === value.color) &&
      APPEARANCE_MODES.some(([id]) => id === value.mode)
    ) {
      return { color: value.color as AppearanceColor, mode: value.mode as AppearanceMode };
    }
  } catch {
    /* Ignore malformed storage values. */
  }
  return null;
}

export function formatAppearanceChoice(choice: AppearanceChoice): string {
  const colorLabel = APPEARANCE_COLORS.find(([id]) => id === choice.color)?.[1] ?? choice.color;
  const modeLabel = APPEARANCE_MODES.find(([id]) => id === choice.mode)?.[1] ?? choice.mode;
  return `${colorLabel} · ${modeLabel}`;
}

export type AppearanceStore = {
  getState: () => AppearanceSnapshot;
  commitPersisted: (choice: AppearanceChoice) => AppearanceSnapshot;
  commitSessionOnly: (choice: AppearanceChoice) => AppearanceSnapshot;
  receiveStorage: (raw: string | null) => { applied: boolean; snapshot: AppearanceSnapshot };
  subscribe: (listener: () => void) => () => void;
};

export function createAppearanceStore(initial: AppearanceChoice = APPEARANCE_DEFAULTS): AppearanceStore {
  let state: AppearanceSnapshot = {
    choice: initial,
    sessionOnly: false,
    externalUpdate: false,
  };
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };

  return {
    getState: () => state,
    commitPersisted(choice) {
      state = { choice, sessionOnly: false, externalUpdate: false };
      emit();
      return state;
    },
    commitSessionOnly(choice) {
      state = { choice, sessionOnly: true, externalUpdate: false };
      emit();
      return state;
    },
    receiveStorage(raw) {
      const next = parseAppearanceChoice(raw) ?? APPEARANCE_DEFAULTS;
      if (state.sessionOnly) {
        // Keep the explicit temporary theme on this tab; only flag that storage changed elsewhere.
        const changed = next.color !== state.choice.color || next.mode !== state.choice.mode;
        if (changed && !state.externalUpdate) {
          state = { ...state, externalUpdate: true };
          emit();
        }
        return { applied: false, snapshot: state };
      }
      if (next.color === state.choice.color && next.mode === state.choice.mode && !state.externalUpdate) {
        return { applied: false, snapshot: state };
      }
      state = { choice: next, sessionOnly: false, externalUpdate: false };
      emit();
      return { applied: true, snapshot: state };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
