import { useSyncExternalStore } from "react";

// Text stays in this tab's memory only. Never put conversation content in URLs or storage.
const drafts = new Map<string, string>();
const listeners = new Set<() => void>();
function notifyDrafts() {
  listeners.forEach(notify => notify());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getSessionDraft(key: string): string {
  return drafts.get(key) ?? "";
}

export function setSessionDraft(key: string, text: string) {
  const prev = drafts.get(key) ?? "";
  if (prev === text) return;
  if (text) drafts.set(key, text);
  else drafts.delete(key);
  notifyDrafts();
}

// Clear a draft only when it still matches the exact text that was submitted.
export function clearSessionDraftIfMatch(key: string, expected: string): boolean {
  if (drafts.get(key) !== expected) return false;
  drafts.delete(key);
  notifyDrafts();
  return true;
}

export function useSessionDraft(key: string) {
  const value = useSyncExternalStore(subscribe, () => drafts.get(key) ?? "");
  const setValue = (text: string) => {
    // A send that finishes after navigation must not erase a newer draft.
    if (!text && drafts.get(key) !== value) return;
    setSessionDraft(key, text);
  };
  return [value, setValue] as const;
}

// Recoverable unsent drafts from retired main sessions (this tab's memory only, bounded to 10).
export type StrandedDraft = {
  mainId: string;
  text: string;
  title?: string;
  capturedAt: number;
};

export type StrandedState = {
  items: readonly StrandedDraft[];
  evicted: number;
};

const MAX_STRANDED = 10;
let strandedState: StrandedState = { items: [], evicted: 0 };
const strandedListeners = new Set<() => void>();

function publishStranded(next: StrandedState) {
  strandedState = next;
  strandedListeners.forEach(notify => notify());
}

export function recordStrandedDraft(mainId: string, text: string, title?: string) {
  if (!mainId || !text.trim()) return;
  const filtered = strandedState.items.filter(item => item.mainId !== mainId);
  const nextItems = [{ mainId, text, title, capturedAt: Date.now() }, ...filtered];
  const overflow = nextItems.length > MAX_STRANDED ? nextItems.length - MAX_STRANDED : 0;
  publishStranded({
    items: overflow ? nextItems.slice(0, MAX_STRANDED) : nextItems,
    evicted: strandedState.evicted + overflow,
  });
}

export function removeStrandedDraft(mainId: string) {
  const nextItems = strandedState.items.filter(item => item.mainId !== mainId);
  if (nextItems.length === strandedState.items.length) return;
  publishStranded({ items: nextItems, evicted: strandedState.evicted });
}

export function removeStrandedDraftIfMatch(mainId: string, expected: string) {
  const nextItems = strandedState.items.filter(item => !(item.mainId === mainId && item.text === expected));
  if (nextItems.length === strandedState.items.length) return;
  publishStranded({ items: nextItems, evicted: strandedState.evicted });
}

export function clearStrandedEvicted() {
  if (!strandedState.evicted) return;
  publishStranded({ items: strandedState.items, evicted: 0 });
}

export function useStrandedDrafts(): StrandedState {
  return useSyncExternalStore(
    listener => {
      strandedListeners.add(listener);
      return () => { strandedListeners.delete(listener); };
    },
    () => strandedState,
  );
}
