type Key = Pick<KeyboardEvent, "key" | "shiftKey" | "altKey" | "repeat" | "defaultPrevented" | "preventDefault"> & {
  nativeEvent: Pick<KeyboardEvent, "isComposing" | "keyCode">;
};

// Let the IME commit its candidate, including WebKit's trailing keydown.
export function sendOnEnter(event: Key, submit: () => void) {
  if (event.defaultPrevented || event.key !== "Enter" || event.shiftKey || event.altKey ||
      event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
  event.preventDefault();
  if (!event.repeat) submit();
}

// Pending intent is local to the open composer. Never persist or replay a POST.
export type Delivery = { target: string; text: string; until: number };
export function deliveryState(intent: Delivery, target: string, text: string, ready: boolean, now = Date.now()) {
  if (intent.target !== target || intent.text !== text || now >= intent.until) return "cancel";
  return ready ? "send" : "wait";
}
export function retryDelay(attempt: number) {
  return [500, 1500, 4000][attempt] ?? null;
}
