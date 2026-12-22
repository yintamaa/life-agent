import { useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { MoreHorizontal, Search, X } from "lucide-react";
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

export function ActionDialog({ title, busy, onDismiss, children, className = "" }: {
  title: string; busy: boolean; onDismiss: () => void; children: ReactNode; className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-initial-focus]")?.focus();
    return () => dialog.close();
  }, []);
  return <dialog className={"action-dialog " + className} ref={ref} aria-label={title} aria-busy={busy}
    onKeyDown={e => e.stopPropagation()}
    onCancel={e => { e.preventDefault(); if (!busy) onDismiss(); }}>
    {children}
  </dialog>;
}

export { useQueryRecovery } from "./useQueryRecovery";
export { describeFailure, errorStatus, isUncertainFailure, restoreRecoveryFocus, shouldKeepCreateKey } from "./recovery";

export function RecoveryBanner({ title, detail, stale = false, busy = false, actionLabel = "重试", onRetry, retryRef, secondary, compact = false, className = "" }: {
  title: string;
  detail?: string;
  stale?: boolean;
  busy?: boolean;
  actionLabel?: string;
  onRetry?: () => void;
  retryRef?: RefObject<HTMLButtonElement>;
  secondary?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  return <div className={`recovery-banner${compact ? " is-compact" : ""}${busy ? " is-busy" : ""}${className ? " " + className : ""}`}>
    <div className="recovery-copy" role={busy ? "status" : "alert"} aria-atomic="true">
      <strong className="recovery-title">{busy ? `正在重试：${title}` : title}</strong>
      {!busy && detail && <span className="recovery-detail">{detail}</span>}
      {stale && <span className="recovery-stale">仍显示上次加载的结果</span>}
    </div>
    {(onRetry || secondary) && <div className="recovery-actions">
      {secondary}
      {onRetry && <button type="button" ref={retryRef} className="recovery-retry"
        aria-disabled={busy || undefined}
        onClick={e => { if (busy) { e.preventDefault(); return; } onRetry(); }}>
        {busy ? "重试中…" : actionLabel}
      </button>}
    </div>}
  </div>;
}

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

// Keep panels mounted so switching views preserves in-progress work and focus targets.
export function ViewTabs<K extends string>({ label, value, items, onChange, className }: {
  label: string; value: K; items: readonly { key: K; panel: string; label: ReactNode }[];
  onChange: (key: K) => void; className?: string;
}) {
  return <div role="tablist" aria-label={label} className={className}>
    {items.map(({ key, label, panel }, index) => (
      <button key={key} type="button" role="tab" id={panel + "-tab"} aria-controls={panel}
        aria-selected={value === key} tabIndex={value === key ? 0 : -1}
        className={"tab" + (value === key ? " is-active" : "")} onClick={() => onChange(key)}
        onKeyDown={event => {
          const count = items.length;
          const next = event.key === "ArrowRight" ? (index + 1) % count
            : event.key === "ArrowLeft" ? (index + count - 1) % count
            : event.key === "Home" ? 0 : event.key === "End" ? count - 1 : -1;
          if (next < 0) return;
          event.preventDefault();
          event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
          onChange(items[next].key);
        }}>{label}</button>
    ))}
  </div>;
}
