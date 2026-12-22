export type KnowledgeDraftFields = {
  title: string;
  kind: string;
  project: string;
  body: string;
  source: string;
};

export type KnowledgeMatch = {
  id: string;
  title: string;
  kind: string;
  project: string;
  body: string;
  source: string;
  updated?: number;
  exact: boolean;
};

export type KnowledgeConflictLatest = {
  id: string;
  title: string;
  kind: string;
  project: string;
  body: string;
  source: string;
  updated: number;
};

export type KnowledgeDraftStatus = "editing" | "uncertain" | "conflict";

export type KnowledgeDraftRecord = {
  key: string;
  entryId?: string;
  entryUpdated?: number;
  base: KnowledgeDraftFields;
  draft: KnowledgeDraftFields;
  status: KnowledgeDraftStatus;
  error: string;
  startedAt?: number;
  checked: boolean;
  candidates: KnowledgeMatch[];
  checkError: string;
  latest?: KnowledgeConflictLatest;
  confirmDuplicate: boolean;
};

export type KnowledgeDraftStore = {
  version: () => number;
  get: (key: string) => KnowledgeDraftRecord | undefined;
  has: (key: string) => boolean;
  subscribe: (listener: () => void) => () => void;
  open: (key: string, initial: KnowledgeDraftFields, meta?: { id?: string; updated?: number }) => {
    record: KnowledgeDraftRecord;
    restored: boolean;
  };
  edit: (key: string, patch: Partial<KnowledgeDraftFields>) => KnowledgeDraftRecord | undefined;
  markDefiniteError: (key: string, error: string) => KnowledgeDraftRecord | undefined;
  markUncertain: (key: string, error: string, startedAt?: number) => KnowledgeDraftRecord | undefined;
  recordCandidates: (key: string, candidates: KnowledgeMatch[], checkError?: string) => KnowledgeDraftRecord | undefined;
  setConfirmDuplicate: (key: string, confirmed: boolean) => KnowledgeDraftRecord | undefined;
  resumeEditing: (key: string) => KnowledgeDraftRecord | undefined;
  markConflict: (key: string, error: string) => KnowledgeDraftRecord | undefined;
  recordLatest: (key: string, latest: KnowledgeConflictLatest) => KnowledgeDraftRecord | undefined;
  adoptLatestBaseline: (key: string) => KnowledgeDraftRecord | undefined;
  adoptLatestContent: (key: string) => KnowledgeDraftRecord | undefined;
  dismiss: (key: string) => void;
  discard: (key: string) => void;
  clear: (key: string) => void;
};

export function knowledgeDraftKey(entry: { id?: string; source?: string; title?: string }): string {
  if (entry.id) return "entry:" + entry.id;
  const source = (entry.source ?? "").trim();
  const title = (entry.title ?? "").trim().slice(0, 48);
  if (!source && !title) return "new:blank";
  return "new:" + source + "\u0000" + title;
}

export function isKnowledgeDraftDirty(draft: KnowledgeDraftFields, base: KnowledgeDraftFields): boolean {
  return (
    draft.title !== base.title ||
    draft.kind !== base.kind ||
    draft.project !== base.project ||
    draft.body !== base.body ||
    draft.source !== base.source
  );
}

export function isUncertainSaveError(error: unknown): boolean {
  if (error && typeof error === "object" && "status" in error) {
    const status = Number((error as { status?: unknown }).status);
    if (Number.isFinite(status) && status > 0) {
      return status >= 500 || status === 408 || status === 429;
    }
  }
  return true;
}

export function isConflictSaveError(error: unknown): boolean {
  const message = error instanceof Error
    ? error.message
    : (error && typeof error === "object" && "message" in error && typeof (error as { message?: unknown }).message === "string")
      ? (error as { message: string }).message
      : String(error ?? "");
  const status = error && typeof error === "object" && "status" in error
    ? Number((error as { status?: unknown }).status)
    : undefined;
  return (status === 400 || status === 409) && message.includes("记录已变化");
}

const norm = (v: string) => v.trim().replace(/\r\n/g, "\n");

// Never auto-declare a new entry saved: return matching candidates for human verification.
export function findKnowledgeMatches(
  draft: KnowledgeDraftFields,
  items: ReadonlyArray<{ id?: string; title: string; kind: string; project: string; body: string; source: string; updated?: number }>,
): KnowledgeMatch[] {
  const title = norm(draft.title);
  const body = norm(draft.body);
  const project = norm(draft.project);
  const matches: KnowledgeMatch[] = [];
  for (const item of items) {
    if (!item.id) continue;
    const sameTitle = norm(item.title) === title;
    const sameBody = norm(item.body) === body;
    const sameProject = norm(item.project) === project;
    const sameKind = item.kind === draft.kind;
    if (!sameTitle && !sameBody) continue;
    matches.push({
      id: item.id,
      title: item.title,
      kind: item.kind,
      project: item.project,
      body: item.body,
      source: item.source,
      updated: item.updated,
      exact: sameTitle && sameBody && sameProject && sameKind,
    });
  }
  return matches.sort((a, b) => Number(b.exact) - Number(a.exact) || (b.updated ?? 0) - (a.updated ?? 0));
}

