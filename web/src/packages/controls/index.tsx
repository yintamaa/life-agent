import { useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { MoreHorizontal, Search, X } from "lucide-react";
import { restoreFocusSafely, type FocusableElement } from "./focusRestore";
import "./controls.css";

export function ActionMenu({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const id = useId();
  function close(restore: boolean) {
    if (!ref.current?.open) return;
    ref.current.open = false;
    if (restore) ref.current.querySelector("summary")?.focus();
  }
  useLayoutEffect(() => {
    function outside(event: PointerEvent) {
      if (!ref.current?.contains(event.target as Node)) close(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, []);
  return <details ref={ref} className="action-menu"
    onKeyDown={e => { if (e.key === "Escape" && ref.current?.open) { e.stopPropagation(); close(true); } }}
    onBlur={e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) close(false); }}>
    <summary aria-label={label} aria-controls={id} title={label}><MoreHorizontal size={18}/></summary>
    <div id={id} onClick={e => { if ((e.target as Element).closest("button")) close(true); }}>{children}</div>
  </details>;
}

export function ActionDialog({ title, busy, onDismiss, children, className = "", fallbackFocus }: {
  title: string; busy: boolean; onDismiss: () => void; children: ReactNode; className?: string;
  fallbackFocus?: () => FocusableElement | null | undefined;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const fallbackRef = useRef(fallbackFocus);
  fallbackRef.current = fallbackFocus;
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-initial-focus]")?.focus();
    return () => {
      dialog.close();
      queueMicrotask(() => {
        restoreFocusSafely(
          opener,
          dialog,
          () => fallbackRef.current?.()
            ?? document.querySelector<HTMLElement>('main button[aria-pressed="true"], main button[aria-selected="true"], nav button[aria-current="page"]'),
        );
      });
    };
  }, []);
  return <dialog className={"action-dialog " + className} ref={ref} aria-label={title} aria-busy={busy}
    onKeyDown={e => e.stopPropagation()}
    onCancel={e => { e.preventDefault(); if (!busy) onDismiss(); }}>
    {children}
  </dialog>;
}

export { useQueryRecovery } from "./useQueryRecovery";
export { canReceiveFocus, restoreFocusSafely } from "./focusRestore";

export function QueryField({ input, label, placeholder, value, onChange, className }: {
  input: RefObject<HTMLInputElement>; label: string; placeholder: string; value: string;
  onChange: (value: string) => void; className?: string;
}) {
  return <div className={`query-field ${className ?? ""}`}>
    <label className="query-input"><Search size={16} aria-hidden="true"/>
      <input ref={input} aria-label={label} placeholder={placeholder} value={value} onChange={e => onChange(e.target.value)}/>
    </label>
    {value && <button type="button" className="query-clear" aria-label="清除搜索" title="清除搜索"
      onClick={() => { onChange(""); input.current?.focus(); }}><X size={16} aria-hidden="true"/></button>}
  </div>;
}

export function QueryFeedback({ query, label }: {
  query: ReturnType<typeof import("./useQueryRecovery").useQueryRecovery>;
  label: string;
}) {
  if (!query.error && !query.slow && !query.retrying)
    return query.busy && !query.data ? <p role="status" className="muted">正在查找…</p> : null;
  const waiting = query.busy && !query.slow;
  return <div className={query.busy ? "query-wait" : "memory-retry"}>
    {query.busy ? <span role="status" aria-atomic="true">
      {waiting ? "正在重新查找" : "仍在查找"}{label}…{!!query.data && " 仍显示上次结果"}
    </span> : <span role="alert" aria-atomic="true">{query.data ? "刷新失败，仍显示上次结果" : "未能读取" + label} · {query.error}
      {query.failures && query.failures > 1 && `（第${query.failures}次失败）`}
    </span>}
    <button type="button" ref={query.button} className="btn btn-ghost" aria-disabled={waiting}
      onClick={() => { if (!waiting) void query.retry(); }}>{waiting ? "重试中…" : query.slow ? "中止并重试" : "重试"}</button>
  </div>;
}
