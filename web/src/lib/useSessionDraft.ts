import { useSyncExternalStore } from "react";

// Text stays in this tab's memory only. Never put conversation content in URLs or storage.
const drafts = new Map<string, string>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function readSessionDraft(key: string) {
  return key ? drafts.get(key) ?? "" : "";
}

export function clearSessionDraft(key: string) {
  if (!key || !drafts.has(key)) return;
  drafts.delete(key);
  listeners.forEach(notify => notify());
}

export function useSessionDraft(key: string) {
  const value = useSyncExternalStore(subscribe, () => readSessionDraft(key));
  const setValue = (text: string) => {
    if (!key) return;
    // A send that finishes after navigation must not erase a newer draft.
    if (!text && drafts.get(key) !== value) return;
    if (text) drafts.set(key, text);
    else drafts.delete(key);
    listeners.forEach(notify => notify());
  };
  return [value, setValue] as const;
}
