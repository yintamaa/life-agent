export type ConfigField = {
  key: string;
  label: string;
  hint: string;
  group: string;
  value: string;
  pending?: boolean;
  kind: "bool" | "list" | "patterns" | "duration" | "number" | "limit";
};

export type ConfigSnapshot = { version: string; fields: ConfigField[] };
export type ConfigChange = { version: string; values: Record<string, string> };

export type ConfigConflict = {
  key: string;
  label: string;
  base: string;
  server: string;
  local: string;
};

export type ReconcileResult = {
  draft: Record<string, string>;
  conflicts: Record<string, ConfigConflict>;
  synced: boolean;
};

export type StoredConfigDraft = {
  version: string;
  base: Record<string, string>;
  draft: Record<string, string>;
};

export function configChanges(snapshot: ConfigSnapshot, draft: Record<string, string>): ConfigChange {
  const values: Record<string, string> = {};
  for (const field of snapshot.fields) {
    const next = draft[field.key];
    if (next !== undefined && next !== field.value) values[field.key] = next;
  }
  return { version: snapshot.version, values };
}

export function baseValuesOf(snapshot: ConfigSnapshot): Record<string, string> {
  const base: Record<string, string> = {};
  for (const field of snapshot.fields) base[field.key] = field.value;
  return base;
}

/**
 * Reconcile unsaved local edits against a newer server snapshot.
 * Non-conflicting edits are preserved; fields changed on both sides require explicit resolution.
 */
export function reconcileConfigSnapshot(
  next: ConfigSnapshot,
  savedBase: Record<string, string>,
  draft: Record<string, string>,
): ReconcileResult {
  const nextDraft: Record<string, string> = {};
  const conflicts: Record<string, ConfigConflict> = {};
  let hadDraft = false;
  for (const field of next.fields) {
    const local = draft[field.key];
    if (local === undefined) continue;
    hadDraft = true;
    if (local === field.value) continue;
    const base = savedBase[field.key];
    if (base !== undefined && base !== field.value) {
      conflicts[field.key] = {
        key: field.key,
        label: field.label,
        base,
        server: field.value,
        local,
      };
    }
    nextDraft[field.key] = local;
  }
  return {
    draft: nextDraft,
    conflicts,
    synced: hadDraft && Object.keys(nextDraft).length === 0,
  };
}

export function resolveConfigConflict(
  draft: Record<string, string>,
  conflicts: Record<string, ConfigConflict>,
  key: string,
  choice: "local" | "server",
): { draft: Record<string, string>; conflicts: Record<string, ConfigConflict> } {
  const nextConflicts = { ...conflicts };
  delete nextConflicts[key];
  if (choice === "server") {
    const nextDraft = { ...draft };
    delete nextDraft[key];
    return { draft: nextDraft, conflicts: nextConflicts };
  }
  return { draft: { ...draft }, conflicts: nextConflicts };
}

export type ConfigDraftStore = {
  read: () => StoredConfigDraft | undefined;
  write: (snapshot: ConfigSnapshot, draft: Record<string, string>) => void;
  clear: () => void;
};

/** Tab-scoped in-memory draft store; survives SPA route switches, never outlives discard/save/reload. */
export function createConfigDraftStore(): ConfigDraftStore {
  let stored: StoredConfigDraft | undefined;
  return {
    read: () => stored ? {
      version: stored.version,
      base: { ...stored.base },
      draft: { ...stored.draft },
    } : undefined,
    write(snapshot, draft) {
      const diff = configChanges(snapshot, draft);
      if (!Object.keys(diff.values).length) {
        stored = undefined;
        return;
      }
      const base: Record<string, string> = {};
      for (const field of snapshot.fields) {
        if (field.key in diff.values) base[field.key] = field.value;
      }
      stored = { version: snapshot.version, base, draft: { ...diff.values } };
    },
    clear() {
      stored = undefined;
    },
  };
}

export const defaultConfigDraftStore = createConfigDraftStore();
