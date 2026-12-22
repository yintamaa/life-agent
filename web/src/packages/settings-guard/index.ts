// Host-independent settings state guards: true dirty diffing, monotonic request
// sequencing, tab-memory in-flight tasks, and fail-safe local preference storage.

export interface DirtyResult {
  dirty: Record<string, string>;
  count: number;
}

/**
 * Compare a base key-value map against user draft overrides.
 * Reverting a field back to its base value clears it from the dirty set.
 */
export function diffSettings(
  base: Readonly<Record<string, string>>,
  draft: Readonly<Record<string, string>>,
): DirtyResult {
  const dirty: Record<string, string> = {};
  let count = 0;
  for (const key of Object.keys(base)) {
    const next = draft[key];
    if (next !== undefined && next !== base[key]) {
      dirty[key] = next;
      count++;
    }
  }
  return { dirty, count };
}

export interface RequestGate {
  beginRead: () => number;
  isLatestRead: (ticket: number) => boolean;
  invalidateReads: () => void;
  beginWrite: (action: string) => boolean;
  endWrite: () => void;
  currentWrite: () => string;
}

/** Monotonic read ticket paired with a synchronous write lock. */
export function createRequestGate(): RequestGate {
  let readSeq = 0;
  let activeWrite = "";
  return {
    beginRead: () => ++readSeq,
    isLatestRead: (ticket: number) => ticket === readSeq,
    invalidateReads: () => { readSeq++; },
    beginWrite: (action: string) => {
      if (activeWrite) return false;
      activeWrite = action;
      return true;
    },
    endWrite: () => { activeWrite = ""; },
    currentWrite: () => activeWrite,
  };
}

export interface SettingsTaskState<T> {
  data?: T;
  inFlightAction: string;
  pendingPatch?: Partial<T>;
  readError: string;
  writeError: string;
  updatedAt: number;
}

export interface SettingsTaskStore<T> {
  snapshot: () => SettingsTaskState<T>;
  subscribe: (listener: () => void) => () => void;
  setData: (data: T) => void;
  setReadError: (message: string) => void;
  clearReadError: () => void;
  clearWriteError: () => void;
  runWrite: (
    action: string,
    patch: Partial<T> | undefined,
    task: () => Promise<T | void>,
  ) => Promise<{ ok: boolean; skipped?: boolean; data?: T; error?: string }>;
}

/**
 * Tab-memory store for cross-entry settings operations.
 * Keeps in-flight locks and outcomes alive even if a modal is closed on slow networks.
 */
export function createSettingsTaskStore<T>(): SettingsTaskStore<T> {
  let state: SettingsTaskState<T> = {
    inFlightAction: "",
    readError: "",
    writeError: "",
    updatedAt: 0,
  };
  let writing = false;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const fn of listeners) fn();
  };
  const patchState = (next: Partial<SettingsTaskState<T>>) => {
    state = { ...state, ...next };
    emit();
  };

  return {
    snapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setData: (data: T) => {
      patchState({ data, readError: "", updatedAt: Date.now() });
    },
    setReadError: (message: string) => {
      patchState({ readError: message });
    },
    clearReadError: () => {
      if (state.readError) patchState({ readError: "" });
    },
    clearWriteError: () => {
      if (state.writeError) patchState({ writeError: "" });
    },
    runWrite: async (action, pendingPatch, task) => {
      if (writing) return { ok: false, skipped: true };
      writing = true;
      patchState({ inFlightAction: action, pendingPatch, writeError: "" });
      try {
        const result = await task();
        writing = false;
        patchState({
          data: result !== undefined ? result : state.data,
          inFlightAction: "",
          pendingPatch: undefined,
          writeError: "",
          updatedAt: Date.now(),
        });
        return { ok: true, data: result !== undefined ? result : state.data };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        writing = false;
        patchState({
          inFlightAction: "",
          pendingPatch: undefined,
          writeError: message,
        });
        return { ok: false, error: message };
      }
    },
  };
}

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
}

export type PersistenceStatus = "persisted" | "unconfirmed";

