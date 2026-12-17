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
