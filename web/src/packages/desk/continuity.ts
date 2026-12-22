// History-token-bound return continuity for the workbench Today view.
// Stores view state in memory only (never puts search terms or transient UI state in URLs).

export type TodaySection = "decisions" | "working" | "messages";

export interface TodaySnapshot {
  section: TodaySection;
  showIdle: boolean;
  scrollTop: number;
  focusKey?: string;
}

export interface TodayContinuityStore {
  save: (token: string, snapshot: TodaySnapshot) => void;
  read: (token?: string) => TodaySnapshot | undefined;
  clear: (token: string) => void;
}

export function createTodayContinuity(maxEntries = 30): TodayContinuityStore {
  const store = new Map<string, TodaySnapshot>();
  return {
    save(token, snapshot) {
      if (!token) return;
      store.delete(token);
      store.set(token, { ...snapshot });
      while (store.size > maxEntries) {
        const oldest = store.keys().next().value;
        if (oldest !== undefined) store.delete(oldest);
      }
    },
    read(token) {
      if (!token) return undefined;
      return store.get(token);
    },
    clear(token) {
      store.delete(token);
    },
  };
}

let tokenSeq = 0;

/**
 * Bind a stable token onto the current history entry without pushing a new entry.
 * Navigating away via pushState leaves this token on the Today entry below, so
 * Back returns to it while cross-module navigation starts without it.
 */
export function ensureTodayToken(historyApi: Pick<History, "state" | "replaceState">): string {
  const existing = historyApi.state && typeof historyApi.state === "object"
    ? (historyApi.state as Record<string, unknown>).todayToken
    : undefined;
  if (typeof existing === "string" && existing) return existing;
  const token = `today-${Date.now()}-${++tokenSeq}`;
  const base = historyApi.state && typeof historyApi.state === "object"
    ? { ...(historyApi.state as Record<string, unknown>) }
    : {};
  historyApi.replaceState({ ...base, todayToken: token }, "");
  return token;
}

export function readTodayToken(state: unknown): string | undefined {
  if (!state || typeof state !== "object") return undefined;
  const value = (state as Record<string, unknown>).todayToken;
  return typeof value === "string" && value ? value : undefined;
}

function isSafeFocusable(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  if (el.closest("[hidden]")) return false;
  if (el.matches(".btn-allow, [data-unsafe-focus='true']")) return false;
  if ((el as HTMLButtonElement).disabled) return false;
  return true;
}

/**
 * Pick a safe element to focus after returning to Today or closing a preview.
 * Never focuses an "Allow" approval button or leaves focus on document.body.
 */
export function pickSafeFocusTarget(
  root: ParentNode,
  focusKey?: string,
  orderedKeys: string[] = [],
): HTMLElement | null {
  const findByKey = (key: string): HTMLElement | null => {
    const candidates = root.querySelectorAll<HTMLElement>("[data-focus-key]");
    for (const el of candidates) {
      if (el.dataset.focusKey === key && isSafeFocusable(el)) return el;
    }
    return null;
  };

  if (focusKey) {
    const exact = findByKey(focusKey);
    if (exact) return exact;
    const idx = orderedKeys.indexOf(focusKey);
    if (idx >= 0) {
      for (let offset = 1; offset < orderedKeys.length; offset++) {
        const after = orderedKeys[idx + offset];
        if (after) {
          const hit = findByKey(after);
          if (hit) return hit;
        }
        const before = orderedKeys[idx - offset];
        if (before) {
          const hit = findByKey(before);
          if (hit) return hit;
        }
      }
    }
  }

  for (const el of root.querySelectorAll<HTMLElement>("[data-focus-key]")) {
    if (isSafeFocusable(el)) return el;
  }
  const fallback = root.querySelector<HTMLElement>("[data-today-focus-fallback]");
  return isSafeFocusable(fallback) ? fallback : null;
}

export const todayContinuity = createTodayContinuity();
