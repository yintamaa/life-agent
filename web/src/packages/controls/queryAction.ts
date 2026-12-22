export type QueryActionSnapshot = {
  pending: string | null;
  error: string;
  notice: string;
};

export type QueryActionResult =
  | { ran: false; reason: "busy" | "stale" }
  | { ran: true; ok: true; notice: string }
  | { ran: true; ok: false; error: string };

export type QueryActionOptions = {
  stale?: boolean;
  staleError?: string;
};

export type QueryActionController = {
  snapshot: () => QueryActionSnapshot;
  subscribe: (listener: () => void) => () => void;
  run: (key: string, task: () => Promise<string | void>, options?: QueryActionOptions) => Promise<QueryActionResult>;
  setNotice: (notice: string) => void;
  clearError: () => void;
  clear: () => void;
};

// Framework-free single-flight mutation guard for query-backed views.
// Blocks duplicate submits and stale-list writes, and keeps error/notice mutually exclusive.
export function createQueryAction(): QueryActionController {
  let state: QueryActionSnapshot = { pending: null, error: "", notice: "" };
  const listeners = new Set<() => void>();

  function emit(next: QueryActionSnapshot) {
    state = next;
    for (const listener of listeners) listener();
  }

  return {
    snapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async run(key, task, options = {}) {
      if (state.pending !== null) return { ran: false, reason: "busy" };
      if (options.stale) {
        emit({ pending: null, error: options.staleError || "当前列表尚未同步，请先重试刷新后再操作", notice: "" });
        return { ran: false, reason: "stale" };
      }
      emit({ pending: key, error: "", notice: "" });
      try {
        const message = await task();
        const notice = typeof message === "string" ? message : "";
        emit({ pending: null, error: "", notice });
        return { ran: true, ok: true, notice };
      } catch (e) {
        const error = (e instanceof Error && e.message) || "操作失败，请稍后重试";
        emit({ pending: null, error, notice: "" });
        return { ran: true, ok: false, error };
      }
    },
    setNotice(notice) {
      emit({ pending: state.pending, error: "", notice });
    },
    clearError() {
      if (!state.error) return;
      emit({ pending: state.pending, error: "", notice: state.notice });
    },
    clear() {
      if (!state.error && !state.notice) return;
      emit({ pending: state.pending, error: "", notice: "" });
    },
  };
}