export interface SafePrefSnapshot<T extends Record<keyof T, boolean>> {
  /** User's desired preference values. */
  desired: T;
  /**
   * Effective preference values safe for outbound side effects.
   * Any key listed in `protectedKeys` is forced `false` whenever
   * `persistence !== "persisted"`.
   */
  effective: T;
  persistence: PersistenceStatus;
  saveFailed: boolean;
  failureCount: number;
  externalChanged: boolean;
  pausedProtected: boolean;
}

export interface SafePrefStoreOptions<T extends Record<keyof T, boolean>> {
  storageKey: string;
  defaults: T;
  parse: (raw: unknown) => T;
  protectedKeys?: readonly (keyof T)[];
  blockFlagKey?: string;
  storage?: StorageLike | null;
  session?: StorageLike | null;
}

export interface SafePrefStore<T extends Record<keyof T, boolean>> {
  snapshot: () => SafePrefSnapshot<T>;
  subscribe: (listener: () => void) => () => void;
  update: (next: T) => boolean;
  retrySave: () => boolean;
  receiveStorage: (rawValue: string | null) => boolean;
  acceptExternal: () => void;
  isDefault: () => boolean;
}

function defaultStorage(): StorageLike | null {
  try { return typeof localStorage !== "undefined" ? localStorage : null; }
  catch { return null; }
}

function defaultSession(): StorageLike | null {
  try { return typeof sessionStorage !== "undefined" ? sessionStorage : null; }
  catch { return null; }
}

/**
 * Shared local preference store with fail-safe protection for irreversible
 * outbound flags (such as Feishu read receipts):
 * - If persistence cannot be confirmed (write failure, storage probe failure,
 *   or a same-tab reload after a failed disable), protected keys are paused
 *   (`false`) in `effective` so outbound calls never fire unexpectedly.
 * - While local state is unconfirmed, cross-tab `storage` events never silently
 *   overwrite the user's local choice; instead `externalChanged` is flagged.
 */
