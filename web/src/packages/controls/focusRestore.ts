export type FocusableElement = {
  isConnected?: boolean;
  disabled?: boolean;
  focus?: (options?: { preventScroll?: boolean }) => void;
  getAttribute?: (name: string) => string | null;
  getClientRects?: () => { length: number };
  closest?: (selector: string) => unknown;
  matches?: (selector: string) => boolean;
};

export type FocusDocument = {
  activeElement: unknown;
  body: unknown;
  querySelector?: (selector: string) => unknown;
};

/**
 * Return true only when an element is still in the document, enabled, visible,
 * and not hidden inside a closed <details>, [hidden], or [inert] container.
 */
export function canReceiveFocus(element: FocusableElement | null | undefined): element is FocusableElement {
  if (!element || typeof element.focus !== "function") return false;
  if (element.isConnected === false) return false;
  if (element.disabled) return false;
  if (element.getAttribute?.("aria-disabled") === "true") return false;
  if (element.matches?.(":disabled")) return false;
  if (element.closest?.("[hidden], [inert], details:not([open]) > :not(summary)")) return false;
  if (typeof element.getClientRects === "function" && element.getClientRects().length === 0) return false;
  return true;
}

export interface FocusContainer {
  contains?(node: unknown): boolean;
}

/**
 * Restore focus after a dialog or transient surface closes.
 * Never steals focus when another modal dialog is open or when focus has
 * already intentionally moved to another element outside `closingRoot`.
 */
export function restoreFocusSafely(
  opener: FocusableElement | null | undefined,
  closingRoot: FocusContainer | null | undefined,
  fallback?: () => FocusableElement | null | undefined,
  doc: FocusDocument | undefined = typeof document !== "undefined" ? document : undefined,
): boolean {
  if (!doc) return false;
  if (doc.querySelector?.("dialog[open]")) return false;
  const active = doc.activeElement;
  const insideClosing = !!(active && closingRoot?.contains?.(active));
  const lost = !active || active === doc.body || insideClosing;
  if (!lost) return false;
  if (canReceiveFocus(opener)) {
    opener.focus?.();
    return true;
  }
  const next = fallback?.();
  if (canReceiveFocus(next)) {
    next.focus?.();
    return true;
  }
  return false;
}
