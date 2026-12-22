import { useEffect, useState } from "react";

const NON_TEXT_INPUTS = new Set([
  "button", "checkbox", "radio", "submit", "reset", "file", "range", "color", "image", "hidden",
]);

export function isTextEditable(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.tagName === "TEXTAREA") return !el.hasAttribute("readonly") && !el.hasAttribute("disabled");
  if (el.isContentEditable) return true;
  if (el.tagName === "INPUT") {
    const input = el as HTMLInputElement;
    if (input.readOnly || input.disabled) return false;
    return !NON_TEXT_INPUTS.has((input.type || "text").toLowerCase());
  }
  return false;
}

export interface KeyboardMetrics {
  width: number;
  height: number;
  baselineHeight: number;
  inputFocused: boolean;
  coarsePointer: boolean;
}

/**
 * Detects a real on-screen soft keyboard on narrow viewports without hiding
 * navigation for external keyboards, dismissed IMEs with lingering focus, or
 * unfocused landscape viewports.
 */
export function isSoftKeyboardOpen(m: KeyboardMetrics): boolean {
  if (m.width > 760 || !m.inputFocused) return false;
  if (m.baselineHeight - m.height >= 110) return true;
  if (m.coarsePointer && m.height <= 480) return true;
  return false;
}

/**
 * Tracks whether a mobile soft keyboard is actively occluding the viewport.
 */
export function useSoftKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const readHeight = () => Math.min(window.innerHeight, window.visualViewport?.height ?? window.innerHeight);
    const readWidth = () => window.innerWidth;
    const readOrientation = () => (window.innerWidth > window.innerHeight ? "landscape" : "portrait");
    const isCoarse = () => window.matchMedia?.("(pointer: coarse)").matches ?? false;

    let orientation = readOrientation();
    let baselineHeight = Math.max(window.innerHeight, window.visualViewport?.height ?? 0);
    let raf = 0;

    const evaluate = () => {
      raf = 0;
      const w = readWidth();
      const h = readHeight();
      const nextOrientation = readOrientation();
      const focused = isTextEditable(document.activeElement);
      if (nextOrientation !== orientation) {
        orientation = nextOrientation;
        baselineHeight = Math.max(window.innerHeight, window.visualViewport?.height ?? 0);
      } else if (!focused || h > baselineHeight) {
        baselineHeight = Math.max(baselineHeight, h);
      }
      setOpen(isSoftKeyboardOpen({
        width: w,
        height: h,
        baselineHeight,
        inputFocused: focused,
        coarsePointer: isCoarse(),
      }));
    };

    const schedule = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(evaluate);
    };

    evaluate();
    document.addEventListener("focusin", schedule, true);
    document.addEventListener("focusout", schedule, true);
    window.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("resize", schedule);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      document.removeEventListener("focusin", schedule, true);
      document.removeEventListener("focusout", schedule, true);
      window.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("resize", schedule);
    };
  }, []);

  return open;
}
