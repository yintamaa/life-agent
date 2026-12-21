// Android resizes the layout viewport, Safari may only resize the visual
// viewport. Focus alone is not enough: Back dismisses the IME without blur.
export function fitKeyboard() {
  const viewport = window.visualViewport;
  if (!viewport || !matchMedia("(pointer: coarse)").matches) return;
  const root = document.documentElement;
  let width = window.innerWidth;
  let height = window.innerHeight;
  const fit = () => {
    if (width !== window.innerWidth) {
      width = window.innerWidth;
      height = window.innerHeight;
    }
    height = Math.max(height, window.innerHeight);
    const editing = document.activeElement?.matches("textarea,input,[contenteditable=true]");
    const reduced = (editing || root.hasAttribute("data-keyboard")) && viewport.scale === 1 && height - viewport.height > 120;
    root.toggleAttribute("data-keyboard", reduced);
    if (reduced) root.style.setProperty("--keyboard-height", viewport.height + "px");
    else root.style.removeProperty("--keyboard-height");
  };
  fit();
  window.addEventListener("resize", fit);
  viewport.addEventListener("resize", fit);
  return () => {
    window.removeEventListener("resize", fit);
    viewport.removeEventListener("resize", fit);
    root.removeAttribute("data-keyboard");
    root.style.removeProperty("--keyboard-height");
  };
}
