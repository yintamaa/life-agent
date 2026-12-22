import { useRef, useSyncExternalStore } from "react";

// Text stays in this tab's memory only. Never put conversation content in URLs or storage.
export const ASSISTANT_MAIN_PREFIX = "assistant-main:";
const MAX_OTHER_DRAFTS = 10;

type Entry = { text: string; version: number; seq: number };
export type DraftItem = { key: string; id: string; text: string; version: number };

const drafts = new Map<string, Entry>();
const tabMemory = new Map<string, unknown>();
const listeners = new Set<() => void>();
let nextVersion = 1;
let nextSeq = 1;
let evictedCount = 0;

function emit() {
  listeners.forEach(notify => notify());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function prunePrefixed(prefix: string, keepKey: string) {
  const rows: Array<[string, Entry]> = [];
  for (const [k, v] of drafts.entries()) {
    if (k.startsWith(prefix) && k !== keepKey && v.text.trim()) rows.push([k, v]);
  }
  if (rows.length <= MAX_OTHER_DRAFTS) return;
  rows.sort((a, b) => a[1].seq - b[1].seq);
  const drop = rows.length - MAX_OTHER_DRAFTS;
  for (let i = 0; i < drop; i++) {
    drafts.delete(rows[i][0]);
    evictedCount++;
  }
}

export function getDraftSnapshot(key: string): { text: string; version: number } | undefined {
  const entry = drafts.get(key);
  return entry ? { text: entry.text, version: entry.version } : undefined;
}

export function setDraftValue(key: string, text: string) {
  const prev = drafts.get(key);
  if (text) {
    if (prev && prev.text === text) return;
    drafts.set(key, { text, version: nextVersion++, seq: nextSeq++ });
    if (key.startsWith(ASSISTANT_MAIN_PREFIX)) prunePrefixed(ASSISTANT_MAIN_PREFIX, key);
  } else {
    if (!prev) return;
    drafts.delete(key);
  }
  emit();
}

export function clearDraft(key: string) {
  if (!drafts.delete(key)) return;
  emit();
}

export function clearDraftIfVersion(key: string, version: number): boolean {
  const cur = drafts.get(key);
  if (!cur || cur.version !== version) return false;
  drafts.delete(key);
  emit();
  return true;
}

/** Atomically move a non-empty draft only when the destination is empty. */
export function moveDraftIfEmpty(fromKey: string, toKey: string): boolean {
  if (fromKey === toKey) return false;
  const from = drafts.get(fromKey);
  if (!from || !from.text.trim()) return false;
  const to = drafts.get(toKey);
  if (to && to.text.trim()) return false;
  drafts.set(toKey, { text: from.text, version: nextVersion++, seq: nextSeq++ });
  drafts.delete(fromKey);
  emit();
  return true;
}

/** Explicitly append a non-empty draft to destination text and remove the source. */
export function appendDraft(fromKey: string, toKey: string): boolean {
  if (fromKey === toKey) return false;
  const from = drafts.get(fromKey);
  if (!from || !from.text.trim()) return false;
  const to = drafts.get(toKey);
  const merged = to && to.text.trim() ? `${to.text.replace(/\s+$/, "")}\n\n${from.text}` : from.text;
  drafts.set(toKey, { text: merged, version: nextVersion++, seq: nextSeq++ });
  drafts.delete(fromKey);
  emit();
  return true;
}

export function dismissEvictedDrafts() {
  if (!evictedCount) return;
  evictedCount = 0;
  emit();
}

export function useSessionDraft(key: string) {
  const entry = useSyncExternalStore(subscribe, () => drafts.get(key));
  const value = entry?.text ?? "";
  const version = entry?.version;
  const setValue = (text: string) => {
    // A send that finishes after navigation must not erase a newer draft.
    if (!text) {
      if (version === undefined) return;
      clearDraftIfVersion(key, version);
      return;
    }
    setDraftValue(key, text);
  };
  return [value, setValue] as const;
}

type OtherDraftsSnapshot = { items: readonly DraftItem[]; evicted: number };

export function useOtherDrafts(prefix: string, excludeKey: string): OtherDraftsSnapshot {
  const cache = useRef<OtherDraftsSnapshot>({ items: [], evicted: 0 });
  return useSyncExternalStore(subscribe, () => {
    const next: DraftItem[] = [];
    for (const [k, v] of drafts.entries()) {
      if (!k.startsWith(prefix) || k === excludeKey || !v.text.trim()) continue;
      next.push({ key: k, id: k.slice(prefix.length), text: v.text, version: v.version });
    }
    next.sort((a, b) => (drafts.get(b.key)?.seq ?? 0) - (drafts.get(a.key)?.seq ?? 0));
    const prev = cache.current;
    if (
      prev.evicted === evictedCount &&
      prev.items.length === next.length &&
      prev.items.every((item, i) => item.key === next[i].key && item.version === next[i].version)
    ) {
      return prev;
    }
    const updated: OtherDraftsSnapshot = { items: next, evicted: evictedCount };
    cache.current = updated;
    return updated;
  });
}

export function useTabMemory<T>(slot: string) {
  const value = useSyncExternalStore(subscribe, () => tabMemory.get(slot) as T | undefined);
  const setValue = (next: T | undefined) => {
    if (next === undefined) {
      if (!tabMemory.has(slot)) return;
      tabMemory.delete(slot);
    } else {
      if (Object.is(tabMemory.get(slot), next)) return;
      tabMemory.set(slot, next);
    }
    emit();
  };
  return [value, setValue] as const;
}
