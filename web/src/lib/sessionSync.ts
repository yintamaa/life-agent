import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { api, ApiError, subscribe } from "../api";
import { appendMemoryEvents } from "../packages/memory";
import { coalesce, createReadRecovery, createSessionCache, observeTail } from "../packages/session-sync";
import type { OutsideSession, Task, TaskEvent } from "../types";
import { outsideKey, parseOutsideKey } from "./agents";
import { isLive } from "./task";

// The node returns the tail on the first read, then pages of 400. The Hub
// starts at the beginning of a task and returns 500 events per request.
const cache = createSessionCache<TaskEvent>({
  read(key, after, signal) {
    const ext = parseOutsideKey(key);
    return ext ? api.outsideEvents(ext.node, ext.id, after, signal) : api.taskEvents(key, after, 500, signal);
  },
  pageSize: key => parseOutsideKey(key) ? 400 : 500,
  append: appendMemoryEvents,
  mask(events) {
    if (!events.some(e => e.payload.included?.some(ref => ref.title) || (e.payload.memory?.id && !e.payload.memory_changed))) return events;
    return events.map(e => {
      if (!e.payload.included && !e.payload.memory?.id) return e;
      return { ...e, payload: { ...e.payload, memory_changed: true,
        included: e.payload.included?.map(ref => ({ ...ref, title: undefined })) } };
    });
  },
  revoked: e => e instanceof ApiError && (e.status === 401 || e.status === 403),
});

export function useSessionSync(tasks: Task[], outside: OutsideSession[] | null) {
  useEffect(() => {
    // Only sessions opened by the user have entries. A list refresh never
    // creates subscriptions to unseen histories.
    for (const t of tasks) cache.activity(t.id, isLive(t.status));
  }, [tasks]);
  useEffect(() => {
    for (const o of outside ?? []) cache.activity(outsideKey(o), o.state === "working" || o.state === "needs", o.state === "stopped");
  }, [outside]);

  useEffect(() => {
    const stop = subscribe(source => {
      if (source === "knowledge") cache.invalidateLabels();
      else if (!source) cache.refreshAll();
      else if (source === "tasks") cache.refreshAll(key => !parseOutsideKey(key));
      else if (source === "outside") cache.refreshAll(key => !!parseOutsideKey(key));
    }, cache.hasWork);
    // A node can append to its local transcript without notifying the Hub.
    const tasks = setInterval(() => cache.refreshAll(key => !parseOutsideKey(key)), 5000);
    const windows = setInterval(() => cache.refreshAll(key => !!parseOutsideKey(key)), 2000);
    return () => { stop(); clearInterval(tasks); clearInterval(windows); };
  }, []);
}

export const refreshTranscript = cache.refresh;
export function useTranscript(key: string, live?: boolean, stopped = false) {
  const watch = useCallback((notify: () => void) => key ? cache.watch(key, notify) : () => {}, [key]);
  const snapshot = useSyncExternalStore(watch, () => cache.snapshot(key));
  useEffect(() => {
    if (key && live !== undefined) cache.activity(key, live, stopped);
  }, [key, live, stopped]);
  return snapshot;
}

const recovery = createReadRecovery();
export const reportHubRead = recovery.report;
export function useRetryOnReconnect(failed: boolean, read: () => void) {
  useLayoutEffect(() => failed ? recovery.watch(read) : undefined, [failed, read]);
}

// Task controls and assistant status have separate freshness requirements
// from the transcript. A slow status read must not delay transcript updates.
export function useStatusRead(read: (signal: AbortSignal) => Promise<void>) {
  const latest = useRef(read);
  latest.current = read;
  const current = useRef<AbortController>();
  const mounted = useRef(false);
  const load = useMemo(() => coalesce(async () => {
    if (!mounted.current) return;
    const controller = new AbortController();
    current.current = controller;
    const timer = setTimeout(() => controller.abort(new DOMException("Timeout", "TimeoutError")), 15_000);
    try { await latest.current(controller.signal); }
    finally { clearTimeout(timer); }
  }), []);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; current.current?.abort(); };
  }, []);
  return load;
}

export function useFollowTail(changes: readonly unknown[], threshold = 80) {
  const follow = useRef(true);
  const attached = useRef<ReturnType<typeof observeTail>>();
  const scroller = useCallback((el: HTMLDivElement | null) => {
    attached.current?.disconnect();
    attached.current = el ? observeTail(el, follow, threshold) : undefined;
  }, [threshold]);
  useLayoutEffect(() => { attached.current?.align(); }, changes);
  return { scroller, follow };
}
