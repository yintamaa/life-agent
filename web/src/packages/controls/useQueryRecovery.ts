import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

type Snapshot<T> = { key: string | null; data?: T; error?: string; failures?: number; busy: boolean };

// The key includes every filter and the page. A stable reader receives that exact key.
export function useQueryRecovery<T>(key: string | null, read: (key: string, signal: AbortSignal) => Promise<T>,
  delay: number, pollDelay: (data: T) => number) {
  const [snapshot, set] = useState<Snapshot<T>>({ key, busy: true });
  const state: Snapshot<T> = snapshot.key === key ? snapshot : { key, busy: true };
  const [last, remember] = useState<T>();
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const active = useRef<AbortController>();
  const run = useCallback(async (replace = false) => {
    if (key === null || (active.current && !replace)) return;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    set(old => ({ ...old, busy: true }));
    try {
      const data = await read(key, controller.signal);
      if (controller.signal.aborted) return;
      if (button.current === document.activeElement) input.current?.focus();
      remember(data);
      set({ key, data, busy: false });
    } catch (e) {
      if (!controller.signal.aborted) set(old => ({ ...old, busy: false,
        failures: (old.failures ?? 0) + 1,
        error: (e instanceof Error && e.message) || "请检查连接" }));
    } finally {
      if (active.current === controller) active.current = undefined;
    }
  }, [key, read]);

  const refresh = useRef<() => void>();
  useLayoutEffect(() => {
    set({ key, busy: true });
    if (key === null) return;
    const timer = setTimeout(() => void run(), delay);
    refresh.current = () => { clearTimeout(timer); void run(true); };
    return () => {
      clearTimeout(timer);
      refresh.current = undefined;
      active.current?.abort();
      active.current = undefined;
    };
  }, [run, delay, key]);

  const interval = state.data && !state.busy && !state.error ? pollDelay(state.data) : 0;
  useEffect(() => {
    if (!interval) return;
    const timer = setInterval(() => { if (!document.hidden) void run(); }, interval);
    return () => clearInterval(timer);
  }, [interval, run]);

  return { ...state, last, input, button, retry: () => run(), refresh: () => refresh.current?.() };
}
