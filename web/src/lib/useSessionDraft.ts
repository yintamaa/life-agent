import { useSyncExternalStore } from "react";

// Text stays in this tab's memory only. Never put conversation content in URLs or storage.
const drafts = new Map<string, string>();
const revisions = new Map<string, number>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useSessionDraft(key: string) {
  const value = useSyncExternalStore(subscribe, () => drafts.get(key) ?? "");
  const revision = useSyncExternalStore(subscribe, () => revisions.get(key) ?? 0);
  const setValue = (text: string, expectedRevision?: number) => {
    const currentRevision = revisions.get(key) ?? 0;
    // A send that finishes after navigation or clear-and-retype must not erase a newer draft.
    if (expectedRevision !== undefined && currentRevision !== expectedRevision) return;
    if (!text && expectedRevision === undefined && drafts.get(key) !== value) return;
    if (text) drafts.set(key, text);
    else drafts.delete(key);
    revisions.set(key, currentRevision + 1);
    listeners.forEach(notify => notify());
  };
  return [value, setValue, revision] as const;
}