// Framework-free tab-memory draft & failure-recovery store for knowledge editors.
export function createKnowledgeDrafts(): KnowledgeDraftStore {
  const records = new Map<string, KnowledgeDraftRecord>();
  const listeners = new Set<() => void>();
  let rev = 0;

  function emit() {
    rev++;
    for (const listener of listeners) listener();
  }

  function put(record: KnowledgeDraftRecord) {
    records.set(record.key, record);
    emit();
    return record;
  }

  return {
    version: () => rev,
    get: (key) => records.get(key),
    has: (key) => {
      const rec = records.get(key);
      if (!rec) return false;
      return rec.status !== "editing" || isKnowledgeDraftDirty(rec.draft, rec.base);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    open(key, initial, meta = {}) {
      const existing = records.get(key);
      if (existing && (existing.status !== "editing" || isKnowledgeDraftDirty(existing.draft, existing.base))) {
        return { record: existing, restored: true };
      }
      const base: KnowledgeDraftFields = { ...initial };
      const fresh: KnowledgeDraftRecord = {
        key,
        entryId: meta.id,
        entryUpdated: meta.updated,
        base,
        draft: { ...base },
        status: "editing",
        error: "",
        checked: false,
        candidates: [],
        checkError: "",
        confirmDuplicate: false,
      };
      records.set(key, fresh);
      return { record: fresh, restored: false };
    },
    edit(key, patch) {
      const rec = records.get(key);
      if (!rec) return undefined;
      return put({ ...rec, draft: { ...rec.draft, ...patch }, error: "" });
    },
    markDefiniteError(key, error) {
      const rec = records.get(key);
      if (!rec) return undefined;
      return put({ ...rec, status: "editing", error, confirmDuplicate: false });
    },
    markUncertain(key, error, startedAt = Date.now()) {
      const rec = records.get(key);
      if (!rec) return undefined;
      return put({
        ...rec,
        status: "uncertain",
        error,
        startedAt,
        checked: false,
        candidates: [],
        checkError: "",
        confirmDuplicate: false,
      });
    },
    recordCandidates(key, candidates, checkError = "") {
      const rec = records.get(key);
      if (!rec) return undefined;
      return put({
        ...rec,
        checked: !checkError,
        candidates: checkError ? rec.candidates : candidates,
        checkError,
        confirmDuplicate: false,
      });
    },
    setConfirmDuplicate(key, confirmed) {
      const rec = records.get(key);
      if (!rec || rec.status !== "uncertain") return rec;
      return put({ ...rec, confirmDuplicate: confirmed });
    },
    resumeEditing(key) {
      const rec = records.get(key);
      if (!rec) return undefined;
      return put({ ...rec, status: "editing", error: "", checkError: "", confirmDuplicate: false });
    },
    markConflict(key, error) {
      const rec = records.get(key);
      if (!rec) return undefined;
      return put({ ...rec, status: "conflict", error, checkError: "", latest: undefined });
    },
    recordLatest(key, latest) {
      const rec = records.get(key);
      if (!rec) return undefined;
      return put({ ...rec, latest, checkError: "" });
    },
    adoptLatestBaseline(key) {
      const rec = records.get(key);
      if (!rec || !rec.latest) return rec;
      return put({
        ...rec,
        entryUpdated: rec.latest.updated,
        status: "editing",
        error: "",
        latest: undefined,
      });
    },
    adoptLatestContent(key) {
      const rec = records.get(key);
      if (!rec || !rec.latest) return rec;
      const base: KnowledgeDraftFields = {
        title: rec.latest.title,
        kind: rec.latest.kind,
        project: rec.latest.project,
        body: rec.latest.body,
        source: rec.latest.source,
      };
      return put({
        ...rec,
        entryUpdated: rec.latest.updated,
        base,
        draft: { ...base },
        status: "editing",
        error: "",
        latest: undefined,
      });
    },
    dismiss(key) {
      const rec = records.get(key);
      if (!rec) return;
      if (rec.status === "editing" && !isKnowledgeDraftDirty(rec.draft, rec.base)) {
        records.delete(key);
        emit();
      }
    },
    discard(key) {
      if (records.delete(key)) emit();
    },
    clear(key) {
      if (records.delete(key)) emit();
    },
  };
}

export type LinkFailure = {
  link: string;
  reason: string;
};

export type LinkDraftState = {
  links: string;
  project: string;
  code: boolean;
  folder: boolean;
  failures: LinkFailure[];
  summary: string;
};

export type LinkDraftStore = {
  snapshot: () => LinkDraftState;
  hasDraft: () => boolean;
  subscribe: (listener: () => void) => () => void;
  update: (patch: Partial<LinkDraftState>) => void;
  applyBatchResult: (added: number, failures: LinkFailure[]) => boolean;
  clear: () => void;
};

const emptyLinkDraft: LinkDraftState = {
  links: "",
  project: "",
  code: false,
  folder: false,
  failures: [],
  summary: "",
};

export function parseLinkLines(raw: string): string[] {
  return [...new Set(raw.split("\n").map((s) => s.trim()).filter(Boolean))];
}

export function isLinkDraftDirty(state: LinkDraftState): boolean {
  return state.links.trim() !== "" || state.project.trim() !== "" || state.failures.length > 0;
}

export function createLinkDraftStore(): LinkDraftStore {
  let state: LinkDraftState = { ...emptyLinkDraft };
  const listeners = new Set<() => void>();

  function emit() {
    for (const listener of listeners) listener();
  }

  return {
    snapshot: () => state,
    hasDraft: () => isLinkDraftDirty(state),
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    update(patch) {
      state = { ...state, ...patch };
      emit();
    },
    applyBatchResult(added, failures) {
      if (!failures.length) {
        state = { ...emptyLinkDraft };
        emit();
        return true;
      }
      state = {
        ...state,
        links: failures.map((f) => f.link).join("\n"),
        failures,
        summary: added > 0
          ? `已添加 ${added} 条，以下 ${failures.length} 条未添加`
          : `${failures.length} 条链接均未添加，请检查每条原因后重试`,
      };
      emit();
      return false;
    },
    clear() {
      state = { ...emptyLinkDraft };
      emit();
    },
  };
}
