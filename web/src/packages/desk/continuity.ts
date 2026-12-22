export type DeskSection = "decisions" | "running" | "messages";

export interface TodayReturnSnapshot {
  section: DeskSection;
  showIdle: boolean;
  scrollTop: number;
  anchorId: string;
}

const MAX_SNAPSHOTS = 12;

export function createTodayReturnStore() {
  const map = new Map<string, TodayReturnSnapshot>();
  return {
    save(key: string, snapshot: TodayReturnSnapshot) {
      if (!key) return;
      map.delete(key);
      map.set(key, snapshot);
      if (map.size > MAX_SNAPSHOTS) {
        const oldest = map.keys().next().value;
        if (oldest) map.delete(oldest);
      }
    },
    peek(key: string | null | undefined): TodayReturnSnapshot | undefined {
      return key ? map.get(key) : undefined;
    },
    consume(key: string | null | undefined): TodayReturnSnapshot | undefined {
      if (!key) return undefined;
      const snap = map.get(key);
      if (snap) map.delete(key);
      return snap;
    },
    clear() {
      map.clear();
    },
  };
}

let keySeq = 0;

export function nextDeskKey(): string {
  keySeq += 1;
  return `desk:${Date.now()}:${keySeq}`;
}

export function readDeskKey(state: unknown): string | null {
  if (!state || typeof state !== "object") return null;
  const k = (state as { deskKey?: unknown }).deskKey;
  return typeof k === "string" && k.length > 0 ? k : null;
}

/**
 * Ensures the current history entry has a unique deskKey without clobbering
 * existing history.state fields (e.g. sessionPicker or host router metadata).
 */
export function ensureDeskHistoryKey(win: Pick<Window, "history"> = window): string {
  const existing = readDeskKey(win.history.state);
  if (existing) return existing;
  const key = nextDeskKey();
  const prev = win.history.state && typeof win.history.state === "object"
    ? (win.history.state as Record<string, unknown>)
    : {};
  try {
    win.history.replaceState({ ...prev, deskKey: key }, "");
  } catch {
    /* ignore restricted history environments */
  }
  return key;
}

/**
 * Guards focus restoration so it never lands on destructive/approval buttons
 * such as "允许" or "拒绝".
 */
export function isSafeReturnTarget(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true") return false;
  if (el.dataset.deskUnsafeFocus === "true") return false;
  if (el.classList.contains("btn-allow")) return false;
  return true;
}

/**
 * Restores focus to the matching anchor element inside container, or falls back
 * to a safe non-destructive landmark (never BODY, never an Allow button).
 */
export function restoreReturnFocus(container: ParentNode, anchorId: string): HTMLElement | null {
  if (anchorId) {
    const candidates = container.querySelectorAll<HTMLElement>("[data-desk-anchor]");
    for (const el of candidates) {
      if (el.dataset.deskAnchor === anchorId && isSafeReturnTarget(el) && el.offsetParent !== null) {
        el.focus({ preventScroll: true });
        return el;
      }
    }
  }
  const fallbacks = container.querySelectorAll<HTMLElement>("[data-desk-safe-focus]");
  for (const el of fallbacks) {
    if (isSafeReturnTarget(el) && el.offsetParent !== null) {
      el.focus({ preventScroll: true });
      return el;
    }
  }
  return null;
}