export function createSafePrefStore<T extends Record<keyof T, boolean>>(
  options: SafePrefStoreOptions<T>,
): SafePrefStore<T> {
  const protectedKeys = options.protectedKeys ?? [];
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  const session = options.session === undefined ? defaultSession() : options.session;
  const listeners = new Set<() => void>();

  const parseRaw = (raw: string | null): { value: T; parseFailed: boolean } => {
    if (!raw) return { value: { ...options.defaults }, parseFailed: false };
    try {
      return { value: options.parse(JSON.parse(raw)), parseFailed: false };
    } catch {
      return { value: { ...options.defaults }, parseFailed: true };
    }
  };

  const pauseProtected = (value: T): { effective: T; paused: boolean } => {
    if (!protectedKeys.length) return { effective: { ...value }, paused: false };
    const effective = { ...value };
    let paused = false;
    for (const key of protectedKeys) {
      if (effective[key]) {
        effective[key] = false as T[keyof T];
        paused = true;
      }
    }
    return { effective, paused };
  };

  const setBlockFlag = (blocked: boolean) => {
    if (!options.blockFlagKey || !session) return;
    try {
      if (blocked) session.setItem(options.blockFlagKey, "1");
      else if (session.removeItem) session.removeItem(options.blockFlagKey);
      else session.setItem(options.blockFlagKey, "");
    } catch { /* Session storage may also be restricted; in-memory state still guards this tab. */ }
  };

  const hasBlockFlag = (): boolean => {
    if (!options.blockFlagKey || !session) return false;
    try { return session.getItem(options.blockFlagKey) === "1"; }
    catch { return false; }
  };

  const init = (): SafePrefSnapshot<T> => {
    let raw: string | null = null;
    let readFailed = false;
    try {
      raw = storage ? storage.getItem(options.storageKey) : null;
    } catch {
      readFailed = true;
    }
    const { value } = parseRaw(raw);
    const blockedAfterReload = hasBlockFlag();

    if (blockedAfterReload) {
      const desired = { ...value };
      for (const key of protectedKeys) desired[key] = false as T[keyof T];
      const { effective } = pauseProtected(desired);
      return {
        desired,
        effective,
        persistence: "unconfirmed",
        saveFailed: true,
        failureCount: 1,
        externalChanged: false,
        pausedProtected: protectedKeys.some(key => value[key]),
      };
    }

    const hasProtectedEnabled = protectedKeys.some(key => value[key]);
    if (readFailed) {
      const { effective, paused } = pauseProtected(value);
      return {
        desired: value,
        effective,
        persistence: "unconfirmed",
        saveFailed: hasProtectedEnabled,
        failureCount: hasProtectedEnabled ? 1 : 0,
        externalChanged: false,
        pausedProtected: paused,
      };
    }

    // If any irreversible outbound key is stored as enabled, verify storage is
    // actually writable now so a subsequent disable won't silently fail on reload.
    if (hasProtectedEnabled) {
      let writable = false;
      if (storage) {
        try {
          storage.setItem(options.storageKey, raw ?? JSON.stringify(value));
          writable = true;
        } catch {
          writable = false;
        }
      }
      if (!writable) {
        const { effective, paused } = pauseProtected(value);
        return {
          desired: value,
          effective,
          persistence: "unconfirmed",
          saveFailed: true,
          failureCount: 1,
          externalChanged: false,
          pausedProtected: paused,
        };
      }
    }

    return {
      desired: value,
      effective: { ...value },
      persistence: "persisted",
      saveFailed: false,
      failureCount: 0,
      externalChanged: false,
      pausedProtected: false,
    };
  };

  let state: SafePrefSnapshot<T> = init();

  const emit = () => {
    for (const fn of listeners) fn();
  };

  const persist = (next: T, keepFailureCount = false): boolean => {
    let ok = false;
    if (storage) {
      try {
        storage.setItem(options.storageKey, JSON.stringify(next));
        ok = true;
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setBlockFlag(false);
      state = {
        desired: { ...next },
        effective: { ...next },
        persistence: "persisted",
        saveFailed: false,
        failureCount: 0,
        externalChanged: false,
        pausedProtected: false,
      };
      emit();
      return true;
    }

    const disablingProtected = protectedKeys.some(key => !next[key] && (state.desired[key] || state.effective[key] || hasBlockFlag()));
    if (disablingProtected || protectedKeys.some(key => !next[key])) {
      setBlockFlag(true);
    }
    const { effective, paused } = pauseProtected(next);
    state = {
      desired: { ...next },
      effective,
      persistence: "unconfirmed",
      saveFailed: true,
      failureCount: keepFailureCount ? state.failureCount + 1 : Math.max(1, state.failureCount + 1),
      externalChanged: state.externalChanged,
      pausedProtected: paused || state.pausedProtected,
    };
    emit();
    return false;
  };

  return {
    snapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    update: (next: T) => persist(next, false),
    retrySave: () => persist(state.desired, true),
    receiveStorage: (rawValue: string | null) => {
      if (state.persistence !== "persisted") {
        if (!state.externalChanged) {
          state = { ...state, externalChanged: true };
          emit();
        }
        return false;
      }
      const { value } = parseRaw(rawValue);
      const hasProtectedEnabled = protectedKeys.some(key => value[key]);
      if (hasProtectedEnabled) {
        let writable = false;
        if (storage) {
          try {
            storage.setItem(options.storageKey, rawValue ?? JSON.stringify(value));
            writable = true;
          } catch {
            writable = false;
          }
        }
        if (!writable) {
          const { effective, paused } = pauseProtected(value);
          state = {
            desired: value,
            effective,
            persistence: "unconfirmed",
            saveFailed: true,
            failureCount: state.failureCount + 1,
            externalChanged: false,
            pausedProtected: paused,
          };
          emit();
          return false;
        }
      }
      state = {
        desired: value,
        effective: { ...value },
        persistence: "persisted",
        saveFailed: false,
        failureCount: 0,
        externalChanged: false,
        pausedProtected: false,
      };
      emit();
      return true;
    },
    acceptExternal: () => {
      let raw: string | null = null;
      try { raw = storage ? storage.getItem(options.storageKey) : null; }
      catch { return; }
      const { value } = parseRaw(raw);
      setBlockFlag(false);
      state = { ...state, persistence: "persisted", externalChanged: false };
      persist(value, false);
    },
    isDefault: () => {
      for (const key of Object.keys(options.defaults) as (keyof T)[]) {
        if (state.desired[key] !== options.defaults[key]) return false;
      }
      return true;
    },
  };
}
