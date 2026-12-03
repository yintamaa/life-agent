import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

export type Health = "ok" | "warn" | "err" | "off";

/**
 * Compact status summary in a page header ("5 个渠道 · 1 异常") that opens a
 * panel with the details. Configuration and health stay one click away
 * instead of taking a full row above the work list.
 */
export function StatusPill({ health, label, children, title }: {
  health: Health;
  label: ReactNode;
  title?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("pointerdown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);
  return (
    <div className="status-pill-wrap" ref={root}>
      <button className={`status-pill health-${health}`} aria-expanded={open} title={title} onClick={() => setOpen((o) => !o)}>
        <span className="status-dot" aria-hidden />
        <span className="status-label">{label}</span>
        <ChevronDown size={13} className="status-chev" />
      </button>
      {open && <div className="status-panel" role="dialog">{children(() => setOpen(false))}</div>}
    </div>
  );
}
