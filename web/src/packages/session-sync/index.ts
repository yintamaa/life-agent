// Invalidations are hints, not a reason to throw away a slow response.
// One trailing read covers every hint received during the current read.
export function coalesce(read: () => Promise<void>) {
  let pending = false;
  let running: Promise<void> | undefined;
  return function refresh() {
    pending = true;
    return running ??= (async () => {
      try {
        while (pending) {
          pending = false;
          await read();
        }
      } finally { running = undefined; }
    })();
  };
}

type Snapshot<E> = { events: E[]; loaded: boolean; error?: unknown };
type Source<E> = {
  read: (key: string, after: number, signal: AbortSignal) => Promise<E[]>;
  pageSize: (key: string) => number;
  append: (previous: E[], incoming: E[]) => E[];
  revoked: (error: unknown) => boolean;
  // Remove server-derived labels and actions that can expire independently.
  mask?: (events: E[]) => E[];
};

// The cache belongs to one workbench, not the currently mounted panel.
// Never persist transcripts or use a cursor shared between different keys.
export function createSessionCache<E extends { seq: number }>(source: Source<E>, capacity = 6) {
  const empty: Snapshot<E> = { events: [], loaded: false };
  const sessions = new Map<string, ReturnType<typeof create>>();

  function create(key: string) {
    const listeners = new Set<() => void>();
    const entry = {
      data: empty, listeners, live: false, stopped: false, recheck: false, controller: new AbortController(),
      mask() {
        if (!source.mask) return;
        const events = source.mask(entry.data.events);
        if (events === entry.data.events) return;
        entry.data = { ...entry.data, events };
        entry.recheck = true;
        listeners.forEach(notify => notify());
      },
      refresh: coalesce(async () => {
        if (sessions.get(key) !== entry) return;
        const original = entry.data;
        const recheck = entry.recheck && listeners.size > 0;
        const previous = recheck ? [] : original.events;
        let after = previous[previous.length - 1]?.seq ?? 0;
        const incoming: E[] = [];
        let error: unknown;
        try {
          for (;;) {
            const controller = entry.controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 15_000);
            let page: E[];
            try { page = await source.read(key, after, controller.signal); }
            finally { clearTimeout(timer); }
            if (sessions.get(key) !== entry) return;
            const cursor = after;
            for (const event of page) {
              if (event.seq <= after) continue;
              incoming.push(event);
              after = event.seq;
            }
            if (page.length < source.pageSize(key) || cursor === after) break;
          }
        } catch (reason) { error = reason; }

        if (sessions.get(key) !== entry) return;
        if (error && source.revoked(error)) {
          entry.live = false;
          entry.recheck = false;
          entry.data = { events: [], loaded: true, error };
        } else {
          if (entry.data !== original) return; // invalidated while in flight
          if (!recheck && !incoming.length && entry.data.loaded && !error && !entry.data.error) return;
          // Publish once per catch-up, including completed pages on a later failure.
          const events = recheck && error ? original.events : incoming.length ? source.append(previous, incoming) : previous;
          if (recheck && !error) entry.recheck = false;
          entry.data = { events, loaded: true, error };
          if (!listeners.size) entry.mask();
        }
        listeners.forEach(notify => notify());
      }),
    };
    return entry;
  }

  function trim() {
    // Prefer to drop finished sessions. Never evict a mounted detail or preview.
    for (const live of [false, true]) {
      for (const [key, entry] of sessions) {
        if (sessions.size <= capacity) return;
        if (entry.listeners.size || entry.live !== live) continue;
        sessions.delete(key);
        entry.controller.abort();
      }
    }
  }

  return {
    snapshot: (key: string) => sessions.get(key)?.data ?? empty,
    watch(key: string, notify: () => void) {
      const entry = sessions.get(key) ?? create(key);
      sessions.delete(key);
      sessions.set(key, entry);
      entry.listeners.add(notify);
      trim();
      void entry.refresh();
      return () => {
        entry.listeners.delete(notify);
        if (!entry.listeners.size) entry.mask();
        trim();
      };
    },
    activity(key: string, live: boolean, stopped = false) {
      const entry = sessions.get(key);
      if (!entry || (entry.live === live && entry.stopped === stopped)) return;
      entry.stopped = stopped;
      entry.live = live;
      // A final result can arrive with the transition to idle.
      if (!entry.listeners.size || !live) void entry.refresh();
    },
    invalidateLabels() {
      for (const entry of sessions.values()) {
        entry.mask();
        if (entry.recheck && entry.listeners.size) void entry.refresh();
      }
    },
    refresh: (key: string) => sessions.get(key)?.refresh(),
    hasWork: () => Array.from(sessions.values()).some(entry => !entry.stopped && (entry.listeners.size || entry.live)),
    refreshAll(matches?: (key: string) => boolean) {
      for (const [key, entry] of sessions) {
        if (matches && !matches(key)) continue;
        const retry = entry.data.error && !source.revoked(entry.data.error);
        if ((!entry.stopped && (entry.listeners.size || entry.live)) || retry) void entry.refresh();
      }
    },
  };
}

// A mobile tab can hide a mounted thread with display:none. New rows then
// have no measurable height, and revealing them need not change the data.
export function observeTail(el: HTMLElement, follow: { current: boolean }, threshold: number) {
  const doc = el.ownerDocument;
  function align() {
    if (follow.current && !doc.hidden && el.clientHeight) el.scrollTop = el.scrollHeight;
  }
  function onScroll() {
    if (doc.hidden || !el.clientHeight) return;
    follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < threshold;
  }
  const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(align) : undefined;
  observer?.observe(el);
  doc.addEventListener("visibilitychange", align);
  el.addEventListener("scroll", onScroll);
  return {
    align,
    disconnect() {
      observer?.disconnect();
      doc.removeEventListener("visibilitychange", align);
      el.removeEventListener("scroll", onScroll);
    },
  };
}
