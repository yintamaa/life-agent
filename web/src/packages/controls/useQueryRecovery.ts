import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

type Snapshot<T> = {
  key: string | null; data?: T; error?: string; failures?: number; busy: boolean;
  slow?: AbortSignal; retrying?: boolean;
};

export type RetryFocus = {
  trigger?: HTMLElement | null;
  returnFocus?: HTMLElement | null;
};

// The key includes every filter and the page. A stable reader receives that exact key.
export function useQueryRecovery<T>(key: string | null, read: (key: string, signal: AbortSignal) => Promise<T>,
  delay: number, pollDelay: (data: T) => number) {
  const [snapshot, set] = useState<Snapshot<T>>({ key, busy: true });
  const state: Snapshot<T> = snapshot.key === key ? snapshot : { key, busy: true };
  const [last, remember] = useState<T>();
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const active = useRef<AbortController>();
  const waitingDebounce = useRef(false);
  const retryFocus = useRef<RetryFocus | null>(null);
  const pendingFocus = useRef<HTMLElement | null>(null);
  const run = useCallback(async ({ replace = false, retrying = false, poll = false } = {}) => {
    if (key === null || (active.current && !replace)) return;
    waitingDebounce.current = false;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    set(old => ({ ...old, busy: true, slow: undefined, retrying }));
    const { signal } = controller;
    const timer = setTimeout(() => {
      if (active.current !== controller) return;
      if (!poll) {
        set(old => ({ ...old, slow: signal }));
        return;
      }
      // Keep stale results readable, but require a successful retry before library writes.
      controller.abort();
      active.current = undefined;
      set(old => ({ ...old, busy: false, error: "后台刷新超时", failures: (old.failures ?? 0) + 1 }));
    }, poll ? 20000 : 4000);
    const stopTimer = () => clearTimeout(timer);
    signal.addEventListener("abort", stopTimer, { once: true });
    try {
      const data = await read(key, controller.signal);
      if (controller.signal.aborted) return;
      const plan = retryFocus.current;
      retryFocus.current = null;
      if (plan?.trigger && plan.trigger === document.activeElement) {
        pendingFocus.current = plan.returnFocus ?? input.current;
      } else if (button.current === document.activeElement) {
        pendingFocus.current = input.current;
      }
      remember(data);
      set({ key, data, busy: false });
    } catch (e) {
      if (!controller.signal.aborted) set(old => ({ ...old, busy: false, slow: undefined, retrying: false,
        failures: (old.failures ?? 0) + 1,
        error: (e instanceof Error && e.message) || "请检查连接" }));
    } finally {
      stopTimer();
      signal.removeEventListener("abort", stopTimer);
      if (active.current === controller) active.current = undefined;
    }
  }, [key, read]);

  const refresh = useRef<() => void>();
  useLayoutEffect(() => {
    set({ key, busy: true });
    retryFocus.current = null;
    pendingFocus.current = null;
    if (key === null) {
      waitingDebounce.current = false;
      return;
    }
    waitingDebounce.current = true;
    const timer = setTimeout(() => { waitingDebounce.current = false; void run(); }, delay);
    refresh.current = () => { clearTimeout(timer); waitingDebounce.current = false; void run({ replace: true }); };
    return () => {
      clearTimeout(timer);
      waitingDebounce.current = false;
      refresh.current = undefined;
      active.current?.abort();
      active.current = undefined;
    };
  }, [run, delay, key]);

  useLayoutEffect(() => {
    if (state.busy || state.error || !pendingFocus.current) return;
    const target = pendingFocus.current;
    pendingFocus.current = null;
    if (target.isConnected) target.focus();
  }, [state.busy, state.error, state.data]);

  const interval = state.data && !state.busy && !state.error ? pollDelay(state.data) : 0;
  useEffect(() => {
    if (!interval) return;
    const timer = setInterval(() => { if (!document.hidden) void run({ poll: true }); }, interval);
    return () => clearInterval(timer);
  }, [interval, run]);

  function retry(focus?: RetryFocus) {
    // A delayed second click must never replace the new request.
    if (state.slow && active.current?.signal === state.slow) {
      retryFocus.current = focus ?? null;
      return run({ replace: true, retrying: true });
    }
    if (!state.busy) {
      retryFocus.current = focus ?? null;
      return run({ retrying: true });
    }
  }

  function submit() {
    if (key === null) return;
    if (state.error || (state.slow && active.current?.signal === state.slow)) return retry();
    if (waitingDebounce.current && !active.current) refresh.current?.();
  }

  return { ...state, last, input, button, retry, submit, refresh: () => refresh.current?.() };
}
