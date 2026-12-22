// The host supplies UI copy at startup. Only translate authored labels, never
// the rendered DOM, message bodies, form values or keys used by the protocol.
export type Language = "zh-CN" | "en";
export type Catalog = Readonly<Record<string, string>>;
export const languageKey = "life-agent.language.v1";
type Snapshot = { language: Language; temporary: boolean };
let current: Snapshot = { language: "zh-CN", temporary: false };
let english: Catalog = {};
const listeners = new Set<() => void>();

export const snapshot = () => current;
export const locale = () => current.language;
export const isEnglish = () => current.language === "en";

export function tr(source: string, ...values: (string | number | undefined | null)[]) {
  const label = isEnglish() && Object.prototype.hasOwnProperty.call(english, source) ? english[source] : source;
  return values.length ? label.replace(/\{(\d+)\}/g, (_, index) => String(values[Number(index)] ?? "")) : label;
}

function update(language: Language, temporary = false) {
  if (current.language === language && current.temporary === temporary) return;
  current = { language, temporary };
  listeners.forEach(listener => listener());
}

function restore() {
  try { update(localStorage.getItem(languageKey) === "en" ? "en" : "zh-CN"); }
  catch { /* Storage may be disabled. Keep the current in-memory selection. */ }
}

export function initLanguage(catalog: Catalog) {
  english = catalog;
  restore();
}

export function selectLanguage(language: Language) {
  try { localStorage.setItem(languageKey, language); }
  catch { update(language, true); return; }
  update(language);
}

function onStorage(event: StorageEvent) {
  if (event.key === languageKey || event.key === null) restore();
}

export function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) window.removeEventListener("storage", onStorage);
  };
}
