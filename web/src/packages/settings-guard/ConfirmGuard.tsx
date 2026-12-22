import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import "./settings-guard.css";

export interface ConfirmAction {
  label: string;
  tone?: "safe" | "primary" | "danger";
  busy?: boolean;
  onSelect: () => void | Promise<void>;
}

/**
 * Top-layer confirmation dialog that never shifts the layout of the underlying
 * panel. Focuses the safe cancel action by default so accidental Enter presses
 * or rapid touch taps cannot confirm an irreversible outbound action.
 */
export function ConfirmGuard({
  title,
  body,
  cancelLabel = "取消",
  actions,
  busy = false,
  onCancel,
  returnFocusTo,
}: {
  title: string;
  body: string;
  cancelLabel?: string;
  actions: ConfirmAction[];
  busy?: boolean;
  onCancel: () => void;
  returnFocusTo?: HTMLElement | null;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const originRef = useRef<HTMLElement | null>(returnFocusTo ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null));

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    cancelRef.current?.focus();
    return () => {
      if (dialog.open) dialog.close();
      const target = returnFocusTo ?? originRef.current;
      if (target && target.isConnected) {
        requestAnimationFrame(() => target.focus());
      }
    };
  }, [returnFocusTo]);

  return createPortal(
    <dialog
      ref={dialogRef}
      className="sg-confirm"
      aria-label={title}
      aria-busy={busy || undefined}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          if (!busy) onCancel();
        }
      }}
      onCancel={e => {
        e.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <h2>{title}</h2>
      <p>{body}</p>
      <div className="sg-confirm-actions">
        <button
          ref={cancelRef}
          type="button"
          data-safe-action="true"
          aria-disabled={busy || undefined}
          onClick={() => { if (!busy) onCancel(); }}
        >
          {cancelLabel}
        </button>
        {actions.map(action => (
          <button
            key={action.label}
            type="button"
            className={action.tone === "danger" ? "sg-danger" : action.tone === "primary" ? "sg-primary" : undefined}
            aria-disabled={busy || action.busy || undefined}
            onClick={() => { if (!busy && !action.busy) action.onSelect(); }}
          >
            {action.label}
          </button>
        ))}
      </div>
    </dialog>,
    document.body,
  );
}
