// A draft is editable content. Never restore a send, approval or attachment.
// The host supplies the destination, a private namespace and optional storage.
export type Draft = Readonly<{
  text: string;
  fields: Readonly<Record<string, string>>;
  retryKey?: string;
}>;
const empty: Draft = { text: "", fields: {} };
type StoragePort = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Options = { storage?: () => StoragePort; namespace?: string; maxAge?: number };

export function createDrafts({ storage, namespace = "drafts", maxAge = 86400000 }: Options = {}) {
  const entries = new Map<string, Draft & { updated: number }>();
  const listeners = new Set<() => void>();
  const read = (key: string): Draft => entries.get(key) ?? empty;
  let limited = false;
  function persist() {
    if (!storage) return;
    try {
      const db = storage();
      const cutoff = Date.now() - maxAge;
      const current = [...entries].filter(([, value]) => value.updated > cutoff);
      if (current.length) db.setItem(namespace, JSON.stringify(current));
      else db.removeItem(namespace);
      limited = false;
    } catch {
      // A stale copy is especially dangerous after a successful send.
      try { storage().removeItem(namespace); } catch { /* Storage is blocked. */ }
      limited = true;
    }
  }

  if (storage) {
    try {
      const raw = storage().getItem(namespace);
      if (raw) {
        const saved: unknown = JSON.parse(raw);
        if (!Array.isArray(saved)) throw Error();
        const now = Date.now();
        for (const item of saved) {
          if (!Array.isArray(item)) continue;
          const [key, value] = item;
          if (typeof key !== "string" || typeof value?.text !== "string" || !value.text ||
              !Number.isFinite(value.updated) || value.updated > now || now - value.updated >= maxAge ||
              !value.fields || typeof value.fields !== "object" || Array.isArray(value.fields) ||
              !Object.values(value.fields).every(field => typeof field === "string")) continue;
          entries.set(key, { text: value.text, fields: value.fields, updated: value.updated,
            retryKey: typeof value.retryKey === "string" ? value.retryKey : undefined });
        }
        if (saved.length !== entries.size) persist();
      }
    } catch {
      try { storage().removeItem(namespace); } catch { /* Warn if writing also fails. */ }
    }
  }

  // Navigation only needs the most recent non-empty keys, not every keystroke.
  let keys = [...entries].filter(([, draft]) => draft.text.trim()).map(([key]) => key).reverse();

  // Compare snapshots, not text. Deleting and retyping the same words is a new edit.
  function replace(key: string, before: Draft, next: Draft) {
    if (read(key) !== before) return false;
    entries.delete(key);
    if (next.text) entries.set(key, { text: next.text, fields: { ...next.fields }, retryKey: next.retryKey, updated: Date.now() });
    if (next.text.trim()) {
      if (keys[0] !== key) keys = [key, ...keys.filter(item => item !== key)];
    } else if (keys.includes(key)) keys = keys.filter(item => item !== key);
    persist();
    listeners.forEach(notify => notify());
    return true;
  }
  return {
    read, replace,
    keys: (): readonly string[] => keys,
    clear: (key: string, before: Draft) => replace(key, before, empty),
    limited: () => limited && entries.size > 0,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
  };
}
